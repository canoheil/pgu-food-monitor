import { buildReservationHeaders, buildReservationUrl, weekNavigation } from "./query-builder";
import { parseReservationResponse } from "./parser";
import type { ReservationResponse } from "./types";
import { upcomingWeekWindow } from "./week-window";
import { validateUpcomingWeek } from "./week-validator";
import { loginPgu, PguLoginFailedError } from "./login";

// Re-exported so monitor code has a single import surface for the PGU errors.
export { PguLoginFailedError };

// --- Error taxonomy -------------------------------------------------------
// All errors carry ONLY sanitized information (status codes, error classes).
// They never include cookies, tokens, request bodies, or personal data.

export class PguClientDisabledError extends Error {
  constructor() {
    super("PGU live client is disabled");
    this.name = "PguClientDisabledError";
  }
}

export class PguAuthMissingError extends Error {
  constructor() {
    super("PGU auth credentials are not configured");
    this.name = "PguAuthMissingError";
  }
}

export class PguAuthError extends Error {
  constructor(public readonly status: number) {
    super(`PGU authentication failed (status ${status})`);
    this.name = "PguAuthError";
  }
}

export class PguRateLimitError extends Error {
  constructor(public readonly retryAfterSeconds: number | null) {
    super("PGU responded with rate limiting");
    this.name = "PguRateLimitError";
  }
}

export class PguNetworkError extends Error {
  constructor(message = "PGU network request failed", _cause?: unknown) {
    super(message);
    this.name = "PguNetworkError";
  }
}

export class PguEmptyResponseError extends Error {
  constructor() {
    super("PGU returned an empty reservation payload");
    this.name = "PguEmptyResponseError";
  }
}

export interface PguClientConfig {
  enabled: boolean;
  baseUrl: string;
  reservationPath: string;
  cookie?: string;
  xsrfToken?: string;
  referer?: string;
  accept?: string;
  /**
   * Account credentials for automated login (user-approved). When set, an
   * authentication failure triggers a fresh login and exactly one retry;
   * the resulting session cookie replaces the static one in memory only.
   */
  login?: { username: string; password: string };
}

/**
 * Authenticated client for the PGU Reservation endpoint.
 *
 * The live client is DISABLED by default and must not perform real requests
 * until authenticated fetching has been verified (spec §12, §5). When disabled
 * or missing credentials, it throws a dedicated error so the monitor can record
 * the situation without treating it as an empty menu.
 */
export class PguClient {
  constructor(private readonly config: PguClientConfig) {}

  /**
   * Fetch and validate the UPCOMING week's reservation data.
   *
   * The request window is computed dynamically for `now` in Asia/Tehran
   * (`lastdate` = current Saturday, `navigation = 7`); the response must be
   * exactly that seven-day window or it is rejected with a sanitized
   * {@link import("./week-validator").WeekValidationError} — never treated as
   * an unpublished menu.
   *
   * @param fetchFn injectable fetch (tests)
   * @param now injection point for deterministic date calculation (tests)
   */
  async fetchReservation(
    // Workers runtime: the global fetch must keep its `this` (global scope);
    // passing it unbound throws "Illegal invocation" when called later.
    fetchFn: typeof fetch = fetch.bind(globalThis),
    now: Date = new Date(),
  ): Promise<ReservationResponse> {
    if (!this.config.enabled) {
      throw new PguClientDisabledError();
    }
    const canAutoLogin = !!(
      this.config.login?.username && this.config.login?.password
    );
    // A missing static cookie is fine when auto-login can establish a session;
    // without any credential path the monitor must report AUTH_MISSING.
    if (!this.config.cookie && !canAutoLogin) {
      throw new PguAuthMissingError();
    }

    const window = upcomingWeekWindow(now);
    const navigation = weekNavigation(window.currentWeekSaturday, 7);
    const url = buildReservationUrl({
      baseUrl: this.config.baseUrl,
      path: this.config.reservationPath,
      referer: this.config.referer,
      lastdate: navigation.lastdate,
      navigation: navigation.navigation,
    });

    // No static cookie but credentials configured: establish a session first.
    if (!this.config.cookie && canAutoLogin) {
      this.config.cookie = await loginPgu(
        {
          baseUrl: this.config.baseUrl,
          username: this.config.login!.username,
          password: this.config.login!.password,
          referer: this.config.referer,
        },
        fetchFn,
      );
    }

    try {
      return await this.fetchOnce(
        url,
        this.config.cookie,
        this.config.xsrfToken,
        fetchFn,
        window.upcomingSaturday,
      );
    } catch (err) {
      // Auto-login: on an authentication failure with credentials configured,
      // establish a fresh session and retry exactly ONCE. The fresh cookie
      // replaces the stale one in memory only (never persisted or logged).
      if (err instanceof PguAuthError && canAutoLogin) {
        const freshCookie = await loginPgu(
          {
            baseUrl: this.config.baseUrl,
            username: this.config.login!.username,
            password: this.config.login!.password,
            referer: this.config.referer,
          },
          fetchFn,
        );
        this.config.cookie = freshCookie;
        return await this.fetchOnce(
          url,
          freshCookie,
          this.config.xsrfToken,
          fetchFn,
          window.upcomingSaturday,
        );
      }
      throw err;
    }
  }

  /** One reservation fetch attempt with the given session cookie. */
  private async fetchOnce(
    url: string,
    cookie: string | undefined,
    xsrfToken: string | undefined,
    fetchFn: typeof fetch,
    upcomingSaturday: string,
  ): Promise<ReservationResponse> {
    if (!cookie) {
      throw new PguAuthMissingError();
    }

    const headers = buildReservationHeaders({
      cookie,
      xsrfToken,
      referer: this.config.referer,
      accept: this.config.accept,
    });

    let res: Response;
    try {
      // Do not follow redirects: an auth redirect (302 -> OIDC) must be
      // detected as an authentication failure, NOT as an empty menu.
      res = await fetchFn(url, {
        signal: AbortSignal.timeout(30_000),
        method: "GET",
        headers,
        redirect: "manual",
      });
    } catch (err) {
      throw new PguNetworkError("request failed", err);
    }

    // A manual-redirect response to an auth endpoint looks like status 0 /
    // opaqueredirect. Treat any redirect as an authentication denial.
    if (res.status === 0 || (res.status >= 300 && res.status < 400)) {
      throw new PguAuthError(res.status);
    }
    if (res.status === 401 || res.status === 403) {
      throw new PguAuthError(res.status);
    }
    if (res.status === 429) {
      const raw = res.headers.get("Retry-After");
      const seconds = raw !== null ? Number(raw) : NaN;
      throw new PguRateLimitError(Number.isFinite(seconds) ? seconds : null);
    }
    if (res.status !== 200) {
      throw new PguNetworkError(`Unexpected upstream status ${res.status}`);
    }

    let json: unknown;
    try {
      json = await res.json();
    } catch (err) {
      throw new PguNetworkError("response body was not valid JSON", err);
    }

    const days = parseReservationResponse(json);
    if (days.length === 0) {
      throw new PguEmptyResponseError();
    }

    // Window validation AFTER shape parsing: the payload must be exactly the
    // seven-day upcoming week we asked for. On failure the sanitized reason
    // code is recorded upstream and no snapshot/notification work happens.
    validateUpcomingWeek(json, upcomingSaturday);
    return days;
  }
}

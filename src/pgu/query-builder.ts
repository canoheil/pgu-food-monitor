/**
 * Configurable construction of the upstream Reservation request.
 *
 * The exact query parameters for "the upcoming week" have NOT been verified
 * (spec §3). Therefore the request is built entirely from configuration and is
 * kept explicit. No values are inferred or invented here.
 */

export interface ReservationQueryConfig {
  baseUrl: string;
  path: string;
  referer?: string;
  /** Observed-but-unverified parameter name. */
  lastdate?: string;
  /** Observed-but-unverified parameter name/value. */
  navigation?: string;
  /** Additional explicit parameters. */
  extraParams?: Record<string, string>;
}

export function buildReservationUrl(config: ReservationQueryConfig): string {
  const base = config.baseUrl.replace(/\/+$/, "");
  const path = config.path.startsWith("/") ? config.path : `/${config.path}`;
  const url = new URL(path, base);

  if (config.lastdate) {
    url.searchParams.set("lastdate", config.lastdate);
  }
  if (config.navigation !== undefined && config.navigation !== "") {
    url.searchParams.set("navigation", config.navigation);
  }
  if (config.extraParams) {
    for (const [k, v] of Object.entries(config.extraParams)) {
      if (v !== undefined && v !== "") {
        url.searchParams.set(k, v);
      }
    }
  }
  return url.toString();
}

export interface ReservationHeaderConfig {
  cookie?: string;
  xsrfToken?: string;
  referer?: string;
  accept?: string;
}

/**
 * Build the request headers required by the upstream endpoint.
 * Credentials are passed through from configuration and are never logged.
 */
export function buildReservationHeaders(config: ReservationHeaderConfig): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: config.accept ?? "application/json, text/plain, */*",
  };
  if (config.cookie) headers["Cookie"] = config.cookie;
  if (config.xsrfToken) headers["X-XSRF-Token"] = config.xsrfToken;
  if (config.referer) headers["Referer"] = config.referer;
  return headers;
}

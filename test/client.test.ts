import { describe, expect, it } from "vitest";
import {
  PguAuthError,
  PguAuthMissingError,
  PguClient,
  PguClientDisabledError,
  PguEmptyResponseError,
  PguNetworkError,
  type PguClientConfig,
} from "../src/pgu/client";
import { ReservationParseError } from "../src/pgu/parser";
import { WeekValidationError } from "../src/pgu/week-validator";
import { addJalaliDays, formatJalali } from "../src/pgu/week-window";
import { publishedWeek, upcomingWeek } from "./helpers";

/**
 * Fixed instant for deterministic window calculation: Monday 1405/09/09 in
 * Tehran (2026-11-30 15:30 +03:30). Current Saturday = 1405/09/07, so the
 * upcoming-week request must be `lastdate=1405/09/07&navigation=7` and a valid
 * response spans 1405/09/14 – 1405/09/20 (the `upcoming-week` fixture).
 */
const NOW = new Date("2026-11-30T12:00:00.000Z");

function cfg(overrides: Partial<PguClientConfig> = {}): PguClientConfig {
  return {
    enabled: true,
    baseUrl: "https://self.pgu.ac.ir",
    reservationPath: "/api/v0/Reservation",
    cookie: "session=synthetic",
    xsrfToken: "synthetic-token",
    referer: "https://self.pgu.ac.ir/",
    ...overrides,
  };
}

interface RecordedCall {
  url: string;
  init?: RequestInit;
}

function recordingFetch(responses: Array<Response | Error>): {
  fetchFn: typeof fetch;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  let i = 0;
  const fetchFn: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? undefined });
    const next = responses[Math.min(i, responses.length - 1)];
    i += 1;
    if (next instanceof Error) throw next;
    if (!next) throw new Error("no scripted response");
    return next;
  };
  return { fetchFn, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Seven parser+validator-valid synthetic days spanning [firstJalali, +6]. */
function syntheticWeek(firstJalali: string): unknown[] {
  const [y, m, d] = firstJalali.split("/").map(Number) as [number, number, number];
  const days: unknown[] = [];
  for (let i = 0; i < 7; i++) {
    const date = formatJalali(addJalaliDays({ jy: y, jm: m, jd: d }, i));
    days.push({
      DayDate: date,
      // Verified structure: exactly three meals (1/2/3), each dated like its
      // day; unpublished meals carry empty menus (never a missing array).
      Meals: [1, 2, 3].map((mealId) => ({
        MealId: mealId,
        Date: date,
        MealState: 5,
        FoodMenu: [],
        FoodTypeMenu: [],
        FoodCountLimit: [],
      })),
    });
  }
  return days;
}

describe("PguClient — disabled and missing credentials", () => {
  it("never performs a request while the live client is disabled", async () => {
    const { fetchFn, calls } = recordingFetch([jsonResponse(publishedWeek)]);
    const client = new PguClient(cfg({ enabled: false }));
    await expect(client.fetchReservation(fetchFn)).rejects.toBeInstanceOf(PguClientDisabledError);
    expect(calls).toHaveLength(0);
  });

  it("reports missing session credentials without requesting", async () => {
    const { fetchFn, calls } = recordingFetch([jsonResponse(publishedWeek)]);
    const noCookie = new PguClient(cfg({ cookie: undefined }));
    await expect(noCookie.fetchReservation(fetchFn)).rejects.toBeInstanceOf(PguAuthMissingError);
    expect(calls).toHaveLength(0);
  });

  it("treats a missing XSRF token as optional for GET requests", async () => {
    const { fetchFn, calls } = recordingFetch([jsonResponse(upcomingWeek)]);
    const noXsrf = new PguClient(cfg({ xsrfToken: undefined }));
    await expect(noXsrf.fetchReservation(fetchFn, NOW)).resolves.toBeDefined();
    expect(calls).toHaveLength(1);
  });
});

describe("PguClient — request construction", () => {
  it("establishes a session via automated login when no static cookie exists", async () => {
    // Scripted sequence: reservation fetch without a cookie is never attempted;
    // the client logs in first, then fetches the reservation.
    const loginPage = new Response(
      `<script id='modelJson' type='application/json'>{"loginUrl":"/identity/login?signin=abc","antiForgery":{"name":"idsrv.xsrf","value":"x"}}</script>`,
      { status: 200, headers: { "Content-Type": "text/html" } },
    );
    const authorizeForm = new Response(
      `<form method="post" action="https://self.pgu.ac.ir/"><input type="hidden" name="id_token" value="tok" /></form>`,
      { status: 200, headers: { "Content-Type": "text/html" } },
    );
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    let i = 0;
    const responses: Response[] = [
      new Response(null, { status: 302, headers: { Location: "/identity/login?signin=abc" } }),
      loginPage,
      new Response(null, { status: 302, headers: { Location: "/identity/connect/authorize?cb=1" } }),
      authorizeForm,
      new Response(null, {
        status: 302,
        headers: { Location: "/", "Set-Cookie": "JahangostarSetare=SESSION" },
      }),
      new Response("<html>app</html>", { status: 200, headers: { "Content-Type": "text/html" } }),
      jsonResponse(upcomingWeek),
    ];
    const fetchFn: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init: init ?? undefined });
      const res = responses[i];
      i += 1;
      if (!res) throw new Error("no scripted response");
      return res;
    };

    const client = new PguClient(
      cfg({
        cookie: undefined,
        xsrfToken: undefined,
        login: { username: "user", password: "pass" },
      }),
    );
    const days = await client.fetchReservation(fetchFn, NOW);
    expect(days).toBeDefined();

    // First outbound call is the login flow root, NOT the reservation API.
    expect(calls[0]?.url).toBe("https://self.pgu.ac.ir/");
    const reservationCalls = calls.filter((c) => c.url.includes("/api/v0/Reservation"));
    expect(reservationCalls).toHaveLength(1);
    // The reservation request carries the session cookie from the login flow.
    expect(reservationCalls[0]?.init?.headers).toMatchObject({ Cookie: expect.stringContaining("JahangostarSetare") });
  });

  it("uses redirect: manual so auth redirects are detected, not followed", async () => {
    const redirect = new Response(null, {
      status: 302,
      headers: { Location: "https://login.example.com/authorize" },
    });
    const { fetchFn, calls } = recordingFetch([redirect]);
    const client = new PguClient(cfg());
    await expect(client.fetchReservation(fetchFn)).rejects.toBeInstanceOf(PguAuthError);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init?.redirect).toBe("manual");
  });

  it("sends session credentials in headers and no request body", async () => {
    const { fetchFn, calls } = recordingFetch([jsonResponse(upcomingWeek)]);
    const client = new PguClient(cfg());
    await client.fetchReservation(fetchFn, NOW);
    const headers = new Headers(calls[0]!.init?.headers);
    expect(headers.get("Cookie")).toBe("session=synthetic");
    expect(headers.get("X-XSRF-Token")).toBe("synthetic-token");
    expect(headers.get("Referer")).toBe("https://self.pgu.ac.ir/");
    expect(headers.get("Accept")).toContain("application/json");
    expect(calls[0]!.init?.method).toBe("GET");
    expect(calls[0]!.init?.body).toBeUndefined();
  });

  it("always requests the computed upcoming week (lastdate + navigation=7)", async () => {
    const { fetchFn, calls } = recordingFetch([jsonResponse(upcomingWeek)]);
    const client = new PguClient(cfg());
    await client.fetchReservation(fetchFn, NOW);
    const url = new URL(calls[0]!.url);
    expect(url.origin).toBe("https://self.pgu.ac.ir");
    expect(url.pathname).toBe("/api/v0/Reservation");
    // Verified rule: lastdate = current Iranian week's Saturday, navigation = 7.
    expect(url.searchParams.get("lastdate")).toBe("1405/09/07");
    expect(url.searchParams.get("navigation")).toBe("7");
    expect([...url.searchParams.keys()].sort()).toEqual(["lastdate", "navigation"]);
  });

  it("repeats the identical upcoming-week URL across polls of the same week", async () => {
    const { fetchFn, calls } = recordingFetch([jsonResponse(upcomingWeek), jsonResponse(upcomingWeek)]);
    const client = new PguClient(cfg());
    await client.fetchReservation(fetchFn, NOW);
    await client.fetchReservation(fetchFn, NOW);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe(calls[1]!.url);
  });

  it("advances the window automatically after the Tehran week rolls over", async () => {
    // Saturday 1405/09/14 in Tehran (2026-12-05 12:00 UTC): the current week
    // is now 1405/09/14, so the upcoming week becomes 1405/09/21 – 1405/09/27.
    const rolledWindow = syntheticWeek("1405/09/21");
    const { fetchFn, calls } = recordingFetch([jsonResponse(rolledWindow)]);
    const client = new PguClient(cfg());
    await client.fetchReservation(fetchFn, new Date("2026-12-05T12:00:00.000Z"));
    const url = new URL(calls[0]!.url);
    expect(url.searchParams.get("lastdate")).toBe("1405/09/14");
    expect(url.searchParams.get("navigation")).toBe("7");
    expect(calls[0]!.url).toContain("lastdate=1405%2F09%2F14");
  });
});

describe("PguClient — response handling", () => {
  it("parses a valid authenticated response into seven days", async () => {
    const { fetchFn } = recordingFetch([jsonResponse(upcomingWeek)]);
    const client = new PguClient(cfg());
    const days = await client.fetchReservation(fetchFn, NOW);
    expect(days).toHaveLength(7);
    expect(days[0]!.Meals).toHaveLength(3);
  });

  it("rejects a response outside the requested window with a sanitized reason", async () => {
    // publishedWeek spans 1405/09/08–14 — a Sunday-start window that never
    // matches the requested upcoming Saturday (1405/09/14). Two scripted
    // responses because a Response body can only be consumed once.
    const { fetchFn } = recordingFetch([jsonResponse(publishedWeek), jsonResponse(publishedWeek)]);
    const client = new PguClient(cfg());
    await expect(client.fetchReservation(fetchFn, NOW)).rejects.toMatchObject({
      name: "WeekValidationError",
      reason: "first-date-mismatch",
    });
    await expect(
      client.fetchReservation(fetchFn, NOW),
    ).rejects.toBeInstanceOf(WeekValidationError);
  });

  it("rejects an incomplete seven-day window instead of treating it as unpublished", async () => {
    const sixDays = (upcomingWeek as unknown[]).slice(0, 6);
    const { fetchFn } = recordingFetch([jsonResponse(sixDays)]);
    const client = new PguClient(cfg());
    await expect(client.fetchReservation(fetchFn, NOW)).rejects.toMatchObject({
      name: "WeekValidationError",
      reason: "length",
    });
  });

  it("classifies redirects as authentication failure, never as an empty menu", async () => {
    const redirect = new Response(null, { status: 302 });
    const { fetchFn } = recordingFetch([redirect]);
    const client = new PguClient(cfg());
    await expect(client.fetchReservation(fetchFn)).rejects.toBeInstanceOf(PguAuthError);
  });

  it("classifies 401/403 as authentication failure", async () => {
    const c401 = new PguClient(cfg());
    const r401 = recordingFetch([new Response(null, { status: 401 })]);
    await expect(c401.fetchReservation(r401.fetchFn)).rejects.toMatchObject({
      name: "PguAuthError",
      status: 401,
    });

    const c403 = new PguClient(cfg());
    const r403 = recordingFetch([new Response(null, { status: 403 })]);
    await expect(c403.fetchReservation(r403.fetchFn)).rejects.toMatchObject({
      name: "PguAuthError",
      status: 403,
    });
  });

  it("respects Retry-After on 429", async () => {
    const limited = new Response(null, { status: 429, headers: { "Retry-After": "120" } });
    const { fetchFn } = recordingFetch([limited]);
    const client = new PguClient(cfg());
    await expect(client.fetchReservation(fetchFn)).rejects.toMatchObject({
      name: "PguRateLimitError",
      retryAfterSeconds: 120,
    });

    const limitedNoHeader = new Response(null, { status: 429 });
    const r2 = recordingFetch([limitedNoHeader]);
    await expect(new PguClient(cfg()).fetchReservation(r2.fetchFn)).rejects.toMatchObject({
      name: "PguRateLimitError",
      retryAfterSeconds: null,
    });
  });

  it("maps unexpected statuses and network failures to sanitized network errors", async () => {
    const { fetchFn } = recordingFetch([new Response("oops", { status: 500 })]);
    await expect(new PguClient(cfg()).fetchReservation(fetchFn)).rejects.toBeInstanceOf(
      PguNetworkError,
    );

    const failing = recordingFetch([new Error("connection reset")]);
    await expect(new PguClient(cfg()).fetchReservation(failing.fetchFn)).rejects.toBeInstanceOf(
      PguNetworkError,
    );

    const badJson = recordingFetch([new Response("{not json", { status: 200 })]);
    await expect(new PguClient(cfg()).fetchReservation(badJson.fetchFn)).rejects.toBeInstanceOf(
      PguNetworkError,
    );
  });

  it("rejects malformed-but-200 payloads as parse errors, not empty menus", async () => {
    const { fetchFn } = recordingFetch([jsonResponse({ error: "unexpected shape" })]);
    await expect(new PguClient(cfg()).fetchReservation(fetchFn)).rejects.toBeInstanceOf(
      ReservationParseError,
    );
  });

  it("rejects an empty array payload instead of reporting an empty week", async () => {
    const { fetchFn } = recordingFetch([jsonResponse([])]);
    await expect(new PguClient(cfg()).fetchReservation(fetchFn)).rejects.toBeInstanceOf(
      ReservationParseError,
    );
  });

  it("exposes PguEmptyResponseError for the dedicated empty-payload path", () => {
    // Constructed directly: parseReservationResponse rejects [] first, so this
    // error class guards the explicit empty check in the client.
    expect(new PguEmptyResponseError().name).toBe("PguEmptyResponseError");
  });
});

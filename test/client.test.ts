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
import { publishedWeek } from "./helpers";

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
    const noXsrf = new PguClient(cfg({ xsrfToken: undefined }));
    await expect(noXsrf.fetchReservation(fetchFn)).rejects.toBeInstanceOf(PguAuthMissingError);
    expect(calls).toHaveLength(0);
  });
});

describe("PguClient — request construction", () => {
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
    const { fetchFn, calls } = recordingFetch([jsonResponse(publishedWeek)]);
    const client = new PguClient(cfg());
    await client.fetchReservation(fetchFn);
    const headers = new Headers(calls[0]!.init?.headers);
    expect(headers.get("Cookie")).toBe("session=synthetic");
    expect(headers.get("X-XSRF-Token")).toBe("synthetic-token");
    expect(headers.get("Referer")).toBe("https://self.pgu.ac.ir/");
    expect(headers.get("Accept")).toContain("application/json");
    expect(calls[0]!.init?.method).toBe("GET");
    expect(calls[0]!.init?.body).toBeUndefined();
  });

  it("builds the URL strictly from configuration (no invented query params)", async () => {
    const { fetchFn, calls } = recordingFetch([jsonResponse(publishedWeek)]);
    const client = new PguClient(cfg());
    await client.fetchReservation(fetchFn);
    const url = new URL(calls[0]!.url);
    expect(url.origin).toBe("https://self.pgu.ac.ir");
    expect(url.pathname).toBe("/api/v0/Reservation");
    // Without verified lastdate/navigation values, NO query string is added.
    expect(url.search).toBe("");
  });

  it("includes configured lastdate/navigation only when explicitly supplied", async () => {
    const { fetchFn, calls } = recordingFetch([jsonResponse(publishedWeek)]);
    const client = new PguClient(cfg({ lastdate: "1405/09/07", navigation: "-7" }));
    await client.fetchReservation(fetchFn);
    const url = new URL(calls[0]!.url);
    expect(url.searchParams.get("lastdate")).toBe("1405/09/07");
    expect(url.searchParams.get("navigation")).toBe("-7");
    expect([...url.searchParams.keys()].sort()).toEqual(["lastdate", "navigation"]);
  });
});

describe("PguClient — response handling", () => {
  it("parses a valid authenticated response into seven days", async () => {
    const { fetchFn } = recordingFetch([jsonResponse(publishedWeek)]);
    const client = new PguClient(cfg());
    const days = await client.fetchReservation(fetchFn);
    expect(days).toHaveLength(7);
    expect(days[0]!.Meals).toHaveLength(3);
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

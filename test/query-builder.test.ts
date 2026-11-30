import { describe, expect, it } from "vitest";
import { buildReservationHeaders, buildReservationUrl } from "../src/pgu/query-builder";

describe("buildReservationUrl", () => {
  it("adds no query parameters when none are configured", () => {
    const url = buildReservationUrl({
      baseUrl: "https://self.pgu.ac.ir",
      path: "/api/v0/Reservation",
    });
    expect(url).toBe("https://self.pgu.ac.ir/api/v0/Reservation");
  });

  it("normalizes base/path slashes", () => {
    expect(
      buildReservationUrl({ baseUrl: "https://self.pgu.ac.ir/", path: "api/v0/Reservation" }),
    ).toBe("https://self.pgu.ac.ir/api/v0/Reservation");
  });

  it("includes lastdate and navigation only when explicitly configured", () => {
    const url = buildReservationUrl({
      baseUrl: "https://self.pgu.ac.ir",
      path: "/api/v0/Reservation",
      lastdate: "1405/09/07",
      navigation: "-7",
    });
    const parsed = new URL(url);
    expect(parsed.searchParams.get("lastdate")).toBe("1405/09/07");
    expect(parsed.searchParams.get("navigation")).toBe("-7");
  });

  it("omits empty navigation values", () => {
    const url = buildReservationUrl({
      baseUrl: "https://self.pgu.ac.ir",
      path: "/api/v0/Reservation",
      navigation: "",
    });
    expect(url).not.toContain("navigation");
  });

  it("merges explicit extra params without inventing any", () => {
    const url = buildReservationUrl({
      baseUrl: "https://self.pgu.ac.ir",
      path: "/api/v0/Reservation",
      extraParams: { lastdate: "1405/09/14" },
    });
    const parsed = new URL(url);
    expect([...parsed.searchParams.keys()]).toEqual(["lastdate"]);
    expect(parsed.searchParams.get("lastdate")).toBe("1405/09/14");
  });
});

describe("buildReservationHeaders", () => {
  it("always requests JSON and adds credentials only when provided", () => {
    const bare = buildReservationHeaders({});
    expect(bare["Accept"]).toContain("application/json");
    expect(bare["Cookie"]).toBeUndefined();
    expect(bare["X-XSRF-Token"]).toBeUndefined();

    const full = buildReservationHeaders({
      cookie: "session=synthetic",
      xsrfToken: "synthetic-token",
      referer: "https://self.pgu.ac.ir/",
      accept: "application/json",
    });
    expect(full).toEqual({
      Accept: "application/json",
      Cookie: "session=synthetic",
      "X-XSRF-Token": "synthetic-token",
      Referer: "https://self.pgu.ac.ir/",
    });
  });
});

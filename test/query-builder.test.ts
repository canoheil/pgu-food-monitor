import { describe, expect, it } from "vitest";
import {
  buildReservationHeaders,
  buildReservationUrl,
  upcomingWeekNavigation,
  weekNavigation,
} from "../src/pgu/query-builder";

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

describe("week navigation — verified rule (Target = Selected + NavigationDays)", () => {
  const NOW = new Date("2026-11-30T12:00:00.000Z"); // Monday 1405/09/09 in Tehran

  it("current week: navigation=0 with lastdate omitted", () => {
    expect(weekNavigation("1405/09/07", 0)).toEqual({ navigation: "0" });
    const url = new URL(
      buildReservationUrl({
        baseUrl: "https://self.pgu.ac.ir",
        path: "/api/v0/Reservation",
        ...weekNavigation("1405/09/07", 0),
      }),
    );
    expect(url.searchParams.has("lastdate")).toBe(false);
    expect(url.searchParams.get("navigation")).toBe("0");
  });

  it("upcoming week: lastdate = current Saturday, navigation = 7", () => {
    expect(upcomingWeekNavigation(NOW)).toEqual({ lastdate: "1405/09/07", navigation: "7" });
    const url = new URL(
      buildReservationUrl({
        baseUrl: "https://self.pgu.ac.ir",
        path: "/api/v0/Reservation",
        ...upcomingWeekNavigation(NOW),
      }),
    );
    expect(url.searchParams.get("lastdate")).toBe("1405/09/07");
    expect(url.searchParams.get("navigation")).toBe("7");
    expect([...url.searchParams.keys()].sort()).toEqual(["lastdate", "navigation"]);
  });

  it("previous week: navigation = -7 relative to the selected week's start", () => {
    expect(weekNavigation("1405/09/07", -7)).toEqual({ lastdate: "1405/09/07", navigation: "-7" });
    const url = new URL(
      buildReservationUrl({
        baseUrl: "https://self.pgu.ac.ir",
        path: "/api/v0/Reservation",
        ...weekNavigation("1405/09/07", -7),
      }),
    );
    expect(url.searchParams.get("lastdate")).toBe("1405/09/07");
    expect(url.searchParams.get("navigation")).toBe("-7");
  });

  it("following week: lastdate advances to the selected week's start", () => {
    // After selecting 1405/09/07 and moving forward, the next request's
    // lastdate becomes the selected week's start (1405/09/14).
    expect(weekNavigation("1405/09/14", 7)).toEqual({ lastdate: "1405/09/14", navigation: "7" });
    // And after the Tehran rollover the computed window does the same:
    expect(upcomingWeekNavigation(new Date("2026-12-05T12:00:00.000Z"))).toEqual({
      lastdate: "1405/09/14",
      navigation: "7",
    });
  });

  it("rejects malformed week starts instead of inventing a date", () => {
    expect(() => weekNavigation("07/09/1405", 7)).toThrow();
    expect(() => weekNavigation("1405/9/7", 7)).toThrow();
    expect(() => weekNavigation("tomorrow", 7)).toThrow();
  });
});

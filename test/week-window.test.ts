import { describe, expect, it } from "vitest";
import {
  addJalaliDays,
  dayOfWeek,
  formatJalali,
  jalaliDayDiff,
  parseJalali,
  saturdayOfCurrentWeek,
  tehranCivilDate,
  upcomingWeekWindow,
} from "../src/pgu/week-window";

/**
 * Verified anchors (spec §1, confirmed against jalaali-js):
 *   1405/09/07 = 2026-11-28 (Saturday) — observed current-week start
 *   1405/09/14 = 2026-12-05 (Saturday) — observed next-week start
 *   1405/09/09 = 2026-11-30 — the spec's example "current date" week
 */

describe("tehranCivilDate", () => {
  it("uses Asia/Tehran, not the host timezone (UTC in Workers/CI)", () => {
    // 21:30 UTC is already 01:00 the NEXT day in Tehran (UTC+3:30, no DST).
    const late = tehranCivilDate(new Date("2026-11-30T21:30:00.000Z"));
    expect(late).toEqual({ gy: 2026, gm: 12, gd: 1 });

    // Midday UTC is still the same civil date in Tehran.
    const midday = tehranCivilDate(new Date("2026-11-30T12:00:00.000Z"));
    expect(midday).toEqual({ gy: 2026, gm: 11, gd: 30 });
  });

  it("crosses the Tehran day boundary at 20:30 UTC (00:00 +03:30)", () => {
    expect(tehranCivilDate(new Date("2026-11-30T20:29:00.000Z")).gd).toBe(30);
    expect(tehranCivilDate(new Date("2026-11-30T20:31:00.000Z")).gd).toBe(1);
  });
});

describe("upcomingWeekWindow — Iranian week days", () => {
  // Every day of the week 1405/09/07 (Sat) … 1405/09/13 (Fri) must resolve
  // to the same window: lastdate=1405/09/07, upcoming=1405/09/14–20.
  const cases: Array<[string, string]> = [
    ["Saturday", "2026-11-28T12:00:00.000Z"],
    ["Sunday", "2026-11-29T12:00:00.000Z"],
    ["Monday", "2026-11-30T12:00:00.000Z"],
    ["Thursday", "2026-12-03T12:00:00.000Z"],
    ["Friday", "2026-12-04T12:00:00.000Z"],
  ];

  for (const [label, iso] of cases) {
    it(`keeps the window stable on ${label}`, () => {
      const w = upcomingWeekWindow(new Date(iso));
      expect(w.currentWeekSaturday).toBe("1405/09/07");
      expect(w.upcomingSaturday).toBe("1405/09/14");
      expect(w.upcomingFriday).toBe("1405/09/20");
    });
  }

  it("rolls the window forward the moment Tehran Saturday arrives", () => {
    // Spec §3: after rollover, current Saturday = 1405/09/14 → upcoming
    // request targets 1405/09/21.
    const w = upcomingWeekWindow(new Date("2026-12-05T12:00:00.000Z"));
    expect(w.currentWeekSaturday).toBe("1405/09/14");
    expect(w.upcomingSaturday).toBe("1405/09/21");
    expect(w.upcomingFriday).toBe("1405/09/27");
  });

  it("derives Saturday from the Tehran date (Friday→Saturday transition)", () => {
    // Friday 2026-12-04 23:00 UTC is already Saturday 1405/09/14 02:30 in
    // Tehran — the window must already have rolled over.
    const w = upcomingWeekWindow(new Date("2026-12-04T23:00:00.000Z"));
    expect(w.currentWeekSaturday).toBe("1405/09/14");
    expect(w.upcomingSaturday).toBe("1405/09/21");
  });
});

describe("upcomingWeekWindow — calendar boundaries", () => {
  it("crosses a Jalali month boundary (Azar 1405 has 30 days)", () => {
    // 2026-12-21 = Monday 1405/09/30 (last day of month 09).
    const civil = tehranCivilDate(new Date("2026-12-21T12:00:00.000Z"));
    expect(formatJalali({ jy: 1405, jm: 9, jd: 30 })).toBe("1405/09/30");
    expect(civil).toEqual({ gy: 2026, gm: 12, gd: 21 });

    const w = upcomingWeekWindow(new Date("2026-12-21T12:00:00.000Z"));
    expect(w.currentWeekSaturday).toBe("1405/09/28");
    expect(w.upcomingSaturday).toBe("1405/10/05"); // 09/28 + 7 crosses into 10
    expect(w.upcomingFriday).toBe("1405/10/11");
  });

  it("crosses a Jalali year boundary (1405/12 has 29 days, not leap)", () => {
    // 2027-03-20 = Saturday 1405/12/29 — the last day of the year 1405.
    const civil = tehranCivilDate(new Date("2027-03-20T12:00:00.000Z"));
    expect(civil).toEqual({ gy: 2027, gm: 3, gd: 20 });
    expect(dayOfWeek(civil)).toBe(6); // Saturday

    const w = upcomingWeekWindow(new Date("2027-03-20T12:00:00.000Z"));
    expect(w.currentWeekSaturday).toBe("1405/12/29");
    expect(w.upcomingSaturday).toBe("1406/01/07"); // +7 crosses into 1406
    expect(w.upcomingFriday).toBe("1406/01/13");
  });

  it("crosses a Gregorian year boundary using the Tehran date, not UTC", () => {
    // 2027-01-01 22:00 UTC = 2027-01-02 01:30 in Tehran (Saturday).
    // A naive UTC calculation would still see Friday 2027-01-01 and pick the
    // week starting 2026-12-26 (1405/10/05) — wrong by one week.
    const w = upcomingWeekWindow(new Date("2027-01-01T22:00:00.000Z"));
    expect(w.currentWeekSaturday).toBe("1405/10/12"); // 2027-01-02
    expect(w.upcomingSaturday).toBe("1405/10/19");
    expect(w.currentWeekSaturday).not.toBe("1405/10/05");
  });
});

describe("Jalali helpers", () => {
  it("formats canonical zero-padded dates", () => {
    expect(formatJalali({ jy: 1405, jm: 9, jd: 7 })).toBe("1405/09/07");
    expect(formatJalali({ jy: 1406, jm: 1, jd: 5 })).toBe("1406/01/05");
  });

  it("parses strictly and rejects impossible dates", () => {
    expect(parseJalali("1405/09/07")).toEqual({ jy: 1405, jm: 9, jd: 7 });
    expect(parseJalali("1405/9/7")).toBeNull(); // not zero-padded
    expect(parseJalali("1405/13/01")).toBeNull(); // month 13
    expect(parseJalali("1405/12/30")).toBeNull(); // 1405 not leap: Esfand has 29
    expect(parseJalali("not-a-date")).toBeNull();
  });

  it("adds days across month and year boundaries", () => {
    expect(addJalaliDays({ jy: 1405, jm: 9, jd: 29 }, 2)).toEqual({ jy: 1405, jm: 10, jd: 1 });
    expect(addJalaliDays({ jy: 1405, jm: 12, jd: 29 }, 1)).toEqual({ jy: 1406, jm: 1, jd: 1 });
    expect(addJalaliDays({ jy: 1405, jm: 9, jd: 7 }, -7)).toEqual({ jy: 1405, jm: 8, jd: 30 }); // Mehr 1405 has 30 days
  });

  it("measures day differences across boundaries", () => {
    expect(jalaliDayDiff({ jy: 1405, jm: 9, jd: 30 }, { jy: 1405, jm: 10, jd: 1 })).toBe(1);
    expect(jalaliDayDiff({ jy: 1405, jm: 12, jd: 29 }, { jy: 1406, jm: 1, jd: 1 })).toBe(1);
    expect(jalaliDayDiff({ jy: 1405, jm: 9, jd: 14 }, { jy: 1405, jm: 9, jd: 7 })).toBe(-7);
  });

  it("identifies Saturdays via dayOfWeek", () => {
    expect(dayOfWeek({ gy: 2026, gm: 11, gd: 28 })).toBe(6); // Saturday
    expect(dayOfWeek({ gy: 2026, gm: 11, gd: 29 })).toBe(0); // Sunday
    expect(dayOfWeek({ gy: 2026, gm: 12, gd: 4 })).toBe(5); // Friday
  });

  it("saturdayOfCurrentWeek never returns a non-Saturday", () => {
    for (let i = 0; i < 14; i++) {
      const now = new Date(Date.UTC(2026, 10, 28 + i, 12));
      const sat = saturdayOfCurrentWeek(now);
      expect(dayOfWeek(sat)).toBe(6);
    }
  });
});

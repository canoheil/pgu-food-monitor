/**
 * Iran-timezone Jalali week-window calculation for the Reservation query.
 *
 * Verified navigation rule (see docs/api-discovery.md):
 *
 *   TargetWeekStart = SelectedWeekStart + NavigationDays
 *
 * where `lastdate` is the starting date (Saturday) of the currently selected
 * Iranian week and `navigation` is the number of days to move. Upcoming-week
 * monitoring therefore always sends `lastdate = current Saturday` and
 * `navigation = 7`. No example date is ever hardcoded — everything is derived
 * from the current instant in `Asia/Tehran`.
 *
 * Calendar arithmetic delegates to `jalaali-js` (pure functions, no host
 * timezone or `Date` parsing tricks), so month/year boundaries are handled by
 * a well-tested conversion table rather than hand-rolled logic.
 */
import { isValidJalaaliDate, toGregorian, toJalaali } from "jalaali-js";

/** The only timezone the monitor must reason about (no DST since 2022). */
export const TEHRAN_TIME_ZONE = "Asia/Tehran";

export interface CivilDate {
  gy: number;
  gm: number;
  gd: number;
}

export interface JalaliDate {
  jy: number;
  jm: number;
  jd: number;
}

/**
 * Civil (Gregorian) date in Tehran for the given instant.
 *
 * Uses Intl with an explicit timezone so the machine's default timezone
 * (UTC in Workers and CI) can never leak into the calculation.
 */
export function tehranCivilDate(now: Date): CivilDate {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TEHRAN_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const pick = (type: string): number => {
    const part = parts.find((p) => p.type === type);
    if (!part) throw new Error(`missing ${type} in Tehran date formatting`);
    return Number(part.value);
  };
  return { gy: pick("year"), gm: pick("month"), gd: pick("day") };
}

/** Day of week for a civil date: 0 = Sunday … 6 = Saturday. */
export function dayOfWeek(c: CivilDate): number {
  // The weekday of a civil date is timezone-independent once the date is fixed.
  return new Date(Date.UTC(c.gy, c.gm - 1, c.gd)).getUTCDay();
}

/** Add whole days to a civil date (Date.UTC handles month/year rollover). */
export function addDays(c: CivilDate, days: number): CivilDate {
  const d = new Date(Date.UTC(c.gy, c.gm - 1, c.gd) + days * 86_400_000);
  return { gy: d.getUTCFullYear(), gm: d.getUTCMonth() + 1, gd: d.getUTCDate() };
}

export function toJalaliDate(c: CivilDate): JalaliDate {
  return toJalaali(c.gy, c.gm, c.gd);
}

export function toCivilDate(j: JalaliDate): CivilDate {
  return toGregorian(j.jy, j.jm, j.jd);
}

/** Canonical zero-padded `YYYY/MM/DD` Jalali string (the API's `lastdate` shape). */
export function formatJalali(j: JalaliDate): string {
  const pad = (n: number, w: number): string => String(n).padStart(w, "0");
  return `${pad(j.jy, 4)}/${pad(j.jm, 2)}/${pad(j.jd, 2)}`;
}

/** Strictly parse `YYYY/MM/DD`; returns null for format or calendar errors. */
export function parseJalali(s: string): JalaliDate | null {
  const m = /^(\d{4})\/(\d{2})\/(\d{2})$/.exec(s);
  if (!m) return null;
  const j = { jy: Number(m[1]), jm: Number(m[2]), jd: Number(m[3]) };
  return isValidJalaaliDate(j.jy, j.jm, j.jd) ? j : null;
}

/** Add days in Jalali space (round-trips through Gregorian — boundary-safe). */
export function addJalaliDays(j: JalaliDate, days: number): JalaliDate {
  return toJalaliDate(addDays(toCivilDate(j), days));
}

/** Whole days from `a` to `b` (positive when b is later). */
export function jalaliDayDiff(a: JalaliDate, b: JalaliDate): number {
  const ga = toCivilDate(a);
  const gb = toCivilDate(b);
  const ms = Date.UTC(gb.gy, gb.gm - 1, gb.gd) - Date.UTC(ga.gy, ga.gm - 1, ga.gd);
  return Math.round(ms / 86_400_000);
}

/**
 * Saturday that starts the Iranian week containing the Tehran date of `now`.
 * Iranian weeks start on Saturday: days since Saturday = (dow + 1) % 7
 * (Sat → 0, Sun → 1, … Fri → 6).
 */
export function saturdayOfCurrentWeek(now: Date): CivilDate {
  const today = tehranCivilDate(now);
  const daysSinceSaturday = (dayOfWeek(today) + 1) % 7;
  return addDays(today, -daysSinceSaturday);
}

export interface UpcomingWeekWindow {
  /** Jalali Saturday of the CURRENT Iranian week → request `lastdate`. */
  currentWeekSaturday: string;
  /** Expected first day of the response (current Saturday + 7). */
  upcomingSaturday: string;
  /** Expected last day of the response (upcoming Saturday + 6). */
  upcomingFriday: string;
}

/**
 * Compute the upcoming-week window for an instant:
 *
 *  1. current Gregorian date in Asia/Tehran
 *  2. Saturday of the current Iranian week
 *  3. convert that Saturday to Jalali (`lastdate`)
 *  4. upcoming Saturday = +7 calendar days (expected response start)
 *  5. expected response end = upcoming Saturday + 6
 */
export function upcomingWeekWindow(now: Date): UpcomingWeekWindow {
  const currentSaturday = toJalaliDate(saturdayOfCurrentWeek(now));
  const upcoming = addJalaliDays(currentSaturday, 7);
  return {
    currentWeekSaturday: formatJalali(currentSaturday),
    upcomingSaturday: formatJalali(upcoming),
    upcomingFriday: formatJalali(addJalaliDays(upcoming, 6)),
  };
}

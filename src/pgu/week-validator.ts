/**
 * Structural validation of an upcoming-week Reservation response.
 *
 * The response is accepted ONLY when it is exactly the seven-day window the
 * monitor requested. Anything else — incomplete weeks, duplicate or foreign
 * dates, malformed shapes — is rejected with a *sanitized* reason code (never
 * response contents, cookies, or tokens). The runner records the reason as a
 * data error, keeps the last stored snapshot, and generates no notifications:
 * an invalid response must never be mistaken for an unpublished menu.
 */
import { addJalaliDays, formatJalali, jalaliDayDiff, parseJalali } from "./week-window";

export type WeekValidationReason =
  | "not-array"
  | "length"
  | "day-shape"
  | "invalid-date"
  | "duplicate-date"
  | "first-date-mismatch"
  | "last-date-mismatch"
  | "not-consecutive"
  | "meal-structure";

/** Thrown when the response does not match the expected seven-day window. */
export class WeekValidationError extends Error {
  constructor(public readonly reason: WeekValidationReason) {
    super(`upcoming week response failed validation (${reason})`);
    this.name = "WeekValidationError";
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Validate the raw JSON payload against the expected window.
 *
 * @param json parsed response body (any shape)
 * @param expectedFirstJalali canonical `YYYY/MM/DD` of the upcoming Saturday
 * @throws {WeekValidationError} with a sanitized reason code
 */
export function validateUpcomingWeek(json: unknown, expectedFirstJalali: string): void {
  const expected = parseJalali(expectedFirstJalali);
  if (!expected) {
    // Programmer error (the window comes from upcomingWeekWindow()), not a
    // response problem — fail loudly without touching response data.
    throw new Error("expected week start is not a valid Jalali date");
  }

  if (!Array.isArray(json)) {
    throw new WeekValidationError("not-array");
  }
  if (json.length !== 7) {
    throw new WeekValidationError("length");
  }

  const expectedLast = addJalaliDays(expected, 6);
  const seen = new Set<string>();
  const dates: string[] = [];

  for (const day of json) {
    if (!isPlainObject(day)) {
      throw new WeekValidationError("day-shape");
    }

    const rawDate = day["DayDate"];
    if (typeof rawDate !== "string") {
      throw new WeekValidationError("invalid-date");
    }
    const parsedDate = parseJalali(rawDate);
    if (!parsedDate) {
      throw new WeekValidationError("invalid-date");
    }
    const canonical = formatJalali(parsedDate);
    if (seen.has(canonical)) {
      throw new WeekValidationError("duplicate-date");
    }
    seen.add(canonical);
    dates.push(canonical);

    // Each day must carry its meal structure (array of meal objects). An
    // empty array is allowed — unpublished days may list no meals.
    const meals = day["Meals"];
    if (!Array.isArray(meals) || !meals.every(isPlainObject)) {
      throw new WeekValidationError("meal-structure");
    }
  }

  const first = dates[0]!;
  const last = dates[6]!;
  if (first !== formatJalali(expected)) {
    throw new WeekValidationError("first-date-mismatch");
  }
  if (last !== formatJalali(expectedLast)) {
    throw new WeekValidationError("last-date-mismatch");
  }
  for (let i = 1; i < dates.length; i++) {
    const prev = parseJalali(dates[i - 1]!)!;
    const curr = parseJalali(dates[i]!)!;
    if (jalaliDayDiff(prev, curr) !== 1) {
      throw new WeekValidationError("not-consecutive");
    }
  }
}

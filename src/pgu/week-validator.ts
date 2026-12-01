/**
 * Structural validation of an upcoming-week Reservation response.
 *
 * The response is accepted ONLY when it is exactly the seven-day window the
 * monitor requested AND every day carries the verified three-meal structure
 * (MealId 1/2/3, each dated like its parent day — unpublished days included:
 * their FoodMenu arrays are empty, but the Meals array never is). Anything
 * else is rejected with a *sanitized* reason code (never response contents,
 * cookies, or tokens). The runner records the reason as a data error, keeps
 * the last stored snapshot, and generates no notifications: an invalid
 * response must never be mistaken for an unpublished menu.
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
  | "meal-structure"
  | "meal-ids"
  | "meal-date-mismatch";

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

const EXPECTED_MEAL_IDS = [1, 2, 3] as const;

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

  // Pass 1 — day shape and the window's date spine.
  const dates: string[] = [];
  const seen = new Set<string>();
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
  }

  const expectedLast = addJalaliDays(expected, 6);
  if (dates[0] !== formatJalali(expected)) {
    throw new WeekValidationError("first-date-mismatch");
  }
  if (dates[6] !== formatJalali(expectedLast)) {
    throw new WeekValidationError("last-date-mismatch");
  }
  for (let i = 1; i < dates.length; i++) {
    const prev = parseJalali(dates[i - 1]!)!;
    const curr = parseJalali(dates[i]!)!;
    if (jalaliDayDiff(prev, curr) !== 1) {
      throw new WeekValidationError("not-consecutive");
    }
  }

  // Pass 2 — the verified three-meal structure per day. Every observed day
  // (published or not) has exactly three meals: 1 = breakfast, 2 = lunch,
  // 3 = dinner, each stamped with its parent day's date. Empty FoodMenu on
  // unpublished days is fine; an empty or partial Meals array is not.
  for (const [i, day] of (json as Record<string, unknown>[]).entries()) {
    const dayDate = dates[i]!;
    const meals = day["Meals"];
    if (!Array.isArray(meals) || meals.length === 0 || meals.length !== 3) {
      throw new WeekValidationError("meal-structure");
    }

    const ids = new Set<number>();
    for (const meal of meals) {
      if (!isPlainObject(meal)) {
        throw new WeekValidationError("meal-structure");
      }
      const id = meal["MealId"];
      if (typeof id !== "number" || !Number.isInteger(id) || ids.has(id)) {
        throw new WeekValidationError("meal-ids");
      }
      ids.add(id);

      const mealDate = meal["Date"];
      if (typeof mealDate !== "string" || mealDate !== dayDate) {
        throw new WeekValidationError("meal-date-mismatch");
      }
    }
    for (const id of EXPECTED_MEAL_IDS) {
      if (!ids.has(id)) {
        throw new WeekValidationError("meal-ids");
      }
    }
  }
}

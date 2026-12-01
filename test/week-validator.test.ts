import { describe, expect, it } from "vitest";
import { addJalaliDays, formatJalali, parseJalali } from "../src/pgu/week-window";
import { unpublishedWeek } from "./helpers";
import { WeekValidationError, validateUpcomingWeek } from "../src/pgu/week-validator";

const FIRST = "1405/09/14"; // verified upcoming Saturday for NOW in client tests

function daysFrom(first: string, count = 7, mutate?: (dates: string[]) => unknown[]): unknown[] {
  const base = parseJalali(first)!;
  const dates: string[] = [];
  for (let i = 0; i < count; i++) {
    dates.push(formatJalali(addJalaliDays(base, i)));
  }
  const finalDates = mutate ? mutate(dates) : dates;
  return finalDates.map((d) => ({
    DayDate: d,
    // Valid three-meal structure, stamped with the day's date.
    Meals: [1, 2, 3].map((mealId) => ({ MealId: mealId, Date: d })),
  }));
}

function expectReason(json: unknown, reason: string): void {
  try {
    validateUpcomingWeek(json, FIRST);
    expect.unreachable(`expected WeekValidationError (${reason})`);
  } catch (err) {
    expect(err).toBeInstanceOf(WeekValidationError);
    expect((err as WeekValidationError).reason).toBe(reason);
    // The error message carries only the sanitized reason code.
    expect((err as Error).message).toBe(`upcoming week response failed validation (${reason})`);
  }
}

describe("validateUpcomingWeek", () => {
  it("accepts a correct seven-day upcoming response", () => {
    expect(() => validateUpcomingWeek(daysFrom(FIRST), FIRST)).not.toThrow();
    // Full window matches spec §4: 1405/09/14 … 1405/09/20.
    const json = daysFrom(FIRST) as Array<{ DayDate: string }>;
    expect(json[0]!.DayDate).toBe("1405/09/14");
    expect(json[6]!.DayDate).toBe("1405/09/20");
  });

  it("rejects an incorrect first date", () => {
    // Sunday-start window (the old synthetic window) must not be accepted.
    expectReason(daysFrom("1405/09/15"), "first-date-mismatch");
  });

  it("rejects an incorrect final date", () => {
    const dates = Array.from({ length: 7 }, (_, i) => formatJalali(addJalaliDays(parseJalali(FIRST)!, i)));
    dates[6] = formatJalali(addJalaliDays(parseJalali(FIRST)!, 7)); // first+7 instead of +6
    expectReason(daysFrom(FIRST, 7, () => dates), "last-date-mismatch");
  });

  it("rejects a missing day", () => {
    expectReason(daysFrom(FIRST, 6), "length");
  });

  it("rejects duplicate days", () => {
    expectReason(
      daysFrom(FIRST, 7, (dates) => [dates[0]!, ...dates.slice(1, 6), dates[1]!]),
      "duplicate-date",
    );
  });

  it("rejects invalid dates", () => {
    expectReason(daysFrom(FIRST, 7, (dates) => ["1405/99/99", ...dates.slice(1)]), "invalid-date");
    expectReason(daysFrom(FIRST, 7, (dates) => ["not-a-date", ...dates.slice(1)]), "invalid-date");
    expectReason(daysFrom(FIRST, 7, (dates) => ["1405/12/30", ...dates.slice(1)]), "invalid-date");
    expectReason(daysFrom(FIRST, 7, (dates) => [14050914, ...dates.slice(1)] as unknown[]), "invalid-date");
  });

  it("rejects a non-consecutive middle day", () => {
    const dates = Array.from({ length: 7 }, (_, i) => formatJalali(addJalaliDays(parseJalali(FIRST)!, i)));
    // Keep first/last correct but jump over a day in the middle.
    dates[5] = formatJalali(addJalaliDays(parseJalali(FIRST)!, 8));
    expectReason(daysFrom(FIRST, 7, () => dates), "not-consecutive");
  });

  it("rejects malformed responses", () => {
    expectReason({ error: "unexpected shape" }, "not-array");
    expectReason(null, "not-array");
    expectReason("1405/09/14", "not-array");
    // Day-level shape errors:
    const badDay = daysFrom(FIRST) as unknown[];
    badDay[2] = "not-an-object";
    expectReason(badDay, "day-shape");
  });

  it("rejects days without a meal structure", () => {
    const noMeals = daysFrom(FIRST) as Array<Record<string, unknown>>;
    delete noMeals[4]!["Meals"];
    expectReason(noMeals, "meal-structure");

    const badMeals = daysFrom(FIRST) as Array<Record<string, unknown>>;
    badMeals[4]!["Meals"] = "none";
    expectReason(badMeals, "meal-structure");
  });

  it("accepts a valid unpublished week: 21 meals, empty FoodMenu arrays", () => {
    // The real unpublished fixture: every day has all three meals (state 5)
    // and empty FoodMenu/FoodTypeMenu arrays — never an empty Meals array.
    expect(() => validateUpcomingWeek(unpublishedWeek, "1405/09/08")).not.toThrow();
    const mealCount = (unpublishedWeek as Array<{ Meals: unknown[] }>).reduce(
      (n, day) => n + day.Meals.length,
      0,
    );
    expect(mealCount).toBe(21);
    for (const day of unpublishedWeek as Array<{ Meals: Array<{ FoodMenu: unknown[] }> }>) {
      for (const meal of day.Meals) {
        expect(meal.FoodMenu).toEqual([]);
      }
    }
  });

  it("rejects an empty Meals array", () => {
    const json = daysFrom(FIRST).map((d) => ({
      ...(d as Record<string, unknown>),
      Meals: [],
    }));
    expectReason(json, "meal-structure");
  });

  it("rejects a day with only two meals", () => {
    const json = daysFrom(FIRST).map((d, i) => {
      if (i !== 2) return d;
      const dayDate = (d as { DayDate: string }).DayDate;
      return {
        ...(d as Record<string, unknown>),
        Meals: [1, 2].map((mealId) => ({ MealId: mealId, Date: dayDate })),
      };
    });
    expectReason(json, "meal-structure");
  });

  it("rejects duplicate MealIds and missing MealId 3", () => {
    const withDuplicates = daysFrom(FIRST).map((d, i) =>
      i === 0
        ? {
            ...(d as Record<string, unknown>),
            Meals: [
              { MealId: 1, Date: (d as { DayDate: string }).DayDate },
              { MealId: 2, Date: (d as { DayDate: string }).DayDate },
              { MealId: 2, Date: (d as { DayDate: string }).DayDate },
            ],
          }
        : d,
    );
    expectReason(withDuplicates, "meal-ids");

    // Three unique ids but not {1,2,3} — MealId 3 is missing.
    const missingThree = daysFrom(FIRST).map((d, i) =>
      i === 0
        ? {
            ...(d as Record<string, unknown>),
            Meals: [1, 2, 4].map((mealId) => ({ MealId: mealId, Date: (d as { DayDate: string }).DayDate })),
          }
        : d,
    );
    expectReason(missingThree, "meal-ids");
  });

  it("rejects a non-integer MealId", () => {
    const json = daysFrom(FIRST).map((d, i) =>
      i === 0
        ? {
            ...(d as Record<string, unknown>),
            Meals: [
              { MealId: 1, Date: (d as { DayDate: string }).DayDate },
              { MealId: 2.5, Date: (d as { DayDate: string }).DayDate },
              { MealId: 3, Date: (d as { DayDate: string }).DayDate },
            ],
          }
        : d,
    );
    expectReason(json, "meal-ids");
  });

  it("rejects meal dates inconsistent with their parent day", () => {
    const json = daysFrom(FIRST).map((d, i) =>
      i === 1
        ? {
            ...(d as Record<string, unknown>),
            Meals: [1, 2, 3].map((mealId) => ({
              MealId: mealId,
              Date: "1405/09/01", // stale date that does not match DayDate
            })),
          }
        : d,
    );
    expectReason(json, "meal-date-mismatch");
  });

  it("fails loudly on an invalid expected window (programmer error)", () => {
    expect(() => validateUpcomingWeek(daysFrom(FIRST), "1405/9/14")).toThrow(
      "expected week start is not a valid Jalali date",
    );
  });
});

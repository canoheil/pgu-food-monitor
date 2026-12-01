import { describe, expect, it } from "vitest";
import { addJalaliDays, formatJalali, parseJalali } from "../src/pgu/week-window";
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
    Meals: [{ MealId: 1 }, { MealId: 2 }, { MealId: 3 }],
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

  it("allows an empty Meals array (unpublished days may list none)", () => {
    const json = daysFrom(FIRST, 7, (dates) => dates).map((d) => ({
      ...(d as Record<string, unknown>),
      Meals: [],
    }));
    expect(() => validateUpcomingWeek(json, FIRST)).not.toThrow();
  });

  it("fails loudly on an invalid expected window (programmer error)", () => {
    expect(() => validateUpcomingWeek(daysFrom(FIRST), "1405/9/14")).toThrow(
      "expected week start is not a valid Jalali date",
    );
  });
});

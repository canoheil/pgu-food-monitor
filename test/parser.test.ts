import { describe, expect, it } from "vitest";
import { parseReservationResponse, ReservationParseError } from "../src/pgu/parser";
import { mixedWeek, publishedWeek, unpublishedWeek } from "./helpers";

describe("parseReservationResponse", () => {
  it("parses a seven-day response", () => {
    const days = parseReservationResponse(unpublishedWeek);
    expect(days).toHaveLength(7);
    expect(days.map((d) => d.DayDate)).toEqual([
      "1405/09/08",
      "1405/09/09",
      "1405/09/10",
      "1405/09/11",
      "1405/09/12",
      "1405/09/13",
      "1405/09/14",
    ]);
  });

  it("parses three meals per day with the observed meal ids", () => {
    const days = parseReservationResponse(publishedWeek);
    for (const day of days) {
      expect(day.Meals).toHaveLength(3);
      expect(day.Meals.map((m) => m.MealId)).toEqual([1, 2, 3]);
      expect(day.Meals.map((m) => m.MealName)).toEqual(["صبحانه", "ناهار", "شام"]);
    }
  });

  it("identifies unpublished meals (state 5, empty menu)", () => {
    const days = parseReservationResponse(unpublishedWeek);
    for (const meal of days.flatMap((d) => d.Meals)) {
      expect(meal.MealState).toBe(5);
      expect(meal.MealStateTitle).toBe("برنامه رزرو تعریف نشده است");
      expect(meal.FoodMenu).toEqual([]);
      expect(meal.FoodTypeMenu).toEqual([]);
    }
  });

  it("identifies active meals (state 0) with published food", () => {
    const days = parseReservationResponse(publishedWeek);
    const lunch = days[0]!.Meals.find((m) => m.MealId === 2)!;
    expect(lunch.MealState).toBe(0);
    expect(lunch.MealStateTitle).toBe("فعال");
    expect(lunch.FoodMenu.length).toBeGreaterThan(0);
    expect(lunch.FoodMenu[0]!.SelfMenu.length).toBeGreaterThan(0);
  });

  it("identifies outside-schedule meals (state 4) that still carry a menu", () => {
    const days = parseReservationResponse(publishedWeek);
    const dinner = days[2]!.Meals.find((m) => m.MealId === 3)!;
    expect(dinner.MealState).toBe(4);
    expect(dinner.MealStateTitle).toBe("خارج از محدوده برنامه زمانبندی رزرو");
    expect(dinner.FoodMenu.length).toBeGreaterThan(0);
  });

  it("keeps unknown MealState values verbatim for conservative classification", () => {
    const days = parseReservationResponse(publishedWeek);
    const dinner = days[4]!.Meals.find((m) => m.MealId === 3)!;
    expect(dinner.MealState).toBe(1);
    expect(dinner.MealStateTitle).toBe("رزرو شده ها");
  });

  it("strips LastReserved and never retains personal data", () => {
    const days = parseReservationResponse(unpublishedWeek);
    const serialized = JSON.stringify(days);
    expect(serialized).not.toContain("LastReserved");
    expect(serialized).not.toContain("ReserveId");
    expect(serialized).not.toContain("DeviceId");
    expect(serialized).not.toContain("StudentNumber");
    expect(serialized).not.toContain("9999999999");
    for (const meal of days.flatMap((d) => d.Meals)) {
      expect(meal).not.toHaveProperty("LastReserved");
    }
  });

  it("keeps synthetic fixture data consistent across fixtures", () => {
    expect(parseReservationResponse(mixedWeek)).toHaveLength(7);
  });

  it("rejects malformed responses", () => {
    expect(() => parseReservationResponse(null)).toThrow(ReservationParseError);
    expect(() => parseReservationResponse(undefined)).toThrow(ReservationParseError);
    expect(() => parseReservationResponse("nope")).toThrow(ReservationParseError);
    expect(() => parseReservationResponse({ days: [] })).toThrow(ReservationParseError);
    expect(() => parseReservationResponse([])).toThrow(ReservationParseError);
    expect(() => parseReservationResponse([42])).toThrow(ReservationParseError);
    expect(() => parseReservationResponse([null])).toThrow(ReservationParseError);
    expect(() => parseReservationResponse([[]])).toThrow(ReservationParseError);
  });

  it("tolerates missing optional meal fields with safe defaults", () => {
    const days = parseReservationResponse([
      { DayDate: "1405/09/08", Meals: [{ MealId: 2, MealState: 0 }] },
    ]);
    const meal = days[0]!.Meals[0]!;
    expect(meal.FoodMenu).toEqual([]);
    expect(meal.FoodCountLimit).toEqual([]);
    expect(meal.MealStateTitle).toBe("");
    expect(meal.CanChangeSelf).toBe(false);
  });
});

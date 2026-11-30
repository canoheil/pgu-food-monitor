import { describe, expect, it } from "vitest";
import { classifyMeal, classifyMealState, hasPublishedMenu } from "../src/pgu/state-classifier";
import type { ReservationMeal } from "../src/pgu/types";

function meal(overrides: Partial<ReservationMeal>): ReservationMeal {
  return {
    Id: 1,
    Date: "1405/09/08",
    MiladiDayDate: "2026-11-29",
    DayName: "شنبه",
    MealId: 2,
    MealName: "ناهار",
    MealState: 0,
    CanChangeSelf: false,
    MealStateTitle: "",
    FoodCountLimit: [],
    FoodTypeMenu: [],
    FoodMenu: [],
    ...overrides,
  };
}

describe("classifyMealState", () => {
  it("maps state 5 to UNPUBLISHED", () => {
    expect(classifyMealState(5)).toBe("UNPUBLISHED");
  });

  it("maps state 0 to RESERVATION_OPEN", () => {
    expect(classifyMealState(0)).toBe("RESERVATION_OPEN");
  });

  it("maps state 4 to OUTSIDE_SCHEDULE", () => {
    expect(classifyMealState(4)).toBe("OUTSIDE_SCHEDULE");
  });

  it("maps state 1 (رزرو شده ها) to UNKNOWN until verified", () => {
    expect(classifyMealState(1)).toBe("UNKNOWN");
  });

  it("maps any other unexpected state to UNKNOWN", () => {
    expect(classifyMealState(2)).toBe("UNKNOWN");
    expect(classifyMealState(3)).toBe("UNKNOWN");
    expect(classifyMealState(99)).toBe("UNKNOWN");
    expect(classifyMealState(-1)).toBe("UNKNOWN");
  });
});

describe("hasPublishedMenu", () => {
  it("is true only when FoodMenu contains items", () => {
    expect(hasPublishedMenu(meal({ FoodMenu: [] }))).toBe(false);
    expect(
      hasPublishedMenu(
        meal({
          FoodMenu: [
            {
              FoodId: 1,
              FoodName: "x",
              PictureUrl: [],
              FoodType: 1,
              Compounds: "",
              FoodState: 0,
              SelfMenu: [],
            },
          ],
        }),
      ),
    ).toBe(true);
  });
});

describe("classifyMeal", () => {
  it("keeps menu publication and reservation availability separate", () => {
    // State 4 outside schedule but menu IS published.
    const c = classifyMeal(meal({ MealState: 4, FoodMenu: [{ FoodId: 1, FoodName: "x", PictureUrl: [], FoodType: 1, Compounds: "", FoodState: 0, SelfMenu: [] }] }));
    expect(c.internalState).toBe("OUTSIDE_SCHEDULE");
    expect(c.hasPublishedMenu).toBe(true);

    // State 5 unpublished with empty menu.
    const u = classifyMeal(meal({ MealState: 5 }));
    expect(u.internalState).toBe("UNPUBLISHED");
    expect(u.hasPublishedMenu).toBe(false);
  });
});

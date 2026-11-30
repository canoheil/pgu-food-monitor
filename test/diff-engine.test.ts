import { describe, expect, it } from "vitest";
import { diffMeal } from "../src/monitor/diff-engine";
import { normalizeWeek } from "../src/pgu/normalizer";
import { parseReservationResponse } from "../src/pgu/parser";
import type { ReservationResponse } from "../src/pgu/types";
import { findMeal, mixedWeek, normalizedWeek, publishedWeek, unpublishedWeek } from "./helpers";

const DATE = "1405/09/08";

function rawClone(raw: unknown): ReservationResponse {
  return parseReservationResponse(structuredClone(raw));
}

describe("diffMeal — baseline", () => {
  it("marks a first-seen meal as baseline with no publication flags", () => {
    const curr = findMeal(normalizedWeek(publishedWeek), DATE, 2);
    const diff = diffMeal(null, curr);
    expect(diff.isBaseline).toBe(true);
    expect(diff.menuPublished).toBe(false);
    expect(diff.reservationOpened).toBe(false);
    expect(diff.stateChanged).toBe(false);
    expect(diff.fromState).toBeNull();
    expect(diff.addedOfferings).toEqual([]);
    expect(diff.removedOfferings).toEqual([]);
    expect(diff.changedOfferings).toEqual([]);
  });
});

describe("diffMeal — weekly publication", () => {
  it("detects the initial publication of a previously unpublished meal", () => {
    const prev = findMeal(normalizedWeek(unpublishedWeek), DATE, 2);
    const curr = findMeal(normalizedWeek(publishedWeek), DATE, 2);
    const diff = diffMeal(prev, curr);
    expect(diff.isBaseline).toBe(false);
    expect(diff.menuPublished).toBe(true);
    expect(diff.reservationOpened).toBe(true); // 5 -> 0
    expect(diff.stateChanged).toBe(true);
    expect(diff.fromState).toBe("UNPUBLISHED");
    expect(diff.toState).toBe("RESERVATION_OPEN");
    expect(diff.addedOfferings.length).toBe(10);
    expect(diff.removedOfferings).toEqual([]);
    expect(diff.contentChanged).toBe(true);
  });

  it("detects partial publication only for the meals that gained a menu", () => {
    const prevWeek = normalizedWeek(unpublishedWeek);
    const currWeek = normalizedWeek(mixedWeek);
    const published: string[] = [];
    const untouched: string[] = [];
    for (const curr of currWeek) {
      const prev = findMeal(prevWeek, curr.date, curr.mealId);
      const diff = diffMeal(prev, curr);
      if (diff.menuPublished) published.push(`${curr.date}|${curr.mealId}`);
      else {
        expect(diff.contentChanged).toBe(false);
        expect(diff.addedOfferings).toEqual([]);
        untouched.push(`${curr.date}|${curr.mealId}`);
      }
    }
    // Saturday lunch (state 0) and Sunday dinner (state 4 with menu).
    expect(published).toEqual(["1405/09/08|2", "1405/09/09|3"]);
    expect(untouched).toHaveLength(19);
  });

  it("reports no changes when polling an unchanged published week", () => {
    const prevWeek = normalizedWeek(publishedWeek);
    const currWeek = normalizedWeek(publishedWeek);
    for (const curr of currWeek) {
      const prev = findMeal(prevWeek, curr.date, curr.mealId);
      const diff = diffMeal(prev, curr);
      expect(diff.isBaseline).toBe(false);
      expect(diff.menuPublished).toBe(false);
      expect(diff.reservationOpened).toBe(false);
      expect(diff.stateChanged).toBe(false);
      expect(diff.addedOfferings).toEqual([]);
      expect(diff.removedOfferings).toEqual([]);
      expect(diff.changedOfferings).toEqual([]);
      expect(diff.contentChanged).toBe(false);
    }
  });
});

describe("diffMeal — food-level changes", () => {
  it("detects newly added food independently of MealState", () => {
    const prevWeek = normalizedWeek(publishedWeek);
    const mutated = rawClone(publishedWeek);
    mutated[0]!.Meals.find((m) => m.MealId === 2)!.FoodMenu.push({
      FoodId: 599,
      FoodName: "پیتزا مخصوص",
      PictureUrl: [],
      FoodType: 1,
      Compounds: "",
      FoodState: 0,
      SelfMenu: [
        {
          SelfId: 1,
          SelfName: "سلف مرکزی",
          Price: 500000,
          Yarane: 150000,
          ShowPrice: 350000,
          MaxReserveCount: 1,
          HasDailySale: false,
        },
      ],
    });
    const currWeek = normalizeWeek(mutated);
    const prev = findMeal(prevWeek, DATE, 2);
    const curr = findMeal(currWeek, DATE, 2);
    const diff = diffMeal(prev, curr);
    expect(diff.menuPublished).toBe(false);
    expect(diff.addedOfferings).toHaveLength(1);
    expect(diff.addedOfferings[0]!.foodId).toBe(599);
    expect(diff.removedOfferings).toEqual([]);
    expect(diff.changedOfferings).toEqual([]);
  });

  it("detects removed food", () => {
    const prevWeek = normalizedWeek(publishedWeek);
    const mutated = rawClone(publishedWeek);
    const lunch = mutated[0]!.Meals.find((m) => m.MealId === 2)!;
    const removedFood = lunch.FoodMenu.splice(0, 1)[0]!; // چلو کباب کوبیده, 2 selves
    const currWeek = normalizeWeek(mutated);
    const diff = diffMeal(findMeal(prevWeek, DATE, 2), findMeal(currWeek, DATE, 2));
    expect(diff.removedOfferings).toHaveLength(removedFood.SelfMenu.length);
    expect(diff.removedOfferings.map((o) => o.foodName)).toEqual([
      removedFood.FoodName,
      removedFood.FoodName,
    ]);
    expect(diff.addedOfferings).toEqual([]);
  });

  it("detects changed food details (price change)", () => {
    const prevWeek = normalizedWeek(publishedWeek);
    const mutated = rawClone(publishedWeek);
    const target = mutated[0]!.Meals.find((m) => m.MealId === 2)!.FoodMenu[0]!;
    target.SelfMenu[0]!.Price = 999999;
    const currWeek = normalizeWeek(mutated);
    const diff = diffMeal(findMeal(prevWeek, DATE, 2), findMeal(currWeek, DATE, 2));
    expect(diff.changedOfferings).toHaveLength(1);
    const change = diff.changedOfferings[0]!;
    expect(change.offering.foodId).toBe(target.FoodId);
    expect(change.fields.map((f) => f.field)).toEqual(["price"]);
    expect(change.fields[0]).toMatchObject({ from: 450000, to: 999999 });
  });

  it("tracks SelfMenu (cafeteria) offerings independently", () => {
    const prevWeek = normalizedWeek(publishedWeek);
    const mutated = rawClone(publishedWeek);
    const food = mutated[0]!.Meals.find((m) => m.MealId === 2)!.FoodMenu[0]!;
    expect(food.FoodId).toBe(501);
    expect(food.SelfMenu).toHaveLength(2);
    // Change only the central cafeteria's price; the dorm cafeteria is untouched.
    food.SelfMenu[0]!.Price = 123456;
    const currWeek = normalizeWeek(mutated);
    const diff = diffMeal(findMeal(prevWeek, DATE, 2), findMeal(currWeek, DATE, 2));
    expect(diff.changedOfferings).toHaveLength(1);
    expect(diff.changedOfferings[0]!.offering.selfId).toBe(1);
    expect(diff.addedOfferings).toEqual([]);
    expect(diff.removedOfferings).toEqual([]);
  });

  it("detects an added cafeteria for an existing food as a new offering", () => {
    const prevWeek = normalizedWeek(publishedWeek);
    const mutated = rawClone(publishedWeek);
    const food = mutated[0]!.Meals.find((m) => m.MealId === 2)!.FoodMenu[0]!;
    food.SelfMenu.push({
      SelfId: 3,
      SelfName: "سلف دانشکده",
      Price: 400000,
      Yarane: 150000,
      ShowPrice: 250000,
      MaxReserveCount: 1,
      HasDailySale: false,
    });
    const currWeek = normalizeWeek(mutated);
    const diff = diffMeal(findMeal(prevWeek, DATE, 2), findMeal(currWeek, DATE, 2));
    expect(diff.addedOfferings).toHaveLength(1);
    expect(diff.addedOfferings[0]).toMatchObject({ foodId: 501, selfId: 3 });
    expect(diff.changedOfferings).toEqual([]);
  });
});

describe("diffMeal — reservation state transitions", () => {
  it("detects reservation opening on an already-published meal", () => {
    const prevRaw = rawClone(publishedWeek);
    const target = prevRaw[0]!.Meals.find((m) => m.MealId === 2)!;
    target.MealState = 4;
    target.MealStateTitle = "خارج از محدوده برنامه زمانبندی رزرو";
    const currRaw = rawClone(publishedWeek);

    const diff = diffMeal(
      findMeal(normalizeWeek(prevRaw), DATE, 2),
      findMeal(normalizeWeek(currRaw), DATE, 2),
    );
    expect(diff.reservationOpened).toBe(true);
    expect(diff.menuPublished).toBe(false); // menu existed on both sides
    expect(diff.fromState).toBe("OUTSIDE_SCHEDULE");
    expect(diff.toState).toBe("RESERVATION_OPEN");
    expect(diff.addedOfferings).toEqual([]);
  });

  it("detects a transition to outside-schedule as a state change", () => {
    const currRaw = rawClone(publishedWeek);
    const target = currRaw[0]!.Meals.find((m) => m.MealId === 2)!;
    target.MealState = 4;
    target.MealStateTitle = "خارج از محدوده برنامه زمانبندی رزرو";
    const diff = diffMeal(
      findMeal(normalizedWeek(publishedWeek), DATE, 2),
      findMeal(normalizeWeek(currRaw), DATE, 2),
    );
    expect(diff.stateChanged).toBe(true);
    expect(diff.reservationOpened).toBe(false);
    expect(diff.menuPublished).toBe(false);
    expect(diff.fromState).toBe("RESERVATION_OPEN");
    expect(diff.toState).toBe("OUTSIDE_SCHEDULE");
  });

  it("treats unknown states conservatively (state 1 -> 0 still signals opening)", () => {
    // Published-week Wednesday dinner has state 1 (UNKNOWN) with a menu.
    const currRaw = rawClone(publishedWeek);
    const target = currRaw[4]!.Meals.find((m) => m.MealId === 3)!;
    expect(target.MealState).toBe(1);
    target.MealState = 0;
    target.MealStateTitle = "فعال";
    const diff = diffMeal(
      findMeal(normalizedWeek(publishedWeek), "1405/09/12", 3),
      findMeal(normalizeWeek(currRaw), "1405/09/12", 3),
    );
    expect(diff.fromState).toBe("UNKNOWN");
    expect(diff.toState).toBe("RESERVATION_OPEN");
    expect(diff.reservationOpened).toBe(true);
    expect(diff.menuPublished).toBe(false);
  });
});

describe("diffMeal — false-positive guards", () => {
  it("produces no diff for different JSON array ordering", () => {
    const prevWeek = normalizedWeek(publishedWeek);
    const mutated = rawClone(publishedWeek);
    for (const day of mutated) {
      day.Meals = [...day.Meals].reverse();
      for (const meal of day.Meals) {
        meal.FoodMenu = [...meal.FoodMenu].reverse();
        for (const food of meal.FoodMenu) food.SelfMenu = [...food.SelfMenu].reverse();
      }
    }
    const currWeek = normalizeWeek(mutated);
    expect(currWeek).toHaveLength(21);
    for (const curr of currWeek) {
      const prev = findMeal(prevWeek, curr.date, curr.mealId);
      const diff = diffMeal(prev, curr);
      expect(diff.contentChanged).toBe(false);
      expect(diff.addedOfferings).toEqual([]);
      expect(diff.removedOfferings).toEqual([]);
      expect(diff.changedOfferings).toEqual([]);
      expect(diff.menuPublished).toBe(false);
    }
  });

  it("produces no diff when only LastReserved differs", () => {
    const prevWeek = normalizedWeek(unpublishedWeek);
    const mutated = structuredClone(unpublishedWeek) as unknown as ReservationResponse;
    for (const day of mutated) {
      for (const meal of day.Meals) {
        (meal as unknown as { LastReserved: unknown[] }).LastReserved = [
          { ReserveId: 777, DeviceId: "changed-device" },
        ];
      }
    }
    const currWeek = normalizeWeek(mutated);
    for (const curr of currWeek) {
      const diff = diffMeal(findMeal(prevWeek, curr.date, curr.mealId), curr);
      expect(diff.contentChanged).toBe(false);
      expect(diff.menuPublished).toBe(false);
    }
  });

  it("produces no diff when only ActiveDay differs", () => {
    const prevWeek = normalizedWeek(publishedWeek);
    const mutated = rawClone(publishedWeek);
    for (const day of mutated) day.ActiveDay = !day.ActiveDay;
    const currWeek = normalizeWeek(mutated);
    for (const curr of currWeek) {
      const diff = diffMeal(findMeal(prevWeek, curr.date, curr.mealId), curr);
      expect(diff.contentChanged).toBe(false);
      expect(diff.menuPublished).toBe(false);
      expect(diff.stateChanged).toBe(false);
    }
  });
});

describe("diffMeal — meal configuration changes", () => {
  it("detects a FoodCountLimit numeric change as a meal config change", () => {
    const base = normalizedWeek(publishedWeek);
    const raw = rawClone(publishedWeek);
    raw[0]!.Meals.find((m) => m.MealId === 2)!.FoodCountLimit[0]!.MaxCount = 3;
    const diff = diffMeal(findMeal(base, DATE, 2), findMeal(normalizeWeek(raw), DATE, 2));

    expect(diff.mealConfigChanged).toBe(true);
    expect(diff.mealConfigChanges).toEqual([
      {
        field: "foodCountLimits",
        from: [{ foodType: 2, priceType: 1, maxCount: 0, totalCount: 100 }],
        to: [{ foodType: 2, priceType: 1, maxCount: 3, totalCount: 100 }],
      },
    ]);
    // No food-level noise: the menu itself is untouched.
    expect(diff.addedOfferings).toEqual([]);
    expect(diff.removedOfferings).toEqual([]);
    expect(diff.changedOfferings).toEqual([]);
    expect(diff.menuPublished).toBe(false);
    expect(diff.stateChanged).toBe(false);
  });

  it("detects a SelfMenu MaxReserveCount change as an opaque offering change", () => {
    const base = normalizedWeek(publishedWeek);
    const raw = rawClone(publishedWeek);
    raw[0]!.Meals.find((m) => m.MealId === 2)!.FoodMenu[0]!.SelfMenu[0]!.MaxReserveCount = 4;
    const diff = diffMeal(findMeal(base, DATE, 2), findMeal(normalizeWeek(raw), DATE, 2));

    expect(diff.changedOfferings).toHaveLength(1);
    expect(diff.changedOfferings[0]!.fields).toEqual([
      { field: "maxReserveCount", from: 1, to: 4 },
    ]);
    // Capacity numbers are stored and compared opaquely — no meal-level event.
    expect(diff.mealConfigChanged).toBe(false);
    expect(diff.addedOfferings).toEqual([]);
    expect(diff.removedOfferings).toEqual([]);
  });

  it("ignores DayState changes (UI state, not a menu signal)", () => {
    const base = normalizedWeek(publishedWeek);
    const raw = rawClone(publishedWeek);
    raw[0]!.DayState = 99;
    const diff = diffMeal(findMeal(base, DATE, 2), findMeal(normalizeWeek(raw), DATE, 2));

    expect(diff.contentChanged).toBe(false);
    expect(diff.menuPublished).toBe(false);
    expect(diff.stateChanged).toBe(false);
    expect(diff.mealConfigChanged).toBe(false);
    expect(diff.changedOfferings).toEqual([]);
  });
});

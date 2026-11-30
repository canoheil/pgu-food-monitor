import type { NormalizedFoodOffering, NormalizedMeal, ReservationDay, ReservationMeal } from "./types";
import { classifyMeal } from "./state-classifier";
import { fnv1aHash } from "../utils/hash";

/**
 * Normalize a single upstream meal into a storage-friendly, order-independent
 * shape. Food offerings are expanded so that each (date, mealId, foodId, selfId)
 * combination becomes its own record — one food can be offered at several
 * cafeterias with different prices.
 */
export function normalizeMeal(meal: ReservationMeal): NormalizedMeal {
  const offerings: NormalizedFoodOffering[] = [];
  const foodMenu = Array.isArray(meal.FoodMenu) ? meal.FoodMenu : [];

  for (const food of foodMenu) {
    const selfMenu = Array.isArray(food.SelfMenu) ? food.SelfMenu : [];
    for (const self of selfMenu) {
      offerings.push({
        date: meal.Date,
        mealId: meal.MealId,
        foodId: food.FoodId,
        selfId: self.SelfId,
        foodName: food.FoodName ?? "",
        selfName: self.SelfName ?? "",
        foodType: food.FoodType ?? 0,
        price: typeof self.Price === "number" ? self.Price : 0,
        showPrice: typeof self.ShowPrice === "number" ? self.ShowPrice : 0,
        yarane: typeof self.Yarane === "number" ? self.Yarane : 0,
        foodState: food.FoodState ?? 0,
        hasDailySale: Boolean(self.HasDailySale),
        compounds: typeof food.Compounds === "string" ? food.Compounds : "",
        // Sorted: picture order is presentation noise, not a real change.
        pictureUrl: [...(Array.isArray(food.PictureUrl) ? food.PictureUrl : [])].sort(),
        // Opaque copy — stored and compared as a number, never read as capacity.
        maxReserveCount:
          typeof self.MaxReserveCount === "number" ? self.MaxReserveCount : 0,
      });
    }
  }

  // Sort by stable identities so that a different JSON array order never causes
  // a false-positive change (spec §9).
  offerings.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.mealId - b.mealId ||
      a.foodId - b.foodId ||
      a.selfId - b.selfId,
  );

  const foodTypeMenu = (Array.isArray(meal.FoodTypeMenu) ? meal.FoodTypeMenu : [])
    .map((t) => ({ id: t.ID ?? 0, name: t.Name ?? "", total: t._Total ?? 0 }))
    .sort((a, b) => a.id - b.id);

  const foodCountLimits = (Array.isArray(meal.FoodCountLimit) ? meal.FoodCountLimit : [])
    .map((c) => ({
      foodType: c.FoodType ?? 0,
      priceType: c.PriceType ?? 0,
      maxCount: c.MaxCount ?? 0,
      totalCount: c.TotalCount ?? 0,
    }))
    .sort((a, b) => a.foodType - b.foodType || a.priceType - b.priceType);

  const { internalState, hasPublishedMenu } = classifyMeal(meal);

  return {
    date: meal.Date,
    mealId: meal.MealId,
    mealName: meal.MealName ?? "",
    dayName: meal.DayName ?? "",
    mealState: meal.MealState,
    mealStateTitle: meal.MealStateTitle ?? "",
    hasPublishedMenu,
    internalState,
    canChangeSelf: Boolean(meal.CanChangeSelf),
    foodTypeMenu,
    foodCountLimits,
    offerings,
  };
}

/** Flatten a full week response into per-meal normalized meals. */
export function normalizeWeek(days: ReservationDay[]): NormalizedMeal[] {
  const meals: NormalizedMeal[] = [];
  for (const day of days) {
    for (const meal of day.Meals) {
      meals.push(normalizeMeal(meal));
    }
  }
  return meals;
}

/** Stable identity for a single food offering. */
export function offeringKey(o: NormalizedFoodOffering): string {
  return `${o.date}|${o.mealId}|${o.foodId}|${o.selfId}`;
}

/** Canonical, order-independent JSON serialization of a normalized meal. */
export function serializeNormalizedMeal(meal: NormalizedMeal): string {
  return JSON.stringify({
    date: meal.date,
    mealId: meal.mealId,
    mealName: meal.mealName,
    dayName: meal.dayName,
    mealState: meal.mealState,
    mealStateTitle: meal.mealStateTitle,
    hasPublishedMenu: meal.hasPublishedMenu,
    internalState: meal.internalState,
    canChangeSelf: meal.canChangeSelf,
    foodTypeMenu: meal.foodTypeMenu,
    foodCountLimits: meal.foodCountLimits,
    offerings: meal.offerings,
  });
}

/** Deterministic content hash for change detection. */
export function contentHashOf(meal: NormalizedMeal): string {
  return fnv1aHash(serializeNormalizedMeal(meal));
}

/** Reconstruct a NormalizedMeal from its persisted JSON form. */
export function deserializeNormalizedMeal(json: string): NormalizedMeal {
  return JSON.parse(json) as NormalizedMeal;
}

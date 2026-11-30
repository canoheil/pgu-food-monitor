import type { MealInternalState, ReservationMeal } from "./types";

/**
 * Conservative meal-state classification (spec §6, §8).
 *
 * Menu publication and reservation availability are treated as SEPARATE
 * concepts. `internalState` reflects the upstream `MealState` number only,
 * while `hasPublishedMenu` reflects whether FoodMenu actually contains items.
 */
export interface MealClassification {
  internalState: MealInternalState;
  hasPublishedMenu: boolean;
}

/** Whether the meal carries a published food menu. */
export function hasPublishedMenu(meal: ReservationMeal): boolean {
  return Array.isArray(meal.FoodMenu) && meal.FoodMenu.length > 0;
}

/**
 * Map the raw upstream `MealState` to an internal state.
 *
 * Observed mapping (spec §6, §8):
 *   5 -> UNPUBLISHED        (برنامه رزرو تعریف نشده است, empty FoodMenu)
 *   0 -> RESERVATION_OPEN   (فعال, open reservation window)
 *   4 -> OUTSIDE_SCHEDULE   (outside schedule; FoodMenu may still be valid)
 *   1 -> UNKNOWN            (رزرو شده ها, semantics unverified)
 *   * -> UNKNOWN            (any other unexpected value)
 */
export function classifyMealState(mealState: number): MealInternalState {
  switch (mealState) {
    case 5:
      return "UNPUBLISHED";
    case 0:
      return "RESERVATION_OPEN";
    case 4:
      return "OUTSIDE_SCHEDULE";
    default:
      return "UNKNOWN";
  }
}

export function classifyMeal(meal: ReservationMeal): MealClassification {
  return {
    internalState: classifyMealState(meal.MealState),
    hasPublishedMenu: hasPublishedMenu(meal),
  };
}

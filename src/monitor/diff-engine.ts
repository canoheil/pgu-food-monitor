import type {
  NormalizedFoodOffering,
  NormalizedMeal,
} from "../pgu/types";
import { contentHashOf, offeringKey } from "../pgu/normalizer";
import type { FoodOfferingChange, MealConfigChange, MealDiff } from "./types";

/**
 * Offering fields considered meaningful for change detection. Every field of
 * the normalized offering participates EXCEPT the identity fields themselves
 * (date/mealId/foodId/selfId) — numeric fields are compared opaquely and are
 * never interpreted as capacity or availability.
 */
const COMPARED_FIELDS: Array<keyof NormalizedFoodOffering> = [
  "foodName",
  "selfName",
  "foodType",
  "price",
  "showPrice",
  "yarane",
  "foodState",
  "hasDailySale",
  "compounds",
  "maxReserveCount",
];

function sameValue(
  field: keyof NormalizedFoodOffering,
  a: NormalizedFoodOffering,
  b: NormalizedFoodOffering,
): boolean {
  if (field === "pictureUrl") {
    // Sorted arrays: compare element-wise (JSON keeps ordering canonical).
    return JSON.stringify(a.pictureUrl) === JSON.stringify(b.pictureUrl);
  }
  return a[field] === b[field];
}

function sameMealConfig(prev: NormalizedMeal, curr: NormalizedMeal): boolean {
  return (
    prev.canChangeSelf === curr.canChangeSelf &&
    prev.mealStateTitle === curr.mealStateTitle &&
    JSON.stringify(prev.foodTypeMenu) === JSON.stringify(curr.foodTypeMenu) &&
    JSON.stringify(prev.foodCountLimits) === JSON.stringify(curr.foodCountLimits)
  );
}

function mealConfigDiff(prev: NormalizedMeal, curr: NormalizedMeal): MealConfigChange[] {
  const changes: MealConfigChange[] = [];
  if (prev.canChangeSelf !== curr.canChangeSelf) {
    changes.push({ field: "canChangeSelf", from: prev.canChangeSelf, to: curr.canChangeSelf });
  }
  if (prev.mealStateTitle !== curr.mealStateTitle) {
    changes.push({ field: "mealStateTitle", from: prev.mealStateTitle, to: curr.mealStateTitle });
  }
  if (JSON.stringify(prev.foodTypeMenu) !== JSON.stringify(curr.foodTypeMenu)) {
    changes.push({ field: "foodTypeMenu", from: prev.foodTypeMenu, to: curr.foodTypeMenu });
  }
  if (JSON.stringify(prev.foodCountLimits) !== JSON.stringify(curr.foodCountLimits)) {
    changes.push({ field: "foodCountLimits", from: prev.foodCountLimits, to: curr.foodCountLimits });
  }
  return changes;
}

/**
 * Pure, deterministic comparison of a meal's previous and current normalized
 * state. `prev === null` indicates a first-seen (baseline) meal.
 *
 * Menu publication and reservation availability are tracked independently:
 *   - menuPublished: previously empty FoodMenu, now non-empty.
 *   - reservationOpened: transition into RESERVATION_OPEN state.
 *   - stateChanged: any other internal-state transition (e.g. to
 *     OUTSIDE_SCHEDULE / UNKNOWN), excluding the above.
 *   - mealConfigChanged: meal-level configuration (CanChangeSelf,
 *     FoodCountLimit, FoodTypeMenu, state title) changed without a state or
 *     food-content change.
 */
export function diffMeal(prev: NormalizedMeal | null, curr: NormalizedMeal): MealDiff {
  const added: NormalizedFoodOffering[] = [];
  const changed: FoodOfferingChange[] = [];
  const removed: NormalizedFoodOffering[] = [];

  // A baseline (prev === null) is a first sighting, NOT a set of changes:
  // existing foods are reported as already-present via `current`, never as
  // "added" — this is what prevents false first-run alerts.
  if (prev) {
    const prevMap = new Map<string, NormalizedFoodOffering>();
    for (const o of prev.offerings) prevMap.set(offeringKey(o), o);

    const currMap = new Map<string, NormalizedFoodOffering>();
    for (const o of curr.offerings) currMap.set(offeringKey(o), o);

    for (const [key, o] of currMap) {
      const p = prevMap.get(key);
      if (!p) {
        added.push(o);
        continue;
      }
      const fields: Array<{ field: string; from: unknown; to: unknown }> = [];
      for (const field of COMPARED_FIELDS) {
        if (!sameValue(field, p, o)) {
          fields.push({ field, from: p[field], to: o[field] });
        }
      }
      if (!sameValue("pictureUrl", p, o)) {
        fields.push({ field: "pictureUrl", from: p.pictureUrl, to: o.pictureUrl });
      }
      if (fields.length > 0) {
        changed.push({ offering: o, previous: p, fields });
      }
    }

    for (const [key, o] of prevMap) {
      if (!currMap.has(key)) removed.push(o);
    }
  }

  const prevHash = prev ? contentHashOf(prev) : null;
  const currHash = contentHashOf(curr);

  const fromState = prev ? prev.internalState : null;
  const toState = curr.internalState;

  const menuPublished = !!prev && !prev.hasPublishedMenu && curr.hasPublishedMenu;
  const reservationOpened =
    !!prev && prev.internalState !== "RESERVATION_OPEN" && curr.internalState === "RESERVATION_OPEN";
  const stateChanged = !!prev && prev.internalState !== curr.internalState;
  const mealConfigChanged = !!prev && !sameMealConfig(prev, curr);

  return {
    date: curr.date,
    mealId: curr.mealId,
    mealName: curr.mealName,
    dayName: curr.dayName,
    isBaseline: prev === null,
    menuPublished,
    reservationOpened,
    stateChanged,
    mealConfigChanged,
    mealConfigChanges: mealConfigChanged ? mealConfigDiff(prev!, curr) : [],
    fromState,
    toState,
    addedOfferings: added,
    removedOfferings: removed,
    changedOfferings: changed,
    contentChanged: prevHash !== currHash,
    current: curr,
  };
}

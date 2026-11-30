import type { NormalizedFoodOffering, NormalizedMeal } from "../pgu/types";
import { contentHashOf, offeringKey } from "../pgu/normalizer";
import type { FoodOfferingChange, MealDiff } from "./types";

/** Fields of a food offering that are considered meaningful for change detection. */
const COMPARED_FIELDS: Array<{ field: keyof NormalizedFoodOffering }> = [
  { field: "foodName" },
  { field: "selfName" },
  { field: "foodType" },
  { field: "price" },
  { field: "showPrice" },
  { field: "yarane" },
  { field: "foodState" },
  { field: "hasDailySale" },
];

/**
 * Pure, deterministic comparison of a meal's previous and current normalized
 * state. `prev === null` indicates a first-seen (baseline) meal.
 *
 * Menu publication and reservation availability are tracked independently:
 *   - menuPublished: previously empty FoodMenu, now non-empty.
 *   - reservationOpened: transition into RESERVATION_OPEN state.
 *   - stateChanged: any other internal-state transition (e.g. to
 *     OUTSIDE_SCHEDULE / UNKNOWN), excluding the above.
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
      for (const { field } of COMPARED_FIELDS) {
        if (p[field] !== o[field]) {
          fields.push({ field, from: p[field], to: o[field] });
        }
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

  return {
    date: curr.date,
    mealId: curr.mealId,
    mealName: curr.mealName,
    dayName: curr.dayName,
    isBaseline: prev === null,
    menuPublished,
    reservationOpened,
    stateChanged,
    fromState,
    toState,
    addedOfferings: added,
    removedOfferings: removed,
    changedOfferings: changed,
    contentChanged: prevHash !== currHash,
    current: curr,
  };
}

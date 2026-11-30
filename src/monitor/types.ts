import type { MealInternalState, NormalizedFoodOffering } from "../pgu/types";

export type EventType =
  | "MENU_PUBLISHED"
  | "RESERVATION_OPENED"
  | "STATE_CHANGED"
  | "FOOD_ADDED"
  | "FOOD_REMOVED"
  | "FOOD_CHANGED"
  | "MEAL_CONFIG_CHANGED";

export interface FoodOfferingChange {
  offering: NormalizedFoodOffering;
  previous: NormalizedFoodOffering;
  fields: Array<{ field: string; from: unknown; to: unknown }>;
}

/** A meal-level (non-food) configuration field change. */
export interface MealConfigChange {
  field: string;
  from: unknown;
  to: unknown;
}

/** Result of comparing a previous (or absent) meal snapshot with the current one. */
export interface MealDiff {
  date: string;
  mealId: number;
  mealName: string;
  dayName: string;
  isBaseline: boolean;
  menuPublished: boolean;
  reservationOpened: boolean;
  stateChanged: boolean;
  /** Meal-level config (CanChangeSelf, FoodCountLimit, FoodTypeMenu, title). */
  mealConfigChanged: boolean;
  mealConfigChanges: MealConfigChange[];
  fromState: MealInternalState | null;
  toState: MealInternalState;
  addedOfferings: NormalizedFoodOffering[];
  removedOfferings: NormalizedFoodOffering[];
  changedOfferings: FoodOfferingChange[];
  contentChanged: boolean;
  current: import("../pgu/types").NormalizedMeal;
}

/** Persisted notification event (mirrors the `notification_events` table row). */
export interface NotificationEventRecord {
  event_key: string;
  event_type: EventType;
  date: string | null;
  meal_id: number | null;
  payload: string;
  created_at: string;
  delivered_at: string | null;
  delivery_status: "pending" | "delivered" | "failed";
}

/** Structured payload carried by a notification event for message formatting. */
export interface EventPayload {
  date: string;
  mealId: number;
  mealName: string;
  dayName: string;
  offerings?: NormalizedFoodOffering[];
  changes?: FoodOfferingChange[];
  configChanges?: MealConfigChange[];
  fromState?: string | null;
  toState?: string;
  mealStateTitle?: string;
}

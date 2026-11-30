import { contentHashOf } from "../pgu/normalizer";
import type { EventPayload, MealDiff, NotificationEventRecord } from "./types";

/**
 * Build the durable identity of an event.
 *
 * `revision` is the meal snapshot's persisted transition version (bumped every
 * time the stored content hash changes). Embedding it means every GENUINE
 * occurrence of a transition gets a fresh key — repeated price changes,
 * remove→re-add cycles, close→open cycles — while a retry or crash
 * regeneration of the SAME transition deterministically reproduces the same
 * key (it is derived from persisted state), so deduplication still holds.
 * The current content hash pins the key to the exact resulting state.
 */
function eventKey(
  type: NotificationEventRecord["event_type"],
  diff: MealDiff,
  revision: number,
): string {
  return `${type}|${diff.date}|${diff.mealId}|r${revision}|${contentHashOf(diff.current)}`;
}

function makeEvent(
  type: NotificationEventRecord["event_type"],
  diff: MealDiff,
  payload: EventPayload,
  nowIso: string,
  revision: number,
): NotificationEventRecord {
  return {
    event_key: eventKey(type, diff, revision),
    event_type: type,
    date: diff.date,
    meal_id: diff.mealId,
    payload: JSON.stringify(payload),
    created_at: nowIso,
    delivered_at: null,
    delivery_status: "pending",
  };
}

/**
 * Convert a meal diff into durable, deduplicable notification events.
 *
 * @param revision persisted revision of the PREVIOUS snapshot for this meal
 *                 (0 for a baseline sighting, which never produces events).
 *
 * A first-seen (baseline) meal never produces events. Food-level events
 * (added/removed/changed) are suppressed for the initial publication because
 * those foods are already carried by the MENU_PUBLISHED event.
 * MEAL_CONFIG_CHANGED is a fallback: it fires only when nothing else (state,
 * publication, or food content) already describes the change — so a
 * FoodTypeMenu count that merely follows a food addition does not double-notify.
 */
export function generateEvents(
  diff: MealDiff,
  nowIso: string,
  revision: number,
): NotificationEventRecord[] {
  if (diff.isBaseline) return [];

  const events: NotificationEventRecord[] = [];

  if (diff.menuPublished) {
    events.push(
      makeEvent(
        "MENU_PUBLISHED",
        diff,
        {
          date: diff.date,
          mealId: diff.mealId,
          mealName: diff.mealName,
          dayName: diff.dayName,
          offerings: diff.current.offerings,
          mealStateTitle: diff.current.mealStateTitle,
        },
        nowIso,
        revision,
      ),
    );
  }

  if (diff.reservationOpened && !diff.menuPublished) {
    events.push(
      makeEvent(
        "RESERVATION_OPENED",
        diff,
        {
          date: diff.date,
          mealId: diff.mealId,
          mealName: diff.mealName,
          dayName: diff.dayName,
          toState: diff.toState,
          mealStateTitle: diff.current.mealStateTitle,
        },
        nowIso,
        revision,
      ),
    );
  }

  if (diff.stateChanged && !diff.reservationOpened && !diff.menuPublished) {
    events.push(
      makeEvent(
        "STATE_CHANGED",
        diff,
        {
          date: diff.date,
          mealId: diff.mealId,
          mealName: diff.mealName,
          dayName: diff.dayName,
          fromState: diff.fromState,
          toState: diff.toState,
          mealStateTitle: diff.current.mealStateTitle,
        },
        nowIso,
        revision,
      ),
    );
  }

  const foodEvents: NotificationEventRecord[] = [];
  if (!diff.menuPublished) {
    if (diff.addedOfferings.length > 0) {
      foodEvents.push(
        makeEvent(
          "FOOD_ADDED",
          diff,
          {
            date: diff.date,
            mealId: diff.mealId,
            mealName: diff.mealName,
            dayName: diff.dayName,
            offerings: diff.addedOfferings,
          },
          nowIso,
          revision,
        ),
      );
    }
    if (diff.removedOfferings.length > 0) {
      foodEvents.push(
        makeEvent(
          "FOOD_REMOVED",
          diff,
          {
            date: diff.date,
            mealId: diff.mealId,
            mealName: diff.mealName,
            dayName: diff.dayName,
            offerings: diff.removedOfferings,
          },
          nowIso,
          revision,
        ),
      );
    }
    if (diff.changedOfferings.length > 0) {
      foodEvents.push(
        makeEvent(
          "FOOD_CHANGED",
          diff,
          {
            date: diff.date,
            mealId: diff.mealId,
            mealName: diff.mealName,
            dayName: diff.dayName,
            changes: diff.changedOfferings,
          },
          nowIso,
          revision,
        ),
      );
    }
  }
  events.push(...foodEvents);

  const coveredByOtherEvents =
    diff.menuPublished || diff.reservationOpened || diff.stateChanged || foodEvents.length > 0;
  if (diff.mealConfigChanged && !coveredByOtherEvents) {
    events.push(
      makeEvent(
        "MEAL_CONFIG_CHANGED",
        diff,
        {
          date: diff.date,
          mealId: diff.mealId,
          mealName: diff.mealName,
          dayName: diff.dayName,
          configChanges: diff.mealConfigChanges,
          mealStateTitle: diff.current.mealStateTitle,
        },
        nowIso,
        revision,
      ),
    );
  }

  return events;
}

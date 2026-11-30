import { contentHashOf, offeringKey } from "../pgu/normalizer";
import { fnv1aHash } from "../utils/hash";
import type { EventPayload, MealDiff, NotificationEventRecord } from "./types";

function signature(keys: string[]): string {
  return fnv1aHash(keys.slice().sort().join("|"));
}

function makeEvent(
  type: NotificationEventRecord["event_type"],
  diff: MealDiff,
  payload: EventPayload,
  nowIso: string,
): NotificationEventRecord {
  const base = `${type}|${diff.date}|${diff.mealId}`;
  let key: string;
  switch (type) {
    case "MENU_PUBLISHED":
      key = `${base}|${contentHashOf(diff.current)}`;
      break;
    case "RESERVATION_OPENED":
    case "STATE_CHANGED":
      key = `${base}|${diff.toState}`;
      break;
    case "FOOD_ADDED":
      key = `${base}|${signature(diff.addedOfferings.map(offeringKey))}`;
      break;
    case "FOOD_REMOVED":
      key = `${base}|${signature(diff.removedOfferings.map(offeringKey))}`;
      break;
    case "FOOD_CHANGED":
      key = `${base}|${signature(diff.changedOfferings.map((c) => offeringKey(c.offering)))}`;
      break;
    default:
      key = `${base}|${fnv1aHash(JSON.stringify(payload))}`;
  }

  return {
    event_key: key,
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
 * A first-seen (baseline) meal never produces events. Food-level events
 * (added/removed/changed) are suppressed for the initial publication because
 * those foods are already carried by the MENU_PUBLISHED event.
 */
export function generateEvents(diff: MealDiff, nowIso: string): NotificationEventRecord[] {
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
      ),
    );
  }

  if (!diff.menuPublished) {
    if (diff.addedOfferings.length > 0) {
      events.push(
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
        ),
      );
    }
    if (diff.removedOfferings.length > 0) {
      events.push(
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
        ),
      );
    }
    if (diff.changedOfferings.length > 0) {
      events.push(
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
        ),
      );
    }
  }

  return events;
}

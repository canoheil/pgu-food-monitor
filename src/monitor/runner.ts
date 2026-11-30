import type { AppConfig } from "../config";
import {
  PguAuthError,
  PguAuthMissingError,
  PguClient,
  PguClientDisabledError,
  PguEmptyResponseError,
  PguNetworkError,
  PguRateLimitError,
} from "../pgu/client";
import { ReservationParseError } from "../pgu/parser";
import {
  contentHashOf,
  deserializeNormalizedMeal,
  normalizeWeek,
  serializeNormalizedMeal,
} from "../pgu/normalizer";
import type { NormalizedMeal } from "../pgu/types";
import { Repository } from "../db/repository";
import type { NotificationEventRow } from "../db/repository";
import { diffMeal } from "./diff-engine";
import { generateEvents } from "./event-generator";
import { deduplicateEvents } from "./deduplicator";
import type { NotificationEventRecord } from "./types";
import type { TelegramNotifier } from "../telegram/notifications";

export interface MonitorResult {
  status: string;
  skipped: boolean;
  mealsChecked: number;
  changesDetected: number;
  eventsGenerated: number;
  eventsDelivered: number;
  errorCode?: string;
}

export interface RunMonitorParams {
  db: D1Database;
  client: PguClient;
  telegram: TelegramNotifier;
  config: AppConfig;
  now?: Date;
  /** Manual invocation (e.g. /check) bypasses the schedule-enabled gate. */
  force?: boolean;
}

interface WeekSummary {
  weekKey: string;
  startDate: string;
  endDate: string;
  status: string;
}

const RUN_LOCK_KEY = "active_run_started_at";
const AUTH_ALERT_THROTTLE_MS = 6 * 60 * 60 * 1000;

function iso(d: Date): string {
  return d.toISOString();
}

function toEventRecord(row: NotificationEventRow): NotificationEventRecord {
  return {
    event_key: row.event_key,
    event_type: row.event_type as NotificationEventRecord["event_type"],
    date: row.date,
    meal_id: row.meal_id,
    payload: row.payload ?? "",
    created_at: row.created_at,
    delivered_at: row.delivered_at,
    delivery_status: row.delivery_status as NotificationEventRecord["delivery_status"],
  };
}

function computeWeekSummary(meals: NormalizedMeal[]): WeekSummary {
  const sorted = [...meals].sort((a, b) => a.date.localeCompare(b.date));
  const startDate = sorted[0]?.date ?? "";
  const endDate = sorted[sorted.length - 1]?.date ?? "";
  const weekKey = `week:${startDate}`;
  const published = meals.filter((m) => m.hasPublishedMenu).length;
  let status = "UNPUBLISHED";
  if (meals.length > 0 && published === meals.length) status = "PUBLISHED";
  else if (published > 0) status = "PARTIALLY_PUBLISHED";
  return { weekKey, startDate, endDate, status };
}

async function storeSnapshot(
  repo: Repository,
  weekKey: string,
  meal: NormalizedMeal,
  nowIso: string,
): Promise<void> {
  await repo.upsertMealSnapshot({
    weekKey,
    date: meal.date,
    mealId: meal.mealId,
    mealState: meal.mealState,
    mealStateTitle: meal.mealStateTitle,
    hasPublishedMenu: meal.hasPublishedMenu,
    normalizedSnapshot: serializeNormalizedMeal(meal),
    contentHash: contentHashOf(meal),
    lastUpdatedAt: nowIso,
  });
  await repo.replaceFoodOfferingsForMeal(meal.date, meal.mealId, meal.offerings, nowIso);
}

async function notifyAuthIssue(
  repo: Repository,
  telegram: TelegramNotifier,
  nowIso: string,
  code: string,
  message: string,
): Promise<void> {
  const last = await repo.getFlag("last_auth_alert_at");
  const now = new Date(nowIso).getTime();
  if (last) {
    const t = new Date(last).getTime();
    if (!Number.isNaN(t) && now - t < AUTH_ALERT_THROTTLE_MS) return;
  }
  await repo.setFlag("last_auth_alert_at", nowIso, nowIso);
  try {
    await telegram.sendAdminAlert(`🔐 ${message}\n\nکد: ${code}\nزمان: ${nowIso}`);
  } catch {
    // Notification failures here must not mask the underlying auth problem.
  }
}

async function handleClientError(
  err: unknown,
  repo: Repository,
  telegram: TelegramNotifier,
  nowIso: string,
): Promise<{ status: string; errorCode: string }> {
  if (err instanceof PguClientDisabledError) {
    return { status: "disabled", errorCode: "CLIENT_DISABLED" };
  }
  if (err instanceof PguAuthMissingError) {
    await notifyAuthIssue(
      repo,
      telegram,
      nowIso,
      "PGU_AUTH_MISSING",
      "احراز هویت سامانه پگو تنظیم نشده است (PGU_COOKIE / PGU_X_XSRF_TOKEN).",
    );
    return { status: "auth_missing", errorCode: "AUTH_MISSING" };
  }
  if (err instanceof PguAuthError) {
    await notifyAuthIssue(
      repo,
      telegram,
      nowIso,
      `PGU_AUTH_${err.status}`,
      `احراز هویت سامانه پگو ناموفق بود (کد ${err.status}). نشست ممکن است منقضی شده باشد.`,
    );
    return { status: "auth_error", errorCode: `AUTH_${err.status}` };
  }
  if (err instanceof PguRateLimitError) {
    return { status: "rate_limited", errorCode: "RATE_LIMITED" };
  }
  if (err instanceof PguEmptyResponseError) {
    return { status: "data_error", errorCode: "EMPTY_RESPONSE" };
  }
  if (err instanceof ReservationParseError) {
    return { status: "data_error", errorCode: "PARSE_ERROR" };
  }
  if (err instanceof PguNetworkError) {
    return { status: "data_error", errorCode: "NETWORK" };
  }
  return { status: "error", errorCode: "UNKNOWN" };
}

/**
 * Execute one monitoring cycle.
 *
 * Guarantees (spec §8, §11, §18):
 *  - Authentication failure is NEVER treated as an empty menu and NEVER
 *    overwrites the last valid snapshot.
 *  - The first successful poll establishes a baseline without notifications.
 *  - Overlapping runs are prevented via a persisted lock.
 *  - Duplicate Telegram messages are prevented via deterministic event keys.
 */
export async function runMonitor(params: RunMonitorParams): Promise<MonitorResult> {
  const now = params.now ?? new Date();
  const nowIso = iso(now);
  const config = params.config;
  const repo = new Repository(params.db);

  const skipped = (status: string, errorCode?: string): MonitorResult => ({
    status,
    skipped: true,
    mealsChecked: 0,
    changesDetected: 0,
    eventsGenerated: 0,
    eventsDelivered: 0,
    errorCode,
  });

  // 1. Prevent overlapping runs (persisted lock, valid across instances).
  const lockHolder = await repo.getFlag(RUN_LOCK_KEY);
  if (lockHolder && !params.force) {
    const t = new Date(lockHolder).getTime();
    if (!Number.isNaN(t) && now.getTime() - t < config.lockMinutes * 60_000) {
      return skipped("overlapping", "OVERLAP");
    }
  }
  await repo.setFlag(RUN_LOCK_KEY, nowIso, nowIso);

  // 2. Schedule-enabled gate (manual checks bypass via force).
  if (!config.monitorEnabled && !params.force) {
    await repo.setFlag(RUN_LOCK_KEY, "", nowIso);
    return skipped("disabled");
  }

  // 3. Pause/resume flag.
  const pauseFlag = await repo.getFlag("monitor_enabled");
  if (pauseFlag === "false" && !params.force) {
    await repo.setFlag(RUN_LOCK_KEY, "", nowIso);
    return skipped("paused");
  }

  const runId = await repo.insertMonitorRun({ startedAt: nowIso, status: "running" });

  let status = "success";
  let errorCode: string | undefined;
  let mealsChecked = 0;
  let changesDetected = 0;
  let eventsGenerated = 0;
  let eventsDelivered = 0;

  try {
    // Retry deliveries that previously FAILED, plus PENDING events left behind
    // by a run that crashed mid-delivery (older than the lock window). This
    // runs before the upstream fetch because delivery is independent of PGU —
    // it must never block or mask an authentication problem, and any error
    // here must never abort the monitoring cycle itself.
    try {
      const retryable = await repo.getRetryableNotificationEvents(nowIso, config.lockMinutes);
      if (retryable.length > 0) {
        const records = retryable.map(toEventRecord);
        try {
          const ids = await params.telegram.sendEvents(records);
          const delivered = ids.length > 0;
          for (const ev of records) {
            await repo.markNotificationDelivered(ev.event_key, nowIso, delivered ? "delivered" : "failed");
          }
          if (delivered) eventsDelivered += records.length;
        } catch {
          for (const ev of records) {
            await repo.markNotificationDelivered(ev.event_key, nowIso, "failed");
          }
        }
      }
    } catch {
      // Retry bookkeeping must never abort a monitoring cycle.
    }

    let days: Awaited<ReturnType<PguClient["fetchReservation"]>>;
    try {
      days = await params.client.fetchReservation();
    } catch (err) {
      const handled = await handleClientError(err, repo, params.telegram, nowIso);
      status = handled.status;
      errorCode = handled.errorCode;
      return { ...skipped(status, errorCode), skipped: false };
    }

    const meals = normalizeWeek(days);
    mealsChecked = meals.length;
    const week = computeWeekSummary(meals);

    await repo.upsertWeek({
      weekKey: week.weekKey,
      startDate: week.startDate,
      endDate: week.endDate,
      firstSeenAt: nowIso,
      lastCheckedAt: nowIso,
      publicationStatus: week.status,
    });

    const allEvents: NotificationEventRecord[] = [];

    for (const curr of meals) {
      const prevRow = await repo.getMealSnapshot(week.weekKey, curr.date, curr.mealId);
      const prev: NormalizedMeal | null = prevRow
        ? deserializeNormalizedMeal(prevRow.normalized_snapshot)
        : null;

      const diff = diffMeal(prev, curr);

      // Always persist the latest VALID snapshot (never on the error path).
      await storeSnapshot(repo, week.weekKey, curr, nowIso);

      if (diff.isBaseline) {
        // First sighting of this meal: establish baseline, no notifications.
        continue;
      }

      const hasChange =
        diff.menuPublished ||
        diff.reservationOpened ||
        diff.stateChanged ||
        diff.addedOfferings.length > 0 ||
        diff.removedOfferings.length > 0 ||
        diff.changedOfferings.length > 0;

      if (hasChange) {
        allEvents.push(...generateEvents(diff, nowIso));
      }
    }

    // Deduplicate, persist, and deliver.
    const newEvents = await deduplicateEvents(repo, allEvents);
    eventsGenerated = newEvents.length;

    if (newEvents.length > 0) {
      for (const ev of newEvents) {
        await repo.insertNotificationEvent({
          eventKey: ev.event_key,
          eventType: ev.event_type,
          date: ev.date,
          mealId: ev.meal_id,
          payload: ev.payload,
          createdAt: ev.created_at,
          deliveryStatus: "pending",
        });
      }

      try {
        const deliveredIds = await params.telegram.sendEvents(newEvents);
        const delivered = deliveredIds.length > 0;
        for (const ev of newEvents) {
          await repo.markNotificationDelivered(ev.event_key, nowIso, delivered ? "delivered" : "failed");
        }
        eventsDelivered = delivered ? newEvents.length : 0;
        changesDetected = newEvents.length;
      } catch {
        for (const ev of newEvents) {
          await repo.markNotificationDelivered(ev.event_key, nowIso, "failed");
        }
      }
    }
  } finally {
    await repo.completeMonitorRun(runId, {
      completedAt: nowIso,
      status,
      errorCode: errorCode ?? null,
      mealsChecked,
      changesDetected,
    });
    await repo.setFlag(RUN_LOCK_KEY, "", nowIso);
  }

  return {
    status,
    skipped: false,
    mealsChecked,
    changesDetected,
    eventsGenerated,
    eventsDelivered,
    errorCode,
  };
}

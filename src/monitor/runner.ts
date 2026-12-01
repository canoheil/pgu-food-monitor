import type { AppConfig } from "../config";
import {
  PguAuthError,
  PguAuthMissingError,
  PguClient,
  PguClientDisabledError,
  PguEmptyResponseError,
  PguLoginFailedError,
  PguNetworkError,
  PguRateLimitError,
} from "../pgu/client";
import { ReservationParseError } from "../pgu/parser";
import { WeekValidationError } from "../pgu/week-validator";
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
import type { MealDiff, NotificationEventRecord } from "./types";
import type { ChatDeliveryOutcome, TelegramNotifier } from "../telegram/notifications";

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
  /**
   * Manual invocation (e.g. /check) bypasses the schedule-enabled and pause
   * gates — but NEVER the run lock: concurrency protection applies to every
   * caller.
   */
  force?: boolean;
}

interface WeekSummary {
  weekKey: string;
  startDate: string;
  endDate: string;
  status: string;
}

interface PlannedMeal {
  curr: NormalizedMeal;
  prev: NormalizedMeal | null;
  /** Persisted revision of the previous snapshot (0 at baseline). */
  prevRevision: number;
  diff: MealDiff;
}

interface DeliveryTarget {
  event: NotificationEventRecord;
  chatId: string;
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

/**
 * Attempt delivery of specific (event, recipient) pairs and persist the
 * per-recipient outcomes. Never throws: a failing recipient yields failed rows
 * for THAT recipient only; other recipients' delivered rows are untouched.
 *
 * Returns how many events reached "delivered to every configured recipient"
 * as a result of this call.
 */
async function attemptDeliveries(
  repo: Repository,
  telegram: TelegramNotifier,
  targets: DeliveryTarget[],
  nowIso: string,
  adminChatIds: string[],
): Promise<number> {
  if (targets.length === 0) return 0;

  const byChat = new Map<string, NotificationEventRecord[]>();
  for (const t of targets) {
    const list = byChat.get(t.chatId) ?? [];
    list.push(t.event);
    byChat.set(t.chatId, list);
  }

  for (const [chatId, events] of byChat) {
    let outcomes: ChatDeliveryOutcome[];
    try {
      outcomes = await telegram.sendEvents(events, [chatId]);
    } catch {
      outcomes = [];
    }
    const outcome = outcomes.find((o) => o.chatId === chatId);
    const resultByKey = new Map(outcome?.results.map((r) => [r.eventKey, r]) ?? []);
    for (const ev of events) {
      const r = resultByKey.get(ev.event_key);
      await repo.markDeliveryRow(
        ev.event_key,
        chatId,
        r?.ok ? "delivered" : "failed",
        nowIso,
        r?.messageId ?? null,
      );
    }
  }

  // Recompute the event-level aggregate over the CURRENT admin set so that
  // deduplication and reporting stay consistent with per-recipient rows.
  const touchedKeys = [...new Set(targets.map((t) => t.event.event_key))];
  const rows = await repo.getDeliveryRows(touchedKeys);
  const rowsByKey = new Map<string, typeof rows>();
  for (const row of rows) {
    const list = rowsByKey.get(row.event_key) ?? [];
    list.push(row);
    rowsByKey.set(row.event_key, list);
  }

  let newlyDelivered = 0;
  for (const key of touchedKeys) {
    const relevant = (rowsByKey.get(key) ?? []).filter((r) => adminChatIds.includes(r.chat_id));
    if (relevant.length === 0) continue;
    const allDelivered = relevant.every((r) => r.status === "delivered");
    const anyFailed = relevant.some((r) => r.status === "failed");
    const nextStatus: "delivered" | "failed" | "pending" = allDelivered
      ? "delivered"
      : anyFailed
        ? "failed"
        : "pending";
    if (nextStatus === "pending") continue; // nothing conclusive yet
    const eventRow = await repo.getNotificationEvent(key);
    if (eventRow && eventRow.delivery_status !== nextStatus) {
      await repo.markNotificationDelivered(key, nowIso, nextStatus);
      if (nextStatus === "delivered") newlyDelivered += 1;
    }
  }
  return newlyDelivered;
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
  if (err instanceof PguLoginFailedError) {
    // Automated login failed — sanitized reason code only.
    await notifyAuthIssue(
      repo,
      telegram,
      nowIso,
      `PGU_${err.code}`,
      "ورود خودکار به سامانه پگو ناموفق بود. اعتبار حساب یا جریان لاگین را بررسی کنید.",
    );
    return { status: "auth_error", errorCode: err.code };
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
  if (err instanceof WeekValidationError) {
    // Sanitized reason code only — the snapshot stays untouched and no
    // publication events are generated for an invalid window.
    return { status: "data_error", errorCode: "WEEK_VALIDATION" };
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
 *  - Overlapping runs are prevented by an ATOMIC lock acquisition; manual
 *    /check respects it too (force only bypasses schedule/pause gates).
 *  - Duplicate Telegram messages are prevented per RECIPIENT: delivery rows
 *    track (event, chat) state, and retries target only recipients whose
 *    delivery failed (or was interrupted).
 *  - Event keys embed the persisted snapshot revision, so repeated genuine
 *    transitions each notify once while retries of the same transition stay
 *    idempotent.
 *  - Events are persisted BEFORE snapshots advance, so a crash between the
 *    two never loses a notification (the next run regenerates identical keys
 *    and deduplication drops them).
 */
export async function runMonitor(params: RunMonitorParams): Promise<MonitorResult> {
  const now = params.now ?? new Date();
  const nowIso = iso(now);
  const config = params.config;
  const repo = new Repository(params.db);
  const adminChatIds = config.telegram.adminChatIds;
  const staleBeforeIso = iso(new Date(now.getTime() - config.lockMinutes * 60_000));

  const skipped = (status: string, errorCode?: string): MonitorResult => ({
    status,
    skipped: true,
    mealsChecked: 0,
    changesDetected: 0,
    eventsGenerated: 0,
    eventsDelivered: 0,
    errorCode,
  });

  // 1. Atomic lock acquisition — exactly one run can win, force included.
  const acquired = await repo.tryAcquireRunLock(nowIso, staleBeforeIso);
  if (!acquired) {
    return skipped("overlapping", "OVERLAP");
  }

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
    // 4. Per-recipient retry pass: rows that FAILED for some recipient, plus
    // PENDING rows left by a run that crashed mid-delivery (older than the
    // lock window). Runs before the upstream fetch because delivery is
    // independent of PGU; any error here never aborts the cycle.
    try {
      const retryRows = await repo.getRetryableDeliveryRows(staleBeforeIso, adminChatIds);
      if (retryRows.length > 0) {
        const targets: DeliveryTarget[] = retryRows.map((row) => ({
          event: toEventRecord(row),
          chatId: row.chat_id,
        }));
        eventsDelivered += await attemptDeliveries(
          repo,
          params.telegram,
          targets,
          nowIso,
          adminChatIds,
        );
      }
    } catch {
      // Retry bookkeeping must never abort a monitoring cycle.
    }

    // 5. Fetch upstream.
    let days: Awaited<ReturnType<PguClient["fetchReservation"]>>;
    try {
      // The client computes the upcoming-week window from `now` (Asia/Tehran)
      // and validates that the response matches it.
      days = await params.client.fetchReservation(fetch, now);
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

    // 6. Read-only diff phase: compute every diff BEFORE any write so a crash
    //    can never advance a snapshot without its events being persisted first.
    const planned: PlannedMeal[] = [];
    for (const curr of meals) {
      const prevRow = await repo.getMealSnapshot(week.weekKey, curr.date, curr.mealId);
      const prev: NormalizedMeal | null = prevRow
        ? deserializeNormalizedMeal(prevRow.normalized_snapshot)
        : null;
      planned.push({
        curr,
        prev,
        prevRevision: prevRow?.revision ?? 0,
        diff: diffMeal(prev, curr),
      });
    }

    const allEvents: NotificationEventRecord[] = [];
    for (const p of planned) {
      if (p.diff.isBaseline) continue; // first sighting: baseline, no events
      const hasChange =
        p.diff.menuPublished ||
        p.diff.reservationOpened ||
        p.diff.stateChanged ||
        p.diff.mealConfigChanged ||
        p.diff.addedOfferings.length > 0 ||
        p.diff.removedOfferings.length > 0 ||
        p.diff.changedOfferings.length > 0;
      if (hasChange) {
        allEvents.push(...generateEvents(p.diff, nowIso, p.prevRevision));
      }
    }

    // 7. Deduplicate and persist events + per-recipient delivery rows BEFORE
    //    snapshots advance (crash between 7 and 8 => next run regenerates the
    //    same keys and dedup drops them — no loss, no duplicates).
    const newEvents = await deduplicateEvents(repo, allEvents);
    eventsGenerated = newEvents.length;
    changesDetected = newEvents.length;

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
      await repo.insertDeliveryRows(ev.event_key, adminChatIds, nowIso);
    }

    // 8. Advance snapshots (revision bumps here, after events are durable).
    for (const p of planned) {
      await storeSnapshot(repo, week.weekKey, p.curr, nowIso);
    }

    // 9. Deliver new events to every configured recipient.
    if (newEvents.length > 0) {
      const targets: DeliveryTarget[] = newEvents.flatMap((event) =>
        adminChatIds.map((chatId) => ({ event, chatId })),
      );
      eventsDelivered += await attemptDeliveries(
        repo,
        params.telegram,
        targets,
        nowIso,
        adminChatIds,
      );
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

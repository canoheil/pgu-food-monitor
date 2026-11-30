import type { NormalizedFoodOffering } from "../pgu/types";

interface FoodOfferingRow {
  date: string;
  mealId: number;
  foodId: number;
  selfId: number;
  foodName: string;
  selfName: string;
  foodType: number;
  price: number;
  showPrice: number;
  yarane: number;
  foodState: number;
  hasDailySale: number;
  compounds: string | null;
  picture_url: string | null;
  max_reserve_count: number | null;
  last_updated_at: string;
}

function safeParsePictureUrl(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export interface WeekRecord {
  id: number;
  week_key: string;
  start_date: string;
  end_date: string;
  first_seen_at: string;
  last_checked_at: string;
  publication_status: string;
}

export interface MealSnapshotRow {
  id: number;
  week_key: string;
  date: string;
  meal_id: number;
  meal_state: number | null;
  meal_state_title: string | null;
  has_published_menu: number;
  normalized_snapshot: string;
  content_hash: string;
  last_updated_at: string;
  /** Monotonic transition version; bumped whenever content_hash changes. */
  revision: number;
}

/** Per-(event, admin chat) delivery state. */
export interface NotificationDeliveryRow {
  id: number;
  event_key: string;
  chat_id: string;
  status: "pending" | "delivered" | "failed";
  message_id: number | null;
  attempts: number;
  updated_at: string;
}

/** A retryable delivery joined with its parent event row. */
export interface RetryableDeliveryRow extends NotificationEventRow {
  chat_id: string;
}

export interface NotificationEventRow {
  id: number;
  event_key: string;
  event_type: string;
  date: string | null;
  meal_id: number | null;
  payload: string | null;
  created_at: string;
  delivered_at: string | null;
  delivery_status: string;
}

export interface MonitorRunRow {
  id: number;
  started_at: string;
  completed_at: string | null;
  status: string;
  error_code: string | null;
  meals_checked: number | null;
  changes_detected: number | null;
}

/**
 * Data-access layer for the PGU Food Monitor. All writes use prepared
 * statements with bound parameters. No personal data (LastReserved, cookies,
 * tokens) is ever stored.
 */
export class Repository {
  constructor(private readonly db: D1Database) {}

  // ---- Weeks ---------------------------------------------------------------

  async upsertWeek(week: {
    weekKey: string;
    startDate: string;
    endDate: string;
    firstSeenAt: string;
    lastCheckedAt: string;
    publicationStatus: string;
  }): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO monitor_weeks (week_key, start_date, end_date, first_seen_at, last_checked_at, publication_status)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(week_key) DO UPDATE SET
           last_checked_at = excluded.last_checked_at,
           publication_status = excluded.publication_status`,
      )
      .bind(week.weekKey, week.startDate, week.endDate, week.firstSeenAt, week.lastCheckedAt, week.publicationStatus)
      .run();
  }

  async getWeek(weekKey: string): Promise<WeekRecord | null> {
    const row = await this.db
      .prepare(`SELECT * FROM monitor_weeks WHERE week_key = ?`)
      .bind(weekKey)
      .first<WeekRecord>();
    return row ?? null;
  }

  async getLatestWeek(): Promise<WeekRecord | null> {
    const row = await this.db
      .prepare(`SELECT * FROM monitor_weeks ORDER BY first_seen_at DESC LIMIT 1`)
      .first<WeekRecord>();
    return row ?? null;
  }

  // ---- Meal snapshots ------------------------------------------------------

  async upsertMealSnapshot(snap: {
    weekKey: string;
    date: string;
    mealId: number;
    mealState: number | null;
    mealStateTitle: string | null;
    hasPublishedMenu: boolean;
    normalizedSnapshot: string;
    contentHash: string;
    lastUpdatedAt: string;
  }): Promise<void> {
    // `revision` bumps ONLY when the stored content actually changes, so it is
    // a durable per-meal transition version: event keys generated against the
    // previous revision stay unique across repeated legitimate changes, and a
    // crash-regenerated event deterministically reproduces the same key.
    await this.db
      .prepare(
        `INSERT INTO meal_snapshots
           (week_key, date, meal_id, meal_state, meal_state_title, has_published_menu, normalized_snapshot, content_hash, last_updated_at, revision)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
         ON CONFLICT(week_key, date, meal_id) DO UPDATE SET
           meal_state = excluded.meal_state,
           meal_state_title = excluded.meal_state_title,
           has_published_menu = excluded.has_published_menu,
           normalized_snapshot = excluded.normalized_snapshot,
           content_hash = excluded.content_hash,
           last_updated_at = excluded.last_updated_at,
           revision = CASE
             WHEN meal_snapshots.content_hash != excluded.content_hash
             THEN meal_snapshots.revision + 1
             ELSE meal_snapshots.revision
           END`,
      )
      .bind(
        snap.weekKey,
        snap.date,
        snap.mealId,
        snap.mealState,
        snap.mealStateTitle,
        snap.hasPublishedMenu ? 1 : 0,
        snap.normalizedSnapshot,
        snap.contentHash,
        snap.lastUpdatedAt,
      )
      .run();
  }

  async getMealSnapshot(weekKey: string, date: string, mealId: number): Promise<MealSnapshotRow | null> {
    const row = await this.db
      .prepare(`SELECT * FROM meal_snapshots WHERE week_key = ? AND date = ? AND meal_id = ?`)
      .bind(weekKey, date, mealId)
      .first<MealSnapshotRow>();
    return row ?? null;
  }

  async getMealSnapshots(weekKey: string): Promise<MealSnapshotRow[]> {
    const res = await this.db
      .prepare(`SELECT * FROM meal_snapshots WHERE week_key = ? ORDER BY date, meal_id`)
      .bind(weekKey)
      .all<MealSnapshotRow>();
    return res.results;
  }

  // ---- Food offerings ------------------------------------------------------

  async replaceFoodOfferingsForMeal(
    date: string,
    mealId: number,
    offerings: NormalizedFoodOffering[],
    lastUpdatedAt: string,
  ): Promise<void> {
    const statements = [
      this.db.prepare(`DELETE FROM food_offerings WHERE date = ? AND meal_id = ?`).bind(date, mealId),
    ];
    for (const o of offerings) {
      statements.push(
        this.db
          .prepare(
            `INSERT OR REPLACE INTO food_offerings
              (date, meal_id, food_id, self_id, food_name, self_name, food_type, price, show_price, yarane, food_state, has_daily_sale, compounds, picture_url, max_reserve_count, last_updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            o.date,
            o.mealId,
            o.foodId,
            o.selfId,
            o.foodName,
            o.selfName,
            o.foodType,
            o.price,
            o.showPrice,
            o.yarane,
            o.foodState,
            o.hasDailySale ? 1 : 0,
            o.compounds ?? "",
            JSON.stringify(o.pictureUrl ?? []),
            o.maxReserveCount ?? 0,
            lastUpdatedAt,
          ),
      );
    }
    await this.db.batch(statements);
  }

  async getFoodOfferings(date: string, mealId: number): Promise<NormalizedFoodOffering[]> {
    const res = await this.db
      .prepare(
        `SELECT date, meal_id AS mealId, food_id AS foodId, self_id AS selfId,
                food_name AS foodName, self_name AS selfName, food_type AS foodType,
                price, show_price AS showPrice, yarane, food_state AS foodState,
                has_daily_sale AS hasDailySale, compounds, picture_url, max_reserve_count
           FROM food_offerings WHERE date = ? AND meal_id = ? ORDER BY food_id, self_id`,
      )
      .bind(date, mealId)
      .all<FoodOfferingRow>();
    return res.results.map((r) => ({
      date: r.date,
      mealId: r.mealId,
      foodId: r.foodId,
      selfId: r.selfId,
      foodName: r.foodName,
      selfName: r.selfName,
      foodType: r.foodType,
      price: r.price,
      showPrice: r.showPrice,
      yarane: r.yarane,
      foodState: r.foodState,
      hasDailySale: Boolean(r.hasDailySale),
      compounds: r.compounds ?? "",
      pictureUrl: safeParsePictureUrl(r.picture_url),
      maxReserveCount: r.max_reserve_count ?? 0,
    }));
  }

  // ---- Notification events -------------------------------------------------

  async getNotificationEvent(eventKey: string): Promise<NotificationEventRow | null> {
    const row = await this.db
      .prepare(`SELECT * FROM notification_events WHERE event_key = ?`)
      .bind(eventKey)
      .first<NotificationEventRow>();
    return row ?? null;
  }

  async insertNotificationEvent(ev: {
    eventKey: string;
    eventType: string;
    date: string | null;
    mealId: number | null;
    payload: string;
    createdAt: string;
    deliveryStatus: string;
  }): Promise<boolean> {
    const res = await this.db
      .prepare(
        `INSERT INTO notification_events (event_key, event_type, date, meal_id, payload, created_at, delivery_status)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(event_key) DO NOTHING`,
      )
      .bind(ev.eventKey, ev.eventType, ev.date, ev.mealId, ev.payload, ev.createdAt, ev.deliveryStatus)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async markNotificationDelivered(
    eventKey: string,
    deliveredAt: string,
    status: "delivered" | "failed",
  ): Promise<void> {
    await this.db
      .prepare(
        `UPDATE notification_events
            SET delivery_status = ?,
                delivered_at = CASE WHEN ? = 'delivered' THEN ? ELSE delivered_at END
          WHERE event_key = ?`,
      )
      .bind(status, status, deliveredAt, eventKey)
      .run();
  }

  // ---- Per-recipient delivery tracking -------------------------------------

  /** Create pending delivery rows for an event, one per admin chat. */
  async insertDeliveryRows(eventKey: string, chatIds: string[], nowIso: string): Promise<void> {
    if (chatIds.length === 0) return;
    const statements = chatIds.map((chatId) =>
      this.db
        .prepare(
          `INSERT INTO notification_deliveries (event_key, chat_id, status, updated_at)
           VALUES (?, ?, 'pending', ?)
           ON CONFLICT(event_key, chat_id) DO NOTHING`,
        )
        .bind(eventKey, chatId, nowIso),
    );
    await this.db.batch(statements);
  }

  /** Record the outcome of one send attempt for one (event, chat) pair. */
  async markDeliveryRow(
    eventKey: string,
    chatId: string,
    status: "delivered" | "failed",
    nowIso: string,
    messageId: number | null,
  ): Promise<void> {
    // Delivered rows are immutable: a later marking never downgrades them
    // (attempts/updated_at/message_id stay untouched in that case too).
    await this.db
      .prepare(
        `INSERT INTO notification_deliveries (event_key, chat_id, status, message_id, attempts, updated_at)
         VALUES (?, ?, ?, ?, 1, ?)
         ON CONFLICT(event_key, chat_id) DO UPDATE SET
           status = CASE
             WHEN notification_deliveries.status = 'delivered' THEN 'delivered'
             ELSE excluded.status
           END,
           message_id = CASE
             WHEN notification_deliveries.status = 'delivered' THEN notification_deliveries.message_id
             ELSE excluded.message_id
           END,
           attempts = CASE
             WHEN notification_deliveries.status = 'delivered' THEN notification_deliveries.attempts
             ELSE notification_deliveries.attempts + 1
           END,
           updated_at = CASE
             WHEN notification_deliveries.status = 'delivered' THEN notification_deliveries.updated_at
             ELSE excluded.updated_at
           END`,
      )
      .bind(eventKey, chatId, status, messageId, nowIso)
      .run();
  }

  async getDeliveryRows(eventKeys: string[]): Promise<NotificationDeliveryRow[]> {
    if (eventKeys.length === 0) return [];
    const placeholders = eventKeys.map(() => "?").join(", ");
    const res = await this.db
      .prepare(`SELECT * FROM notification_deliveries WHERE event_key IN (${placeholders}) ORDER BY id`)
      .bind(...eventKeys)
      .all<NotificationDeliveryRow>();
    return res.results;
  }

  /**
   * Delivery rows that still need an attempt: previously FAILED rows always,
   * plus PENDING rows older than `staleBeforeIso` (a run that crashed between
   * row creation and send). Fresh pending rows belong to an in-flight run and
   * are never double-sent. Rows for chats no longer configured as admins are
   * excluded.
   */
  async getRetryableDeliveryRows(
    staleBeforeIso: string,
    adminChatIds: string[],
  ): Promise<RetryableDeliveryRow[]> {
    if (adminChatIds.length === 0) return [];
    const placeholders = adminChatIds.map(() => "?").join(", ");
    const res = await this.db
      .prepare(
        `SELECT e.*, d.chat_id, d.status, d.attempts
           FROM notification_deliveries d
           JOIN notification_events e ON e.event_key = d.event_key
          WHERE (d.status = 'failed' OR (d.status = 'pending' AND d.updated_at <= ?))
            AND d.chat_id IN (${placeholders})
          ORDER BY d.id`,
      )
      .bind(staleBeforeIso, ...adminChatIds)
      .all<RetryableDeliveryRow>();
    return res.results;
  }

  // ---- Run lock ------------------------------------------------------------

  /**
   * Atomically acquire the persisted run lock with a single UPSERT.
   *
   * Exactly one caller can win: the statement only updates the row when the
   * existing value is empty (released) or older than `staleBeforeIso`
   * (expired), and `meta.changes` reports whether this caller won. ISO-8601
   * UTC strings compare correctly lexicographically.
   */
  async tryAcquireRunLock(nowIso: string, staleBeforeIso: string): Promise<boolean> {
    const res = await this.db
      .prepare(
        `INSERT INTO monitor_flags (key, value, updated_at)
         VALUES ('active_run_started_at', ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_at = excluded.updated_at
         WHERE monitor_flags.value = ''
            OR monitor_flags.value < ?`,
      )
      .bind(nowIso, nowIso, staleBeforeIso)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // ---- Monitor runs --------------------------------------------------------

  async insertMonitorRun(run: { startedAt: string; status: string }): Promise<number> {
    const res = await this.db
      .prepare(`INSERT INTO monitor_runs (started_at, status) VALUES (?, ?)`)
      .bind(run.startedAt, run.status)
      .run();
    return Number(res.meta?.last_row_id ?? 0);
  }

  async completeMonitorRun(
    id: number,
    fields: {
      completedAt: string;
      status: string;
      errorCode: string | null;
      mealsChecked: number | null;
      changesDetected: number | null;
    },
  ): Promise<void> {
    await this.db
      .prepare(
        `UPDATE monitor_runs
            SET completed_at = ?, status = ?, error_code = ?, meals_checked = ?, changes_detected = ?
          WHERE id = ?`,
      )
      .bind(fields.completedAt, fields.status, fields.errorCode, fields.mealsChecked, fields.changesDetected, id)
      .run();
  }

  async getLastMonitorRun(): Promise<MonitorRunRow | null> {
    const row = await this.db
      .prepare(`SELECT * FROM monitor_runs ORDER BY id DESC LIMIT 1`)
      .first<MonitorRunRow>();
    return row ?? null;
  }

  async getRunningRunWithinWindow(lockMinutes: number, nowIso: string): Promise<MonitorRunRow | null> {
    const cutoff = new Date(new Date(nowIso).getTime() - lockMinutes * 60_000).toISOString();
    const row = await this.db
      .prepare(`SELECT * FROM monitor_runs WHERE status = 'running' AND started_at >= ? ORDER BY id DESC LIMIT 1`)
      .bind(cutoff)
      .first<MonitorRunRow>();
    return row ?? null;
  }

  // ---- Flags ---------------------------------------------------------------

  async getFlag(key: string): Promise<string | null> {
    const row = await this.db
      .prepare(`SELECT value FROM monitor_flags WHERE key = ?`)
      .bind(key)
      .first<{ value: string }>();
    return row ? row.value : null;
  }

  async setFlag(key: string, value: string, updatedAt: string): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO monitor_flags (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(key, value, updatedAt)
      .run();
  }
}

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
  last_updated_at: string;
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
    await this.db
      .prepare(
        `INSERT INTO meal_snapshots
           (week_key, date, meal_id, meal_state, meal_state_title, has_published_menu, normalized_snapshot, content_hash, last_updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(week_key, date, meal_id) DO UPDATE SET
           meal_state = excluded.meal_state,
           meal_state_title = excluded.meal_state_title,
           has_published_menu = excluded.has_published_menu,
           normalized_snapshot = excluded.normalized_snapshot,
           content_hash = excluded.content_hash,
           last_updated_at = excluded.last_updated_at`,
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
              (date, meal_id, food_id, self_id, food_name, self_name, food_type, price, show_price, yarane, food_state, has_daily_sale, last_updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
                has_daily_sale AS hasDailySale, last_updated_at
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
      .prepare(`UPDATE notification_events SET delivery_status = ?, delivered_at = ? WHERE event_key = ?`)
      .bind(status, deliveredAt, eventKey)
      .run();
  }

  /**
   * Events eligible for a delivery retry: previously FAILED events (always),
   * plus PENDING events older than `minAgeMinutes` — those indicate a run that
   * crashed between insert and delivery. Fresh pending events are excluded so
   * an in-flight run can never be double-sent.
   */
  async getRetryableNotificationEvents(
    nowIso: string,
    minAgeMinutes: number,
  ): Promise<NotificationEventRow[]> {
    const cutoff = new Date(new Date(nowIso).getTime() - minAgeMinutes * 60_000).toISOString();
    const res = await this.db
      .prepare(
        `SELECT * FROM notification_events
          WHERE delivery_status = 'failed'
             OR (delivery_status = 'pending' AND created_at <= ?)
          ORDER BY id`,
      )
      .bind(cutoff)
      .all<NotificationEventRow>();
    return res.results;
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

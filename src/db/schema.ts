import type { D1Database } from "@cloudflare/workers-types";

/**
 * Canonical D1 schema. This is the same DDL as `migrations/0001_init.sql`.
 *
 * `applyMigrations` is idempotent (all statements use `IF NOT EXISTS`) and is
 * used by the test suite and as a safety-net self-bootstrap in the Worker. For
 * production, prefer `wrangler d1 migrations apply` which uses the `.sql` file
 * and records applied migrations in the `d1_migrations` table.
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS monitor_weeks (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  week_key          TEXT    NOT NULL UNIQUE,
  start_date        TEXT    NOT NULL,
  end_date          TEXT    NOT NULL,
  first_seen_at     TEXT    NOT NULL,
  last_checked_at   TEXT    NOT NULL,
  publication_status TEXT   NOT NULL
);

CREATE TABLE IF NOT EXISTS meal_snapshots (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  week_key           TEXT    NOT NULL,
  date               TEXT    NOT NULL,
  meal_id            INTEGER NOT NULL,
  meal_state         INTEGER,
  meal_state_title   TEXT,
  has_published_menu INTEGER NOT NULL DEFAULT 0,
  normalized_snapshot TEXT  NOT NULL,
  content_hash       TEXT    NOT NULL,
  last_updated_at    TEXT    NOT NULL,
  revision           INTEGER NOT NULL DEFAULT 0,
  UNIQUE(week_key, date, meal_id)
);

CREATE TABLE IF NOT EXISTS food_offerings (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  date             TEXT    NOT NULL,
  meal_id          INTEGER NOT NULL,
  food_id          INTEGER NOT NULL,
  self_id          INTEGER NOT NULL,
  food_name        TEXT,
  self_name        TEXT,
  food_type        INTEGER,
  price            REAL,
  show_price       INTEGER,
  yarane           REAL,
  food_state       INTEGER,
  has_daily_sale   INTEGER,
  compounds        TEXT,
  picture_url      TEXT,
  max_reserve_count INTEGER,
  last_updated_at  TEXT    NOT NULL,
  UNIQUE(date, meal_id, food_id, self_id)
);

CREATE TABLE IF NOT EXISTS notification_events (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key       TEXT    NOT NULL UNIQUE,
  event_type      TEXT    NOT NULL,
  date            TEXT,
  meal_id         INTEGER,
  payload         TEXT,
  created_at      TEXT    NOT NULL,
  delivered_at    TEXT,
  delivery_status TEXT    NOT NULL DEFAULT 'pending'
);

-- Per-recipient delivery state: a batch failing for one admin never causes
-- redelivery to an admin that already succeeded (see 0002).
CREATE TABLE IF NOT EXISTS notification_deliveries (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key   TEXT    NOT NULL,
  chat_id     TEXT    NOT NULL,
  status      TEXT    NOT NULL DEFAULT 'pending',
  message_id  INTEGER,
  attempts    INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT    NOT NULL,
  UNIQUE(event_key, chat_id)
);

CREATE TABLE IF NOT EXISTS monitor_runs (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at       TEXT    NOT NULL,
  completed_at     TEXT,
  status           TEXT    NOT NULL,
  error_code       TEXT,
  meals_checked    INTEGER,
  changes_detected INTEGER
);

CREATE TABLE IF NOT EXISTS monitor_flags (
  key         TEXT    PRIMARY KEY,
  value       TEXT    NOT NULL,
  updated_at  TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_meal_snapshots_week        ON meal_snapshots(week_key);
CREATE INDEX IF NOT EXISTS idx_meal_snapshots_date_meal   ON meal_snapshots(date, meal_id);
CREATE INDEX IF NOT EXISTS idx_food_offerings_date_meal   ON food_offerings(date, meal_id);
CREATE INDEX IF NOT EXISTS idx_food_offerings_identity    ON food_offerings(date, meal_id, food_id, self_id);
CREATE INDEX IF NOT EXISTS idx_notification_events_key    ON notification_events(event_key);
CREATE INDEX IF NOT EXISTS idx_notification_events_status ON notification_events(delivery_status);
CREATE INDEX IF NOT EXISTS idx_notification_deliveries_status ON notification_deliveries(status);
CREATE INDEX IF NOT EXISTS idx_notification_deliveries_event   ON notification_deliveries(event_key);
`;

/**
 * Execute a multi-statement SQL script portably.
 *
 * D1's `exec()` splits scripts on newlines in some runtimes (including the
 * local Workers test runtime), which breaks multi-line statements with
 * `incomplete input` errors. Splitting on statement boundaries and running
 * each statement through `prepare()` works identically on local and remote D1.
 */
export async function applySqlScript(db: D1Database, sql: string): Promise<void> {
  const statements = sql
    .split(";")
    .map((s) => s.trim())
    // Skip chunks that contain only whitespace/comments (e.g. a `;` inside a
    // `--` comment splits a comment-only fragment away from its statement).
    .filter((s) =>
      s.split("\n").some((line) => line.replace(/--.*$/, "").trim().length > 0),
    );
  if (statements.length === 0) return;
  await db.batch(statements.map((s) => db.prepare(s)));
}

/** Idempotently create the schema on the given D1 database. */
export async function applyMigrations(db: D1Database): Promise<void> {
  await applySqlScript(db, SCHEMA_SQL);
}

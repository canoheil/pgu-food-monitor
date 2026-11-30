-- PGU Food Monitor — initial schema (migration 0001)
-- All timestamps are stored as ISO-8601 UTC strings.
-- NEVER store LastReserved, raw cookies, raw XSRF tokens, or personal data.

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
  UNIQUE(week_key, date, meal_id)
);

CREATE TABLE IF NOT EXISTS food_offerings (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  date           TEXT    NOT NULL,
  meal_id        INTEGER NOT NULL,
  food_id        INTEGER NOT NULL,
  self_id        INTEGER NOT NULL,
  food_name      TEXT,
  self_name      TEXT,
  food_type      INTEGER,
  price          REAL,
  show_price     INTEGER,
  yarane         REAL,
  food_state     INTEGER,
  has_daily_sale INTEGER,
  last_updated_at TEXT   NOT NULL,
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

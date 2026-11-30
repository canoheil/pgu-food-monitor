-- PGU Food Monitor — migration 0002: per-recipient notification delivery tracking.
--
-- One row per (event, admin chat). A batch that fails for one recipient must
-- not cause redelivery to recipients that already succeeded, and delivery
-- state must survive Worker restarts. Status lifecycle:
--   pending  -> row created (or an attempt is in flight), becomes retryable
--               once older than the run-lock window (crash recovery)
--   delivered-> that recipient has the message, NEVER resent
--   failed   -> that recipient still needs it, retried on later runs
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

CREATE INDEX IF NOT EXISTS idx_notification_deliveries_status ON notification_deliveries(status);
CREATE INDEX IF NOT EXISTS idx_notification_deliveries_event   ON notification_deliveries(event_key);

-- PGU Food Monitor — migration 0003: transition versions + change-tracking fields.
--
-- meal_snapshots.revision: monotonic per-meal counter bumped whenever the
-- stored content hash changes. Event keys embed the PREVIOUS revision so every
-- genuine transition (repeated price changes, remove/re-add cycles,
-- close/open cycles) gets a fresh identity while a retry of the SAME
-- transition keeps its key (deterministic given persisted state).
ALTER TABLE meal_snapshots ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;

-- food_offerings: opaque compared fields (no capacity semantics assigned —
-- numbers are stored and compared exactly as observed).
ALTER TABLE food_offerings ADD COLUMN compounds TEXT;
ALTER TABLE food_offerings ADD COLUMN picture_url TEXT;
ALTER TABLE food_offerings ADD COLUMN max_reserve_count INTEGER;

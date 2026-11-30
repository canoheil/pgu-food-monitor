# Architecture

Single Cloudflare Worker with three entrypoints, one D1 database, and a
Telegram webhook.

```text
                 ┌─────────────────────────── Cloudflare Worker ───────────────────────────┐
                 │                                                                         │
  Cron (*/5m) ──►│ scheduled() ─► runMonitor()                                             │
                 │                 │ 1. lock + pause/enabled gates                         │
                 │                 │ 2. retry failed/stale notification deliveries         │
                 │                 │ 3. PguClient.fetchReservation()  ──► self.pgu.ac.ir    │
                 │                 │ 4. normalizeWeek → diffMeal (vs D1 snapshot)          │
                 │                 │ 5. generateEvents → deduplicateEvents                │
                 │                 │ 6. persist snapshots/events → Telegram sendEvents     │
                 │                 │ 7. release lock, record monitor_runs row              │
                 │                                                                         │
  POST /telegram►│ webhook ─► secret check ─► admin allowlist ─► /start /status /check …   │
                 │                                                                         │
  GET /healthz  ─► liveness probe                                                          │
  GET /status   ─► JSON status (optional STATUS_TOKEN)                                     │
                 │                                                                         │
                 │            D1: monitor_weeks, meal_snapshots, food_offerings,           │
                 │                notification_events, monitor_runs, monitor_flags         │
                 └─────────────────────────────────────────────────────────────────────────┘
```

## Modules

| Module | Responsibility |
| --- | --- |
| `pgu/client.ts` | Authenticated fetch with `redirect: "manual"`; error taxonomy (`disabled` / `auth missing` / `auth` / `rate limit` / `network` / `empty` / `parse`). Sanitized errors only. |
| `pgu/query-builder.ts` | URL/headers built strictly from configuration. No invented query parameters. |
| `pgu/parser.ts` | Strict validation of the 7-day payload; strips `LastReserved` and any personal data. |
| `pgu/normalizer.ts` | Flattens `FoodMenu × SelfMenu` into offerings keyed `date\|mealId\|foodId\|selfId`; stable sort; deterministic content hash (FNV-1a). |
| `pgu/state-classifier.ts` | `MealState` → `UNPUBLISHED / RESERVATION_OPEN / OUTSIDE_SCHEDULE / UNKNOWN` plus independent `hasPublishedMenu`. |
| `monitor/diff-engine.ts` | Pure previous-vs-current comparison. Baseline (`prev = null`) reports **no** changes. |
| `monitor/event-generator.ts` | Turns diffs into durable events with deterministic `event_key`s; initial publication suppresses redundant food-level events. |
| `monitor/deduplicator.ts` | Drops keys already `delivered`/`pending`; re-admits `failed` for retry. |
| `monitor/runner.ts` | Orchestration: gates → retry pass → fetch → diff → persist → deliver; persisted lock; auth alerts throttled to 6 h. |
| `db/repository.ts` | Prepared statements only; batch replace of offerings; no personal data. |
| `telegram/*` | Webhook secret verification, server-side admin authorization, commands, Persian HTML messages (≤4 KB, split). |

## Event lifecycle

1. Diff detects a meaningful change → `generateEvents` builds records with
   deterministic keys (`type|date|mealId|<content signature>`).
2. `deduplicateEvents` filters keys already recorded as handled.
3. Records inserted as `pending`, sent to Telegram, then marked `delivered` or
   `failed`.
4. Next cycle: `failed` events (and `pending` older than the lock window —
   crash leftovers) are retried **before** the upstream fetch, without
   re-inserting rows, so keys stay unique and messages are not duplicated.

## Scheduling

- Cron: `*/5 * * * *` (UTC) via `triggers.crons` in `wrangler.jsonc`.
- Overlap protection: `monitor_flags.active_run_started_at` with a 10-minute
  window; `/check` (manual) bypasses schedule gates via `force`.
- Pause state: `monitor_flags.monitor_enabled = "false"` (set by `/pause`).
- Master switch: `MONITOR_ENABLED` var; both must allow the run.

## Failure semantics

| Failure | Result |
| --- | --- |
| Auth redirect / 401 / 403 | Run `auth_error`, snapshots untouched, throttled admin alert, no menu events. |
| Missing credentials | `auth_missing`, same handling with `PGU_AUTH_MISSING`. |
| 429 | `rate_limited`; `Retry-After` parsed (no immediate retry storm). |
| Network / bad payload | `data_error`; valid snapshot preserved. |
| Telegram down | Events marked `failed`, retried next cycle; monitoring continues. |

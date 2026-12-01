# PGU Food Monitor

Telegram bot that monitors the Persian Gulf University food reservation system
(<https://self.pgu.ac.ir>) and notifies a configured admin when the upcoming
week's menu is published, when reservation windows open, and when menu content
changes.

Runs entirely on **Cloudflare Workers** with **D1** (SQLite) and **Cron
Triggers** — no personal computer required.

> ⚠️ **Live monitoring is DISABLED by default** (`MONITOR_ENABLED=false`).
> The upcoming-week query is now **verified** (`lastdate` = current Iranian
> week's Saturday, `navigation=7`, computed automatically in `Asia/Tehran` —
> see [docs/api-discovery.md](docs/api-discovery.md)), but the upstream
> endpoint still requires an authenticated session. Do not enable live
> polling until authenticated fetching has been verified — see
> [docs/authentication.md](docs/authentication.md).

## What it detects

| Event | Meaning |
| --- | --- |
| `MENU_PUBLISHED` | A previously unpublished meal (state 5, empty menu) gained food items — including **partial** publication of individual days/meals. |
| `RESERVATION_OPENED` | A meal transitioned into `MealState 0` (فعال). |
| `STATE_CHANGED` | Any other internal-state transition (e.g. → outside schedule / unknown). |
| `FOOD_ADDED` / `FOOD_REMOVED` / `FOOD_CHANGED` | Food-level changes on an already-published meal (identity = date + mealId + foodId + selfId). |

Menu publication and reservation availability are tracked as **separate**
concepts. Unknown `MealState` values are classified conservatively as
`UNKNOWN` (state 1 — "رزرو شده ها" — is deliberately not interpreted).

## Guarantees

- First successful poll establishes a **baseline with no notifications**.
- Every poll targets the **computed upcoming week** (`lastdate` =
  current Saturday in Tehran, `navigation=7`) and the response must match
  that exact seven-day window — incomplete or foreign windows are rejected
  as sanitized `WEEK_VALIDATION` data errors, never treated as an
  unpublished menu.
- Authentication failures are **never** treated as an empty menu and **never**
  overwrite the last valid snapshot; the admin gets a throttled alert instead.
- Deterministic event keys + a D1 uniqueness constraint prevent **duplicate
  Telegram messages** across retries and Worker restarts; failed deliveries are
  retried on later runs.
- Overlapping runs are prevented by a persisted lock (10 minutes).
- `LastReserved`, cookies, XSRF tokens, and any personal data are **never**
  stored in D1 or written to logs.
- No capacity inference from `MaxCount` / `TotalCount`.

## Repository layout

```text
src/
├── index.ts            # Worker entry: /telegram webhook, /healthz, /status, scheduled
├── scheduled.ts        # Cron entrypoint
├── config.ts           # Env → typed AppConfig
├── pgu/                # Upstream client, parser, normalizer, state classifier, query builder
├── monitor/            # Diff engine, event generator, deduplicator, run orchestration
├── db/                 # Schema, migrations, D1 repository
├── telegram/           # Webhook, admin authorization, commands, Persian notifications
└── utils/              # Hashing, Persian digit helpers
test/                   # Vitest suite (Workers pool + real D1) and sanitized fixtures
docs/                   # Architecture, API discovery, authentication, deployment
```

## Development

```bash
npm install --legacy-peer-deps
npm run typecheck     # tsc --noEmit
npm test              # Vitest inside the Workers runtime with an in-memory D1
npm run dev           # wrangler dev (local)
```

Tests run in Cloudflare's Vitest Workers pool against the same schema as the
production migration. All fixtures are synthetic.

## Deployment (requires explicit approval — do not deploy unattended)

1. Create the D1 database and record its id:
   ```bash
   npx wrangler d1 create pgu-food-monitor
   ```
   Put the returned `database_id` into `wrangler.jsonc`.
2. Apply migrations:
   ```bash
   npx wrangler d1 migrations apply pgu-food-monitor --remote
   ```
3. Configure secrets (never commit values; never reuse credentials that were
   pasted into chat — treat those as compromised):
   ```bash
   npx wrangler secret put PGU_COOKIE
   npx wrangler secret put PGU_X_XSRF_TOKEN
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
   npx wrangler secret put ADMIN_CHAT_IDS        # comma-separated chat ids
   ```
4. Deploy:
   ```bash
   npx wrangler deploy
   ```
5. Register the Telegram webhook (replace host and secret):
   ```bash
   curl "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
     -d "url=https://<worker>.workers.dev/telegram" \
     -d "secret_token=<TELEGRAM_WEBHOOK_SECRET>"
   ```
6. Verify with `/status` and `/check` from an admin chat **before** setting
   `MONITOR_ENABLED=true` (a var in `wrangler.jsonc`).

Cron runs in **UTC**: `*/5 * * * *` in `wrangler.jsonc` fires every five
minutes regardless of local time.

## Admin commands

`/start` `/status` `/check` `/pause` `/resume` `/help` — enforced
server-side against `ADMIN_CHAT_IDS`. The bot never performs reservations.

## Documentation

- [docs/architecture.md](docs/architecture.md) — components and data flow
- [docs/api-discovery.md](docs/api-discovery.md) — verified upstream facts and open questions
- [docs/authentication.md](docs/authentication.md) — session handling and its limits
- [docs/deployment.md](docs/deployment.md) — step-by-step deployment runbook

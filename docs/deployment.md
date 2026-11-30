# Deployment runbook

> **Do not deploy without explicit user approval.** Never touch an existing
> production bot/Worker; never commit secrets; never request Cloudflare API
> tokens in chat.

## Prerequisites

- Node 22+, `npm install --legacy-peer-deps`
- Wrangler authenticated to the *correct* account
  (`npx wrangler login` — done by the operator, not the bot)
- A Telegram bot token for **this** project (new bot, not an existing one)

## Steps

### 1. D1 database

```bash
npx wrangler d1 create pgu-food-monitor
```

Copy the `database_id` into both `database_id` and `preview_database_id` in
`wrangler.jsonc` (replacing the `REPLACE_WITH_YOUR_*` placeholders).

```bash
npx wrangler d1 migrations apply pgu-food-monitor --remote
```

Migrations live in `src/db/migrations/*.sql` and are applied in filename
order; wrangler records them in `d1_migrations`.

### 2. Secrets

```bash
npx wrangler secret put PGU_COOKIE            # fresh session only
npx wrangler secret put PGU_X_XSRF_TOKEN      # fresh session only
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET   # random 1-64 chars A-Z a-z 0-9 _ -
npx wrangler secret put ADMIN_CHAT_IDS        # e.g. "123456789" or "111,222"
# optional:
npx wrangler secret put HEALTH_TOKEN
npx wrangler secret put STATUS_TOKEN
```

Get your admin chat id from `@userinfobot` or Telegram's API.

### 3. Deploy with monitoring still OFF

`wrangler.jsonc` ships with `"MONITOR_ENABLED": "false"` — keep it that way
for the first deploy.

```bash
npx wrangler deploy
```

### 4. Register the Telegram webhook

```bash
curl "https://api.telegram.org/bot<TOKEN>/setWebhook" \
  -d "url=https://pgu-food-monitor.<account>.workers.dev/telegram" \
  -d "secret_token=<TELEGRAM_WEBHOOK_SECRET>"
```

Verify: send `/start` from the admin chat → command menu. From any other
account → "⛔ دسترسی غیرمجاز".

### 5. Verify end-to-end before enabling

- `GET /healthz` → `ok`
- `GET /status` → JSON (`monitorEnabled: false`)
- `/check` from admin chat → confirm the result (`success` requires verified
  credentials; `CLIENT_DISABLED`/`AUTH_*` means not ready yet)
- Wait for a cron cycle or run `/check` twice to confirm **no duplicate**
  notifications and baseline behavior.

### 6. Enable live monitoring (only after step 5 succeeds)

Set `"MONITOR_ENABLED": "true"` in `wrangler.jsonc`, redeploy, then confirm
via `/status` that the live client shows ready.

### 7. Rollback / pause

- Pause without undeploying: `/pause` (persisted flag; `/resume` re-enables).
- Stop polling entirely: set `MONITOR_ENABLED` back to `"false"` and deploy.
- Cron is UTC: `*/5 * * * *` = every five minutes, always.

## Local development

```bash
npm run dev                # wrangler dev on localhost:8787
npm run migrate:local      # apply migrations to local D1
npm test                   # full suite in the Workers runtime
```

Local secrets go in `.dev.vars` (copy from `.dev.vars.example`; gitignored).

## CI

`.github/workflows/ci.yml` runs typecheck, the Vitest suite, and a
`wrangler deploy --dry-run` bundle check on every push/PR. CI never deploys.

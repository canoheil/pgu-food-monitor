/**
 * Runtime environment bindings and configuration for the PGU Food Monitor Worker.
 *
 * Sensitive values (cookies, tokens, chat ids) are provided as Cloudflare
 * secrets via `.dev.vars` (local) or `wrangler secret put` (production).
 * Non-secret defaults live in `wrangler.jsonc` under `vars`.
 */
export interface Env {
  // D1 database binding.
  DB: D1Database;

  // --- Upstream PGU request configuration (non-secret defaults) ---
  PGU_BASE_URL: string;
  PGU_RESERVATION_PATH: string;
  PGU_REFERER: string;

  // --- Upstream PGU session secrets (NEVER commit real values) ---
  PGU_COOKIE?: string;
  PGU_X_XSRF_TOKEN?: string;
  // Account credentials for automated login (user-approved). When both are
  // set, the Worker establishes its own session on authentication failure.
  PGU_USERNAME?: string;
  PGU_PASSWORD?: string;

  // --- Telegram ---
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  ADMIN_CHAT_IDS: string;
  TELEGRAM_API_BASE?: string;

  // --- Monitor toggles ---
  MONITOR_ENABLED?: string;
  HEALTH_TOKEN?: string;
  STATUS_TOKEN?: string;
}

import type { Env } from "./env";
import type { PguClientConfig } from "./pgu/client";

export interface TelegramConfig {
  token: string;
  webhookSecret: string;
  adminChatIds: string[];
  apiBase: string;
}

export interface AppConfig {
  pgu: PguClientConfig;
  telegram: TelegramConfig;
  monitorEnabled: boolean;
  reservationUrl: string;
  lockMinutes: number;
}

function parseList(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Build typed runtime configuration from the Workers environment bindings.
 * Sensitive values are passed through untouched; they are never logged or
 * stored here.
 */
export function loadConfig(env: Env): AppConfig {
  const monitorEnabled = env.MONITOR_ENABLED === "true";

  const pgu: PguClientConfig = {
    // The live client is only active when monitoring is explicitly enabled.
    enabled: monitorEnabled,
    baseUrl: env.PGU_BASE_URL || "https://self.pgu.ac.ir",
    reservationPath: env.PGU_RESERVATION_PATH || "/api/v0/Reservation",
    cookie: env.PGU_COOKIE,
    xsrfToken: env.PGU_X_XSRF_TOKEN,
    referer: env.PGU_REFERER,
    lastdate: env.PGU_QUERY_LASTDATE,
    navigation: env.PGU_QUERY_NAVIGATION,
    extraParams: env.PGU_QUERY_LASTDATE
      ? { lastdate: env.PGU_QUERY_LASTDATE }
      : undefined,
    accept: "application/json, text/plain, */*",
  };

  const telegram: TelegramConfig = {
    token: env.TELEGRAM_BOT_TOKEN || "",
    webhookSecret: env.TELEGRAM_WEBHOOK_SECRET || "",
    adminChatIds: parseList(env.ADMIN_CHAT_IDS),
    apiBase: env.TELEGRAM_API_BASE || "https://api.telegram.org",
  };

  return {
    pgu,
    telegram,
    monitorEnabled,
    reservationUrl: "https://self.pgu.ac.ir/#!/Reservation",
    lockMinutes: 10,
  };
}

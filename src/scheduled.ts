import type { Env } from "./env";
import { loadConfig } from "./config";
import { PguClient } from "./pgu/client";
import { HttpTelegramClient, TelegramNotifierImpl } from "./telegram/notifications";
import { runMonitor } from "./monitor/runner";

/**
 * Cron-triggered monitoring entrypoint. Cron schedules run in UTC; convert the
 * desired local cadence accordingly when configuring `wrangler.jsonc`.
 *
 * The cron handler is protected by the run lock inside `runMonitor`, so
 * overlapping invocations never double-notify.
 */
export async function handleScheduled(env: Env): Promise<void> {
  const config = loadConfig(env);
  const client = new PguClient(config.pgu);
  const telegram = new TelegramNotifierImpl(
    new HttpTelegramClient(config.telegram.token, config.telegram.apiBase),
    config.telegram.adminChatIds,
    config.reservationUrl,
  );

  await runMonitor({
    db: env.DB,
    client,
    telegram,
    config,
    now: new Date(),
  });
}

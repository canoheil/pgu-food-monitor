import type { Env } from "./env";
import { loadConfig } from "./config";
import { Repository } from "./db/repository";
import { PguClient } from "./pgu/client";
import { HttpTelegramClient, TelegramNotifierImpl } from "./telegram/notifications";
import { handleWebhookRequest } from "./telegram/webhook";
import { handleScheduled } from "./scheduled";

function buildNotifier(env: Env) {
  const config = loadConfig(env);
  const client = new HttpTelegramClient(config.telegram.token, config.telegram.apiBase);
  return new TelegramNotifierImpl(client, config.telegram.adminChatIds, config.reservationUrl);
}

/** Protected HTTP status endpoint (optional STATUS_TOKEN). */
async function handleStatusEndpoint(
  request: Request,
  env: Env,
  repo: Repository,
): Promise<Response> {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  const expected = env.STATUS_TOKEN;
  if (expected && token !== expected) {
    return new Response("Forbidden", { status: 403 });
  }

  const lastRun = await repo.getLastMonitorRun();
  const week = await repo.getLatestWeek();
  const enabledFlag = await repo.getFlag("monitor_enabled");

  const body = {
    monitorEnabled: loadConfig(env).monitorEnabled,
    paused: enabledFlag === "false",
    liveClientEnabled: loadConfig(env).pgu.enabled,
    lastRun: lastRun
      ? {
          status: lastRun.status,
          errorCode: lastRun.error_code,
          completedAt: lastRun.completed_at,
          mealsChecked: lastRun.meals_checked,
          changesDetected: lastRun.changes_detected,
        }
      : null,
    targetWeek: week
      ? {
          weekKey: week.week_key,
          start: week.start_date,
          end: week.end_date,
          publicationStatus: week.publication_status,
        }
      : null,
  };

  return new Response(JSON.stringify(body, null, 2), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const config = loadConfig(env);
    const repo = new Repository(env.DB);
    const client = new PguClient(config.pgu);
    const telegram = buildNotifier(env);

    if (request.method === "POST" && url.pathname === "/telegram") {
      return handleWebhookRequest(request, { config, repo, db: env.DB, client, telegram });
    }

    if (request.method === "GET" && url.pathname === "/healthz") {
      return new Response("ok", { status: 200 });
    }

    if (request.method === "GET" && url.pathname === "/status") {
      return handleStatusEndpoint(request, env, repo);
    }

    return new Response("Not Found", { status: 404 });
  },

  async scheduled(_event, env: Env): Promise<void> {
    await handleScheduled(env);
  },
} satisfies ExportedHandler<Env>;

import type { AppConfig } from "../config";
import { PguClient } from "../pgu/client";
import { Repository } from "../db/repository";
import { isAuthorizedUser } from "./authorization";
import type { TelegramNotifier } from "./notifications";
import { parseCommand, runCommand } from "./commands";

/** Subset of the Telegram update payload we handle. */
export interface TelegramUpdate {
  message?: {
    message_id?: number;
    from?: { id: number; username?: string };
    chat: { id: number; type: string };
    text?: string;
  };
}

export interface WebhookDeps {
  config: AppConfig;
  repo: Repository;
  db: D1Database;
  client: PguClient;
  telegram: TelegramNotifier;
  now?: Date;
}

/** Verify the webhook secret and dispatch the update. */
export async function handleWebhookRequest(
  request: Request,
  deps: WebhookDeps,
): Promise<Response> {
  const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
  if (!secret || secret !== deps.config.telegram.webhookSecret) {
    return new Response("Unauthorized", { status: 401 });
  }

  let update: TelegramUpdate;
  try {
    update = (await request.json()) as TelegramUpdate;
  } catch {
    return new Response("Bad Request", { status: 400 });
  }

  await dispatchUpdate(update, deps);
  return new Response("OK", { status: 200 });
}

export async function dispatchUpdate(update: TelegramUpdate, deps: WebhookDeps): Promise<void> {
  const message = update.message;
  if (!message || !message.text) return;

  const chatId = String(message.chat.id);

  // Server-side admin authorization; never allow arbitrary control.
  if (!isAuthorizedUser(chatId, deps.config.telegram.adminChatIds)) {
    await deps.telegram.sendMessage(
      chatId,
      "⛔ دسترسی غیرمجاز. این ربات فقط برای مدیران تعریف‌شده در دسترس است.",
    );
    return;
  }

  const cmd = parseCommand(message.text);
  if (!cmd) {
    await deps.telegram.sendMessage(chatId, "دستور نامشخص. از <code>/help</code> استفاده کنید.");
    return;
  }

  const now = deps.now ?? new Date();
  const result = await runCommand(cmd, {
    db: deps.db,
    repo: deps.repo,
    config: deps.config,
    client: deps.client,
    telegram: deps.telegram,
    now,
  });

  await deps.telegram.sendMessage(chatId, result.text);
}

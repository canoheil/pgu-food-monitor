import { env as testEnv } from "cloudflare:test";
import type { Env } from "../src/env";
import { applyMigrations } from "../src/db/schema";
import { parseReservationResponse } from "../src/pgu/parser";
import { normalizeWeek } from "../src/pgu/normalizer";
import type { NormalizedMeal, ReservationResponse } from "../src/pgu/types";
import { PguClient } from "../src/pgu/client";
import type { AppConfig } from "../src/config";
import {
  buildMessages,
  type ChatDeliveryOutcome,
  type InlineKeyboard,
  type TelegramNotifier,
  type TelegramSendResult,
} from "../src/telegram/notifications";
import type { NotificationEventRecord } from "../src/monitor/types";

import unpublishedWeek from "./fixtures/unpublished-week.json";
import publishedWeek from "./fixtures/published-week.json";
import mixedWeek from "./fixtures/mixed-week.json";
import upcomingWeek from "./fixtures/upcoming-week.json";

export { unpublishedWeek, publishedWeek, mixedWeek, upcomingWeek };

/**
 * The Workers test pool exposes bindings through `cloudflare:test`, typed as
 * the (mergeable, initially empty) `Cloudflare.Env`. Cast to the project's
 * own Env shape, which mirrors wrangler.jsonc.
 */
export const env = testEnv as unknown as Env;

const TABLES = [
  "monitor_weeks",
  "meal_snapshots",
  "food_offerings",
  "notification_events",
  "notification_deliveries",
  "monitor_runs",
  "monitor_flags",
] as const;

/** Idempotently (re)create the schema and clear all rows between tests. */
export async function resetDb(db: D1Database = env.DB): Promise<void> {
  await applyMigrations(db);
  for (const t of TABLES) {
    await db.prepare(`DELETE FROM ${t}`).run();
  }
}

/** Parse a raw fixture into the sanitized upstream response shape. */
export function loadWeek(raw: unknown): ReservationResponse {
  return parseReservationResponse(raw);
}

/** Parse + normalize a raw fixture into per-meal normalized meals. */
export function normalizedWeek(raw: unknown): NormalizedMeal[] {
  return normalizeWeek(parseReservationResponse(raw));
}

/** Find a normalized meal by (date, mealId); throws when absent. */
export function findMeal(meals: NormalizedMeal[], date: string, mealId: number): NormalizedMeal {
  const m = meals.find((x) => x.date === date && x.mealId === mealId);
  if (!m) throw new Error(`meal ${date}/${mealId} not found`);
  return m;
}

/** Standard test configuration (monitoring enabled, one admin). */
export function makeConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    pgu: {
      enabled: true,
      baseUrl: "https://self.pgu.ac.ir",
      reservationPath: "/api/v0/Reservation",
    },
    telegram: {
      token: "test-token",
      webhookSecret: "test-secret",
      adminChatIds: ["1001"],
      apiBase: "https://api.telegram.org",
    },
    monitorEnabled: true,
    reservationUrl: "https://self.pgu.ac.ir/#!/Reservation",
    lockMinutes: 10,
    ...overrides,
  };
}

/** PguClient stub that serves a fixed week (or throws a fixed error). */
export class StubPguClient extends PguClient {
  public calls = 0;

  constructor(private readonly impl: () => ReservationResponse) {
    super({
      enabled: true,
      baseUrl: "https://self.pgu.ac.ir",
      reservationPath: "/api/v0/Reservation",
    });
  }

  override async fetchReservation(_fetchFn?: typeof fetch, _now?: Date): Promise<ReservationResponse> {
    this.calls += 1;
    return this.impl();
  }
}

export function stubClientWith(raw: unknown): StubPguClient {
  return new StubPguClient(() => parseReservationResponse(raw));
}

export function stubClientThrowing(err: Error): StubPguClient {
  return new StubPguClient(() => {
    throw err;
  });
}

/** One recorded sendEvents call. */
export interface RecordedEventSend {
  events: NotificationEventRecord[];
  chatIds: string[];
}

/**
 * Recording Telegram notifier with per-recipient failure control.
 *
 * - `failEvents` fails EVERY recipient (whole Telegram outage).
 * - `failChats` fails only the listed recipients (partial delivery).
 * - `texts` records messages that were accepted (for content assertions).
 */
export class FakeTelegramNotifier implements TelegramNotifier {
  public attempts: RecordedEventSend[] = [];
  public texts: string[][] = [];
  public alerts: string[] = [];
  public replies: Array<{ chatId: string; text: string }> = [];
  public failEvents = false;
  public failChats = new Set<string>();
  private seq = 1;

  async sendEvents(
    events: NotificationEventRecord[],
    chatIds?: string[],
  ): Promise<ChatDeliveryOutcome[]> {
    const targets = chatIds ?? [];
    this.attempts.push({ events, chatIds: targets });
    const outcomes: ChatDeliveryOutcome[] = [];
    for (const chatId of targets) {
      const fail = this.failEvents || this.failChats.has(chatId);
      const results: ChatDeliveryOutcome["results"] = events.map((ev) =>
        fail ? { eventKey: ev.event_key, ok: false } : { eventKey: ev.event_key, ok: true, messageId: this.seq++ },
      );
      outcomes.push({ chatId, results });
      if (!fail) this.texts.push(buildMessages(events));
    }
    return outcomes;
  }

  async sendAdminAlert(text: string): Promise<void> {
    this.alerts.push(text);
  }

  async sendMessage(chatId: string, text: string): Promise<TelegramSendResult> {
    this.replies.push({ chatId, text });
    return { ok: true, messageId: this.replies.length };
  }
}

/** Recording low-level Telegram client for notifier tests. */
export interface RecordedSend {
  chatId: string;
  text: string;
  replyMarkup?: InlineKeyboard;
}

export class FakeTelegramClient {
  public sent: RecordedSend[] = [];
  public nextOk = true;

  async sendMessage(
    chatId: string,
    text: string,
    replyMarkup?: InlineKeyboard,
  ): Promise<TelegramSendResult> {
    this.sent.push({ chatId, text, replyMarkup });
    if (!this.nextOk) return { ok: false, error: "simulated failure" };
    return { ok: true, messageId: this.sent.length };
  }
}

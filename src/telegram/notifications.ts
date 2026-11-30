import type { NormalizedFoodOffering } from "../pgu/types";
import { mealLabel, toPersianDigits } from "../utils/persian";
import type {
  EventPayload,
  FoodOfferingChange,
  NotificationEventRecord,
} from "../monitor/types";

// --- Low-level Telegram client ----------------------------------------------

export interface InlineKeyboardButton {
  text: string;
  url: string;
}
export interface InlineKeyboard {
  inline_keyboard: InlineKeyboardButton[][];
}
export interface TelegramSendResult {
  ok: boolean;
  messageId?: number;
  error?: string;
}
export interface TelegramClient {
  sendMessage(
    chatId: string,
    text: string,
    replyMarkup?: InlineKeyboard,
  ): Promise<TelegramSendResult>;
}

/** Real Telegram Bot API client using the global fetch. */
export class HttpTelegramClient implements TelegramClient {
  constructor(
    private readonly token: string,
    private readonly apiBase: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async sendMessage(
    chatId: string,
    text: string,
    replyMarkup?: InlineKeyboard,
  ): Promise<TelegramSendResult> {
    const url = `${this.apiBase}/bot${this.token}/sendMessage`;
    const body: Record<string, unknown> = {
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    };
    if (replyMarkup) body.reply_markup = replyMarkup;

    try {
      const res = await this.fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = (await res.json()) as {
        ok: boolean;
        result?: { message_id: number };
        description?: string;
      };
      if (json.ok && json.result) {
        return { ok: true, messageId: json.result.message_id };
      }
      return { ok: false, error: json.description ?? "unknown error" };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  }
}

// --- Notifier interface + implementation ------------------------------------

export interface TelegramNotifier {
  /** Send a batch of notification events as one or more aggregated messages. */
  sendEvents(events: NotificationEventRecord[]): Promise<number[]>;
  /** Send a free-form alert to all admins (e.g. auth issues). */
  sendAdminAlert(text: string): Promise<void>;
  /** Send a reply to a specific chat (e.g. command responses). */
  sendMessage(chatId: string, text: string): Promise<TelegramSendResult>;
}

export class TelegramNotifierImpl implements TelegramNotifier {
  constructor(
    private readonly client: TelegramClient,
    private readonly adminChatIds: string[],
    private readonly reservationUrl: string,
  ) {}

  async sendEvents(events: NotificationEventRecord[]): Promise<number[]> {
    if (events.length === 0) return [];
    const messages = buildMessages(events);
    const keyboard: InlineKeyboard = {
      inline_keyboard: [[{ text: "مشاهده سامانه رزرو غذا", url: this.reservationUrl }]],
    };
    const ids: number[] = [];
    let anyFailed = false;

    for (const text of messages) {
      for (const chatId of this.adminChatIds) {
        const r = await this.client.sendMessage(chatId, text, keyboard);
        if (r.ok && r.messageId) ids.push(r.messageId);
        else anyFailed = true;
      }
    }
    if (anyFailed) throw new Error("one or more Telegram messages failed to send");
    return ids;
  }

  async sendAdminAlert(text: string): Promise<void> {
    for (const chatId of this.adminChatIds) {
      await this.client.sendMessage(chatId, escapeHtml(text), undefined);
    }
  }

  async sendMessage(chatId: string, text: string): Promise<TelegramSendResult> {
    return this.client.sendMessage(chatId, text, undefined);
  }
}

// --- Persian message formatting ----------------------------------------------

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const FIELD_LABELS: Record<string, string> = {
  foodName: "نام",
  selfName: "مرکز",
  foodType: "نوع",
  price: "قیمت",
  showPrice: "نمایش قیمت",
  yarane: "یارانه",
  foodState: "وضعیت",
  hasDailySale: "فروش روزانه",
};

function offeringLine(o: NormalizedFoodOffering): string {
  const price = o.price > 0 ? ` — ${toPersianDigits(o.price)} ریال` : "";
  const self = o.selfName ? ` (${escapeHtml(o.selfName)})` : "";
  return `• ${escapeHtml(o.foodName)}${self}${price}`;
}

function describeChange(c: FoodOfferingChange): string {
  const parts = c.fields.map((f) => {
    const label = FIELD_LABELS[f.field] ?? f.field;
    if (f.field === "price" || f.field === "showPrice" || f.field === "yarane") {
      return `${label}: ${toPersianDigits(String(f.from))} → ${toPersianDigits(String(f.to))}`;
    }
    return `${label}: ${escapeHtml(String(f.from))} → ${escapeHtml(String(f.to))}`;
  });
  return `${escapeHtml(c.offering.foodName)} (${escapeHtml(c.offering.selfName)}): ${parts.join("، ")}`;
}

const MEAL_EMOJI: Record<number, string> = { 1: "🌅", 2: "☀️", 3: "🌙" };

function mealEmoji(mealId: number): string {
  return MEAL_EMOJI[mealId] ?? "🍽️";
}

function formatEventSection(ev: NotificationEventRecord): string {
  let payload: EventPayload;
  try {
    payload = JSON.parse(ev.payload) as EventPayload;
  } catch {
    return `تغییر نامشخص در ${escapeHtml(ev.event_type)}`;
  }
  const date = toPersianDigits(payload.date);
  const header = `📅 ${escapeHtml(payload.dayName || "")} — ${date}\n${mealEmoji(payload.mealId)} ${mealLabel(payload.mealId)}:`;

  switch (ev.event_type) {
    case "MENU_PUBLISHED": {
      const lines = (payload.offerings ?? []).map(offeringLine).join("\n");
      const status = payload.mealStateTitle
        ? `\n🔔 وضعیت رزرو: ${escapeHtml(payload.mealStateTitle)}`
        : "";
      return `🍽️ برنامه غذایی هفته آینده منتشر شد!\n\n${header}\n${lines}${status}`;
    }
    case "RESERVATION_OPENED":
      return `✅ پنجره رزرو باز شد\n\n${header}\n🔔 وضعیت: ${escapeHtml(payload.mealStateTitle || "فعال")}`;
    case "STATE_CHANGED":
      return `🔄 تغییر وضعیت رزرو\n\n${header}\nاز: ${escapeHtml(payload.fromState ?? "؟")} → به: ${escapeHtml(payload.toState ?? "؟")}`;
    case "FOOD_ADDED": {
      const lines = (payload.offerings ?? []).map(offeringLine).join("\n");
      return `➕ غذای جدید اضافه شد\n\n${header}\n${lines}`;
    }
    case "FOOD_REMOVED": {
      const lines = (payload.offerings ?? []).map(offeringLine).join("\n");
      return `➖ غذایی حذف شد\n\n${header}\n${lines}`;
    }
    case "FOOD_CHANGED": {
      const lines = (payload.changes ?? []).map(describeChange).join("\n");
      return `🔁 تغییر در مشخصات غذا\n\n${header}\n${lines}`;
    }
    default:
      return `تغییر در ${escapeHtml(payload.mealName || ev.event_type)}`;
  }
}

/** Build a single aggregated notification string (used by tests and preview). */
export function formatNotification(events: NotificationEventRecord[]): string {
  if (events.length === 0) return "";
  const title = "🔔 گزارش تغییرات برنامه غذایی";
  return [title, ...events.map(formatEventSection)].join("\n\n");
}

/** Split events into Telegram-sized messages (limit ~4000 chars). */
export function buildMessages(events: NotificationEventRecord[]): string[] {
  if (events.length === 0) return [];
  const title = "🔔 گزارش تغییرات برنامه غذایی";
  const sections = events.map(formatEventSection);
  const MAX = 4000;
  const messages: string[] = [];
  let current = title;
  for (const sec of sections) {
    const next = `${current}\n\n${sec}`;
    if (next.length > MAX && current !== title) {
      messages.push(current);
      current = `${title} (بخش بعدی)\n\n${sec}`;
    } else {
      current = next;
    }
  }
  messages.push(current);
  return messages;
}

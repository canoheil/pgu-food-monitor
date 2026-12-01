import type { NormalizedFoodOffering } from "../pgu/types";
import { mealLabel, toPersianDigits } from "../utils/persian";
import type {
  EventPayload,
  FoodOfferingChange,
  MealConfigChange,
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
    // Workers runtime: the global fetch must keep its `this` (global scope);
    // passing it unbound throws "Illegal invocation" when called later.
    private readonly fetchFn: typeof fetch = fetch.bind(globalThis),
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

/**
 * Outcome of delivering events to ONE recipient. Results are granular per
 * event (an event maps to exactly one aggregated message), so a failure for
 * one recipient or one message never invalidates successes elsewhere.
 */
export interface ChatDeliveryOutcome {
  chatId: string;
  results: Array<{ eventKey: string; ok: boolean; messageId?: number }>;
}

export interface TelegramNotifier {
  /**
   * Send a batch of notification events as aggregated messages.
   *
   * @param chatIds recipients to target; defaults to all configured admins.
   *   Retries pass only the recipients that still need the events.
   */
  sendEvents(
    events: NotificationEventRecord[],
    chatIds?: string[],
  ): Promise<ChatDeliveryOutcome[]>;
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

  async sendEvents(
    events: NotificationEventRecord[],
    chatIds?: string[],
  ): Promise<ChatDeliveryOutcome[]> {
    if (events.length === 0) return [];
    const targets = chatIds && chatIds.length > 0 ? chatIds : this.adminChatIds;
    const batches = buildMessageBatches(events);
    const keyboard: InlineKeyboard = {
      inline_keyboard: [[{ text: "مشاهده سامانه رزرو غذا", url: this.reservationUrl }]],
    };
    const outcomes: ChatDeliveryOutcome[] = [];

    for (const chatId of targets) {
      const results: ChatDeliveryOutcome["results"] = [];
      for (const batch of batches) {
        let ok = false;
        let messageId: number | undefined;
        try {
          const r = await this.client.sendMessage(chatId, batch.text, keyboard);
          ok = r.ok && r.messageId !== undefined;
          messageId = r.messageId;
        } catch {
          ok = false;
        }
        for (const eventKey of batch.eventKeys) {
          results.push(ok && messageId !== undefined ? { eventKey, ok, messageId } : { eventKey, ok });
        }
      }
      outcomes.push({ chatId, results });
    }
    return outcomes;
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
  compounds: "ترکیبات",
  pictureUrl: "تصاویر",
  maxReserveCount: "سقف رزرو",
};

const MEAL_CONFIG_LABELS: Record<string, string> = {
  canChangeSelf: "امکان تغییر سلف",
  mealStateTitle: "عنوان وضعیت",
  foodTypeMenu: "دسته‌بندی غذا",
  foodCountLimits: "محدودیت‌های تعداد",
};

function describeConfigChange(c: MealConfigChange): string {
  const label = MEAL_CONFIG_LABELS[c.field] ?? c.field;
  const fmt = (v: unknown): string => {
    if (typeof v === "boolean") return v ? "بله" : "خیر";
    if (typeof v === "number") return toPersianDigits(v);
    if (typeof v === "string") return escapeHtml(v);
    return "تغییر کرد"; // opaque structures: value diff lives in the snapshot
  };
  return `${label}: ${fmt(c.from)} → ${fmt(c.to)}`;
}

function offeringLine(o: NormalizedFoodOffering): string {
  const price = o.price > 0 ? ` — ${toPersianDigits(o.price)} ریال` : "";
  const self = o.selfName ? ` (${escapeHtml(o.selfName)})` : "";
  return `• ${escapeHtml(o.foodName)}${self}${price}`;
}

function describeChange(c: FoodOfferingChange): string {
  const parts = c.fields.map((f) => {
    const label = FIELD_LABELS[f.field] ?? f.field;
    if (typeof f.from === "number" && typeof f.to === "number") {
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
    case "MEAL_CONFIG_CHANGED": {
      const lines = (payload.configChanges ?? []).map(describeConfigChange).join("\n");
      return `🔧 تغییر در تنظیمات وعده\n\n${header}\n${lines}`;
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

/** One Telegram-sized message plus the events it carries. */
export interface MessageBatch {
  text: string;
  eventKeys: string[];
}

/**
 * Split events into Telegram-sized messages (limit ~4000 chars), keeping the
 * event→message partition so delivery results can be attributed per event.
 */
export function buildMessageBatches(events: NotificationEventRecord[]): MessageBatch[] {
  if (events.length === 0) return [];
  const title = "🔔 گزارش تغییرات برنامه غذایی";
  const MAX = 4000;
  const batches: MessageBatch[] = [];
  let current: MessageBatch = { text: title, eventKeys: [] };

  for (const ev of events) {
    const section = formatEventSection(ev);
    const next = `${current.text}\n\n${section}`;
    if (next.length > MAX && current.eventKeys.length > 0) {
      batches.push(current);
      current = { text: `${title} (بخش بعدی)\n\n${section}`, eventKeys: [ev.event_key] };
    } else {
      current = { text: next, eventKeys: [...current.eventKeys, ev.event_key] };
    }
  }
  batches.push(current);
  return batches;
}

/** Split events into Telegram-sized message strings. */
export function buildMessages(events: NotificationEventRecord[]): string[] {
  return buildMessageBatches(events).map((b) => b.text);
}

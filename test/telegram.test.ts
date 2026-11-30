import { describe, expect, it } from "vitest";
import { isAuthorizedUser, parseAdminChatIds } from "../src/telegram/authorization";
import { parseCommand } from "../src/telegram/commands";
import {
  buildMessages,
  formatNotification,
  HttpTelegramClient,
  TelegramNotifierImpl,
} from "../src/telegram/notifications";
import type { NotificationEventRecord } from "../src/monitor/types";
import { FakeTelegramClient } from "./helpers";

function event(
  type: NotificationEventRecord["event_type"],
  payload: Record<string, unknown>,
  key = `${type}-k1`,
): NotificationEventRecord {
  return {
    event_key: key,
    event_type: type,
    date: "1405/09/08",
    meal_id: 2,
    payload: JSON.stringify(payload),
    created_at: "2026-11-30T12:00:00.000Z",
    delivered_at: null,
    delivery_status: "pending",
  };
}

const PUBLISHED_PAYLOAD = {
  date: "1405/09/08",
  mealId: 2,
  mealName: "ناهار",
  dayName: "شنبه",
  mealStateTitle: "فعال",
  offerings: [
    {
      date: "1405/09/08",
      mealId: 2,
      foodId: 501,
      selfId: 1,
      foodName: "چلو کباب کوبیده",
      selfName: "سلف مرکزی",
      foodType: 1,
      price: 450000,
      showPrice: 300000,
      yarane: 150000,
      foodState: 0,
      hasDailySale: false,
    },
  ],
};

describe("authorization", () => {
  it("parses comma-separated admin chat ids", () => {
    expect(parseAdminChatIds(undefined)).toEqual([]);
    expect(parseAdminChatIds("")).toEqual([]);
    expect(parseAdminChatIds("1001")).toEqual(["1001"]);
    expect(parseAdminChatIds(" 1001 , 2002 ,,3003 ")).toEqual(["1001", "2002", "3003"]);
  });

  it("allows only explicitly configured admin chat ids", () => {
    expect(isAuthorizedUser("1001", ["1001", "2002"])).toBe(true);
    expect(isAuthorizedUser("9999", ["1001", "2002"])).toBe(false);
    expect(isAuthorizedUser("", [])).toBe(false);
  });
});

describe("parseCommand", () => {
  it("recognizes all supported commands", () => {
    for (const c of ["start", "status", "check", "pause", "resume", "help"]) {
      expect(parseCommand(`/${c}`)).toBe(c);
    }
  });

  it("tolerates bot suffixes, casing, and surrounding whitespace", () => {
    expect(parseCommand("/start@PGUFoodBot")).toBe("start");
    expect(parseCommand("  /STATUS  ")).toBe("status");
    expect(parseCommand("/Check now")).toBe("check");
  });

  it("rejects unknown or non-command text", () => {
    expect(parseCommand("/fly")).toBeNull();
    expect(parseCommand("/")).toBeNull();
    expect(parseCommand("hello")).toBeNull();
    expect(parseCommand("")).toBeNull();
  });
});

describe("Persian notification formatting", () => {
  it("formats a menu publication with the expected Persian copy", () => {
    const text = formatNotification([event("MENU_PUBLISHED", PUBLISHED_PAYLOAD)]);
    expect(text).toContain("🔔 گزارش تغییرات برنامه غذایی");
    expect(text).toContain("🍽️ برنامه غذایی هفته آینده منتشر شد!");
    expect(text).toContain("شنبه");
    expect(text).toContain("۱۴۰۵/۰۹/۰۸"); // Persian digits
    expect(text).toContain("☀️ ناهار");
    expect(text).toContain("چلو کباب کوبیده");
    expect(text).toContain("سلف مرکزی");
    expect(text).toContain("🔔 وضعیت رزرو: فعال");
    expect(text).toContain("۴۵۰۰۰۰"); // Persian digits price
  });

  it("formats reservation opening and state changes separately", () => {
    const opened = formatNotification([
      event("RESERVATION_OPENED", {
        date: "1405/09/08",
        mealId: 1,
        mealName: "صبحانه",
        dayName: "شنبه",
        toState: "RESERVATION_OPEN",
        mealStateTitle: "فعال",
      }),
    ]);
    expect(opened).toContain("✅ پنجره رزرو باز شد");
    expect(opened).toContain("🌅 صبحانه");

    const changed = formatNotification([
      event("STATE_CHANGED", {
        date: "1405/09/08",
        mealId: 3,
        mealName: "شام",
        dayName: "شنبه",
        fromState: "RESERVATION_OPEN",
        toState: "OUTSIDE_SCHEDULE",
      }),
    ]);
    expect(changed).toContain("🔄 تغییر وضعیت رزرو");
    expect(changed).toContain("RESERVATION_OPEN");
    expect(changed).toContain("OUTSIDE_SCHEDULE");
  });

  it("formats food add/remove/change events", () => {
    const added = formatNotification([
      event("FOOD_ADDED", {
        date: "1405/09/08",
        mealId: 2,
        mealName: "ناهار",
        dayName: "شنبه",
        offerings: [PUBLISHED_PAYLOAD.offerings[0]],
      }),
    ]);
    expect(added).toContain("➕ غذای جدید اضافه شد");

    const removed = formatNotification([
      event("FOOD_REMOVED", {
        date: "1405/09/08",
        mealId: 2,
        mealName: "ناهار",
        dayName: "شنبه",
        offerings: [PUBLISHED_PAYLOAD.offerings[0]],
      }),
    ]);
    expect(removed).toContain("➖ غذایی حذف شد");

    const changed = formatNotification([
      event("FOOD_CHANGED", {
        date: "1405/09/08",
        mealId: 2,
        mealName: "ناهار",
        dayName: "شنبه",
        changes: [
          {
            offering: PUBLISHED_PAYLOAD.offerings[0],
            previous: { ...PUBLISHED_PAYLOAD.offerings[0], price: 400000 },
            fields: [{ field: "price", from: 400000, to: 450000 }],
          },
        ],
      }),
    ]);
    expect(changed).toContain("🔁 تغییر در مشخصات غذا");
    expect(changed).toContain("۴۰۰۰۰۰ → ۴۵۰۰۰۰");
  });

  it("escapes HTML in upstream-provided names", () => {
    const text = formatNotification([
      event("MENU_PUBLISHED", {
        ...PUBLISHED_PAYLOAD,
        offerings: [{ ...PUBLISHED_PAYLOAD.offerings[0], foodName: "غذای <تستی> & ویژه" }],
      }),
    ]);
    expect(text).toContain("&lt;تستی&gt;");
    expect(text).toContain("&amp; ویژه");
    expect(text).not.toContain("<تستی>");
  });

  it("survives a malformed payload without throwing", () => {
    const broken: NotificationEventRecord = {
      ...event("MENU_PUBLISHED", {}),
      payload: "{invalid json",
    };
    expect(() => formatNotification([broken])).not.toThrow();
    expect(formatNotification([broken])).toContain("تغییر نامشخص");
  });
});

describe("buildMessages", () => {
  it("returns a single message for a small batch", () => {
    const messages = buildMessages([event("MENU_PUBLISHED", PUBLISHED_PAYLOAD)]);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.startsWith("🔔")).toBe(true);
  });

  it("splits large batches into multiple Telegram-sized messages", () => {
    const events = Array.from({ length: 60 }, (_, i) =>
      event(
        "MENU_PUBLISHED",
        { ...PUBLISHED_PAYLOAD, date: `1405/09/${String(i + 1).padStart(2, "0")}` },
        `key-${i}`,
      ),
    );
    const messages = buildMessages(events);
    expect(messages.length).toBeGreaterThan(1);
    for (const m of messages) {
      expect(m.length).toBeLessThanOrEqual(4300);
      expect(m.startsWith("🔔")).toBe(true);
    }
    // Every event section survives the split.
    const joined = messages.join("\n");
    const sections = joined.match(/🍽️ برنامه غذایی هفته آینده منتشر شد/g) ?? [];
    expect(sections).toHaveLength(60);
  });
});

describe("TelegramNotifierImpl", () => {
  it("sends aggregated messages to every admin with the reservation button", async () => {
    const client = new FakeTelegramClient();
    const notifier = new TelegramNotifierImpl(client, ["1001", "2002"], "https://self.pgu.ac.ir/#!/Reservation");
    const ids = await notifier.sendEvents([event("MENU_PUBLISHED", PUBLISHED_PAYLOAD)]);

    expect(ids).toHaveLength(2); // one message x two admins
    expect(client.sent).toHaveLength(2);
    expect(client.sent.map((s) => s.chatId)).toEqual(["1001", "2002"]);
    expect(client.sent[0]!.text).toContain("برنامه غذایی هفته آینده منتشر شد");
    expect(client.sent[0]!.replyMarkup).toEqual({
      inline_keyboard: [[{ text: "مشاهده سامانه رزرو غذا", url: "https://self.pgu.ac.ir/#!/Reservation" }]],
    });
  });

  it("does nothing for an empty event batch", async () => {
    const client = new FakeTelegramClient();
    const notifier = new TelegramNotifierImpl(client, ["1001"], "https://x");
    expect(await notifier.sendEvents([])).toEqual([]);
    expect(client.sent).toHaveLength(0);
  });

  it("returns per-recipient outcomes instead of throwing when a delivery fails", async () => {
    const client = new FakeTelegramClient();
    client.nextOk = false;
    const notifier = new TelegramNotifierImpl(client, ["1001"], "https://x");
    // Per-message failure is reported in the outcome; the runner marks the
    // delivery row failed without losing the rest of the batch.
    const outcomes = await notifier.sendEvents([event("MENU_PUBLISHED", PUBLISHED_PAYLOAD)]);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.chatId).toBe("1001");
    expect(outcomes[0]!.results.every((r) => r.ok === false)).toBe(true);
  });

  it("escapes HTML in admin alerts", async () => {
    const client = new FakeTelegramClient();
    const notifier = new TelegramNotifierImpl(client, ["1001"], "https://x");
    await notifier.sendAdminAlert("auth <failed> & expired");
    expect(client.sent[0]!.text).toBe("auth &lt;failed&gt; &amp; expired");
  });
});

describe("HttpTelegramClient", () => {
  it("posts JSON to the Bot API and decodes success", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchFn: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init: init ?? undefined });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 42 } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };
    const client = new HttpTelegramClient("test-token", "https://api.telegram.org", fetchFn);
    const res = await client.sendMessage("1001", "سلام");
    expect(res).toEqual({ ok: true, messageId: 42 });
    expect(calls[0]!.url).toBe("https://api.telegram.org/bottest-token/sendMessage");
    const body = JSON.parse(String(calls[0]!.init?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ chat_id: "1001", text: "سلام", parse_mode: "HTML" });
  });

  it("surfaces API-level failures as ok:false", async () => {
    const fetchFn: typeof fetch = async () =>
      new Response(JSON.stringify({ ok: false, description: "chat not found" }), { status: 400 });
    const client = new HttpTelegramClient("test-token", "https://api.telegram.org", fetchFn);
    const res = await client.sendMessage("1001", "سلام");
    expect(res.ok).toBe(false);
    expect(res.error).toBe("chat not found");
  });

  it("never throws on network errors", async () => {
    const fetchFn: typeof fetch = async () => {
      throw new Error("network down");
    };
    const client = new HttpTelegramClient("test-token", "https://api.telegram.org", fetchFn);
    const res = await client.sendMessage("1001", "سلام");
    expect(res.ok).toBe(false);
    expect(res.error).toContain("network down");
  });
});

describe("MEAL_CONFIG_CHANGED formatting", () => {
  it("formats config changes with Persian labels and from → to values", () => {
    const ev = event("MEAL_CONFIG_CHANGED", {
      date: "1405/09/08",
      mealId: 2,
      mealName: "ناهار",
      dayName: "شنبه",
      mealStateTitle: "فعال",
      configChanges: [
        { field: "canChangeSelf", from: true, to: false },
        { field: "foodCountLimits", from: [], to: [] },
        { field: "foodTypeMenu", from: "الف", to: "ب" },
      ],
    });
    const text = formatNotification([ev]);
    expect(text).toContain("🔧 تغییر در تنظیمات وعده");
    expect(text).toContain("امکان تغییر سلف: بله → خیر");
    expect(text).toContain("محدودیت‌های تعداد: تغییر کرد");
    expect(text).toContain("دسته‌بندی غذا: الف → ب");
  });

  it("formats an opaque maxReserveCount offering change with from → to digits", () => {
    const ev = event("FOOD_CHANGED", {
      date: "1405/09/08",
      mealId: 2,
      mealName: "ناهار",
      dayName: "شنبه",
      mealStateTitle: "فعال",
      changes: [
        {
          offering: {
            foodName: "چلو کباب کوبیده",
            selfName: "سلف مرکزی",
          },
          fields: [{ field: "maxReserveCount", from: 1, to: 4 }],
        },
      ],
    });
    const text = formatNotification([ev]);
    expect(text).toContain("🔁 تغییر در مشخصات غذا");
    expect(text).toContain("چلو کباب کوبیده");
    expect(text).toContain("۱ → ۴");
  });
});

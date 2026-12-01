import { beforeEach, describe, expect, it } from "vitest";
import { Repository } from "../src/db/repository";
import {
  PguAuthError,
  PguAuthMissingError,
  PguClientDisabledError,
  PguRateLimitError,
} from "../src/pgu/client";
import { runMonitor } from "../src/monitor/runner";
import { WeekValidationError } from "../src/pgu/week-validator";
import { ReservationParseError } from "../src/pgu/parser";
import type { AppConfig } from "../src/config";
import {
  env,
  FakeTelegramNotifier,
  makeConfig,
  mixedWeek,
  resetDb,
  stubClientThrowing,
  stubClientWith,
  unpublishedWeek,
  publishedWeek,
  upcomingWeek,
  StubPguClient,
} from "./helpers";

beforeEach(async () => {
  await resetDb();
});

interface RunOverrides {
  client?: StubPguClient;
  telegram?: FakeTelegramNotifier;
  config?: AppConfig;
  now?: Date;
  force?: boolean;
}

async function run(over: RunOverrides = {}) {
  const telegram = over.telegram ?? new FakeTelegramNotifier();
  const client = over.client ?? stubClientWith(publishedWeek);
  const result = await runMonitor({
    db: env.DB,
    client,
    telegram,
    config: over.config ?? makeConfig(),
    now: over.now ?? new Date("2026-11-30T12:00:00.000Z"),
    force: over.force,
  });
  return { result, telegram, client };
}

function repo(): Repository {
  return new Repository(env.DB);
}

describe("runMonitor — gates", () => {
  it("never polls upstream while monitoring is disabled by default", async () => {
    const client = stubClientWith(publishedWeek);
    const telegram = new FakeTelegramNotifier();
    const result = await runMonitor({
      db: env.DB,
      client,
      telegram,
      config: makeConfig({ monitorEnabled: false, pgu: { ...makeConfig().pgu, enabled: false } }),
      now: new Date("2026-11-30T12:00:00.000Z"),
    });
    expect(result).toMatchObject({ status: "disabled", skipped: true });
    expect(client.calls).toBe(0);
    expect(telegram.attempts).toHaveLength(0);
    expect(await repo().getLastMonitorRun()).toBeNull();
    // Lock released after the skipped run.
    expect(await repo().getFlag("active_run_started_at")).toBe("");
  });

  it("honors the /pause flag without touching upstream", async () => {
    await repo().setFlag("monitor_enabled", "false", "2026-11-30T11:00:00.000Z");
    const client = stubClientWith(publishedWeek);
    const telegram = new FakeTelegramNotifier();
    const result = await runMonitor({
      db: env.DB,
      client,
      telegram,
      config: makeConfig(),
      now: new Date("2026-11-30T12:00:00.000Z"),
    });
    expect(result).toMatchObject({ status: "paused", skipped: true });
    expect(client.calls).toBe(0);
    expect(telegram.attempts).toHaveLength(0);
  });

  it("allows a forced manual check even while the schedule gate is off", async () => {
    const { result, client } = await run({
      config: makeConfig({ monitorEnabled: false }),
      force: true,
    });
    expect(result.skipped).toBe(false);
    expect(result.status).toBe("success");
    expect(result.mealsChecked).toBe(21);
    expect(client.calls).toBe(1);
  });

  it("reports a disabled live client distinctly (CLIENT_DISABLED) without alerts", async () => {
    const telegram = new FakeTelegramNotifier();
    const result = await runMonitor({
      db: env.DB,
      client: stubClientThrowing(new PguClientDisabledError()),
      telegram,
      config: makeConfig({ pgu: { ...makeConfig().pgu, enabled: false } }),
      now: new Date("2026-11-30T12:00:00.000Z"),
      force: true,
    });
    expect(result).toMatchObject({ status: "disabled", errorCode: "CLIENT_DISABLED" });
    expect(telegram.alerts).toHaveLength(0);
  });

  it("prevents overlapping runs via the persisted lock", async () => {
    const now = new Date("2026-11-30T12:00:00.000Z");
    await repo().setFlag("active_run_started_at", now.toISOString(), now.toISOString());
    const client = stubClientWith(publishedWeek);
    const telegram = new FakeTelegramNotifier();
    const blocked = await runMonitor({
      db: env.DB,
      client,
      telegram,
      config: makeConfig(),
      now,
    });
    expect(blocked).toMatchObject({ status: "overlapping", skipped: true, errorCode: "OVERLAP" });
    expect(client.calls).toBe(0);

    // A stale lock (older than lockMinutes) does not block.
    const stale = new Date(now.getTime() - 11 * 60_000);
    await repo().setFlag("active_run_started_at", stale.toISOString(), stale.toISOString());
    const allowed = await runMonitor({
      db: env.DB,
      client,
      telegram,
      config: makeConfig(),
      now,
    });
    expect(allowed.skipped).toBe(false);
    expect(allowed.status).toBe("success");
    expect(client.calls).toBe(1);
  });
});

describe("runMonitor — baseline and publication", () => {
  it("establishes the first baseline without any notification", async () => {
    const { result, telegram } = await run({ client: stubClientWith(publishedWeek) });
    expect(result).toMatchObject({ status: "success", mealsChecked: 21, eventsGenerated: 0 });
    expect(telegram.attempts).toHaveLength(0);
    expect(telegram.alerts).toHaveLength(0);

    const r = repo();
    expect(await r.getMealSnapshots("week:1405/09/08")).toHaveLength(21);
    expect(await r.getLatestWeek()).toMatchObject({
      week_key: "week:1405/09/08",
      publication_status: "PUBLISHED",
    });
    expect(await r.getNotificationEvent("anything")).toBeNull();
    // Food offerings persisted for a published lunch.
    expect((await r.getFoodOfferings("1405/09/08", 2)).length).toBe(10);
  });

  it("detects weekly menu publication and notifies exactly once", async () => {
    // Run 1: unpublished week — baseline, silent.
    const first = await run({ client: stubClientWith(unpublishedWeek) });
    expect(first.result.eventsGenerated).toBe(0);
    expect(first.telegram.attempts).toHaveLength(0);

    // Run 2: the university publishes — notify.
    const second = await run({ client: stubClientWith(publishedWeek) });
    expect(second.result.status).toBe("success");
    expect(second.result.eventsGenerated).toBe(21);
    expect(second.result.eventsDelivered).toBe(21);
    expect(second.telegram.attempts).toHaveLength(1);
    expect(second.telegram.attempts[0]!.events).toHaveLength(21);
    expect(second.telegram.attempts[0]!.events.every((e) => e.event_type === "MENU_PUBLISHED")).toBe(true);

    const message = second.telegram.texts[0]!.join("\n");
    expect(message).toContain("🍽️ برنامه غذایی هفته آینده منتشر شد!");
    expect(message).toContain("چلو کباب کوبیده");
    expect(message).toContain("☀️ ناهار");

    // All events persisted as delivered; snapshot advanced.
    const r = repo();
    const events = await env.DB.prepare(
      `SELECT delivery_status, COUNT(*) AS n FROM notification_events GROUP BY delivery_status`,
    ).all<{ delivery_status: string; n: number }>();
    expect(events.results).toEqual([{ delivery_status: "delivered", n: 21 }]);

    // Run 3: no change, no duplicate messages.
    const third = await run({ client: stubClientWith(publishedWeek) });
    expect(third.result.eventsGenerated).toBe(0);
    expect(third.telegram.attempts).toHaveLength(0);
    expect(await r.getMealSnapshots("week:1405/09/08")).toHaveLength(21);
  });

  it("notifies only the partially published meals", async () => {
    await run({ client: stubClientWith(unpublishedWeek) });
    const { result, telegram } = await run({ client: stubClientWith(mixedWeek) });

    expect(result.eventsGenerated).toBe(2);
    expect(result.eventsDelivered).toBe(2);
    const events = telegram.attempts[0]!.events;
    expect(events.map((e) => `${e.date}|${e.meal_id}`)).toEqual(["1405/09/08|2", "1405/09/09|3"]);
    expect(events.every((e) => e.event_type === "MENU_PUBLISHED")).toBe(true);

    const week = await repo().getLatestWeek();
    expect(week!.publication_status).toBe("PARTIALLY_PUBLISHED");

    // The remaining 19 unpublished meals are baselined silently.
    const withMenu = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM meal_snapshots WHERE has_published_menu = 1`,
    ).first<{ n: number }>();
    expect(withMenu!.n).toBe(2);
  });

  it("detects newly added food on a subsequent poll", async () => {
    await run({ client: stubClientWith(publishedWeek) });
    const mutated = structuredClone(publishedWeek);
    mutated[0]!.Meals.find((m) => m.MealId === 2)!.FoodMenu.push({
      FoodId: 599,
      FoodName: "پیتزا مخصوص",
      PictureUrl: [],
      FoodType: 1,
      Compounds: "",
      FoodState: 0,
      SelfMenu: [
        {
          SelfId: 1,
          SelfName: "سلف مرکزی",
          Price: 500000,
          Yarane: 150000,
          ShowPrice: 350000,
          MaxReserveCount: 1,
          HasDailySale: false,
        },
      ],
    });
    const { result, telegram } = await run({ client: stubClientWith(mutated) });
    expect(result.eventsGenerated).toBe(1);
    const ev = telegram.attempts[0]!.events[0]!;
    expect(ev.event_type).toBe("FOOD_ADDED");
    expect(ev.payload).toContain("پیتزا مخصوص");
  });

  it("detects removed food and price changes on subsequent polls", async () => {
    await run({ client: stubClientWith(publishedWeek) });

    const removed = structuredClone(publishedWeek);
    removed[0]!.Meals.find((m) => m.MealId === 2)!.FoodMenu.splice(0, 1);
    const r1 = await run({ client: stubClientWith(removed) });
    expect(r1.result.eventsGenerated).toBe(1);
    expect(r1.telegram.attempts[0]!.events[0]!.event_type).toBe("FOOD_REMOVED");

    const repriced = structuredClone(removed);
    const lunch = repriced[0]!.Meals.find((m) => m.MealId === 2)!;
    // Restore the removed food, and change a price in the same cycle.
    lunch.FoodMenu.unshift({
      FoodId: 501,
      FoodName: "چلو کباب کوبیده",
      PictureUrl: [],
      FoodType: 1,
      Compounds: "",
      FoodState: 0,
      SelfMenu: [
        {
          SelfId: 1,
          SelfName: "سلف مرکزی",
          Price: 475000,
          Yarane: 150000,
          ShowPrice: 325000,
          MaxReserveCount: 1,
          HasDailySale: false,
        },
        {
          SelfId: 2,
          SelfName: "سلف خوابگاه",
          Price: 405000,
          Yarane: 150000,
          ShowPrice: 255000,
          MaxReserveCount: 1,
          HasDailySale: false,
        },
      ],
    });
    const r2 = await run({ client: stubClientWith(repriced) });
    expect(r2.result.eventsGenerated).toBe(1);
    expect(r2.telegram.attempts[0]!.events[0]!.event_type).toBe("FOOD_ADDED");
  });
});

describe("runMonitor — repeated polling without changes", () => {
  it("produces zero events and zero messages across repeated identical polls", async () => {
    await run({ client: stubClientWith(publishedWeek) });
    for (let i = 0; i < 3; i++) {
      const { result, telegram } = await run({ client: stubClientWith(publishedWeek) });
      expect(result.status).toBe("success");
      expect(result.eventsGenerated).toBe(0);
      expect(result.eventsDelivered).toBe(0);
      expect(telegram.attempts).toHaveLength(0);
    }
    const count = await env.DB.prepare(`SELECT COUNT(*) AS n FROM notification_events`).first<{
      n: number;
    }>();
    expect(count!.n).toBe(0);
  });
});

describe("runMonitor — authentication safety", () => {
  it("treats auth failure as an error, never as an empty menu, and preserves snapshots", async () => {
    // 1. Valid baseline.
    await run({ client: stubClientWith(unpublishedWeek) });
    const r = repo();
    const before = await r.getMealSnapshot("week:1405/09/08", "1405/09/08", 1);
    const weekBefore = await r.getLatestWeek();

    // 2. Auth failure on the next poll.
    const telegram = new FakeTelegramNotifier();
    const result = await runMonitor({
      db: env.DB,
      client: stubClientThrowing(new PguAuthError(401)),
      telegram,
      config: makeConfig(),
      now: new Date("2026-11-30T12:05:00.000Z"),
    });
    expect(result).toMatchObject({ status: "auth_error", errorCode: "AUTH_401" });

    // Snapshot and week untouched.
    const after = await r.getMealSnapshot("week:1405/09/08", "1405/09/08", 1);
    expect(after!.content_hash).toBe(before!.content_hash);
    expect(after!.normalized_snapshot).toBe(before!.normalized_snapshot);
    expect(await r.getLatestWeek()).toEqual(weekBefore);

    // No menu events, but the admin is alerted (sanitized — no cookies/tokens).
    const events = await env.DB.prepare(`SELECT COUNT(*) AS n FROM notification_events`).first<{
      n: number;
    }>();
    expect(events!.n).toBe(0);
    expect(telegram.alerts).toHaveLength(1);
    expect(telegram.alerts[0]).toContain("PGU_AUTH_401");
    expect(telegram.alerts[0]).not.toContain("Cookie");
    expect(telegram.alerts[0]).not.toContain("X-XSRF");

    // Run recorded with the error code.
    expect(await r.getLastMonitorRun()).toMatchObject({ status: "auth_error", error_code: "AUTH_401" });
  });

  it("throttles repeated auth alerts within the throttle window", async () => {
    const telegram = new FakeTelegramNotifier();
    const config = makeConfig();
    const t1 = new Date("2026-11-30T12:00:00.000Z");
    const t2 = new Date("2026-11-30T12:10:00.000Z");
    const t3 = new Date("2026-11-30T19:00:00.000Z"); // beyond 6h

    await runMonitor({
      db: env.DB,
      client: stubClientThrowing(new PguAuthError(401)),
      telegram,
      config,
      now: t1,
    });
    await runMonitor({
      db: env.DB,
      client: stubClientThrowing(new PguAuthError(401)),
      telegram,
      config,
      now: t2,
    });
    expect(telegram.alerts).toHaveLength(1);

    await runMonitor({
      db: env.DB,
      client: stubClientThrowing(new PguAuthError(401)),
      telegram,
      config,
      now: t3,
    });
    expect(telegram.alerts).toHaveLength(2);
  });

  it("reports missing credentials without treating them as data problems", async () => {
    const telegram = new FakeTelegramNotifier();
    const result = await runMonitor({
      db: env.DB,
      client: stubClientThrowing(new PguAuthMissingError()),
      telegram,
      config: makeConfig(),
      now: new Date("2026-11-30T12:00:00.000Z"),
    });
    expect(result).toMatchObject({ status: "auth_missing", errorCode: "AUTH_MISSING" });
    expect(telegram.alerts[0]).toContain("PGU_AUTH_MISSING");
    expect(await repo().getLastMonitorRun()).toMatchObject({ status: "auth_missing" });
  });

  it("records rate limiting without an auth alert", async () => {
    const telegram = new FakeTelegramNotifier();
    const result = await runMonitor({
      db: env.DB,
      client: stubClientThrowing(new PguRateLimitError(300)),
      telegram,
      config: makeConfig(),
      now: new Date("2026-11-30T12:00:00.000Z"),
    });
    expect(result).toMatchObject({ status: "rate_limited", errorCode: "RATE_LIMITED" });
    expect(telegram.alerts).toHaveLength(0);
  });
});

describe("runMonitor — delivery reliability", () => {
  it("marks failed deliveries and retries them on the next run without duplicates", async () => {
    // Baseline (unpublished) then publication with Telegram DOWN.
    await run({ client: stubClientWith(unpublishedWeek) });
    const failingTelegram = new FakeTelegramNotifier();
    failingTelegram.failEvents = true;
    const failed = await runMonitor({
      db: env.DB,
      client: stubClientWith(publishedWeek),
      telegram: failingTelegram,
      config: makeConfig(),
      now: new Date("2026-11-30T12:05:00.000Z"),
    });
    expect(failed.eventsGenerated).toBe(21);
    expect(failed.eventsDelivered).toBe(0);
    const failedRows = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM notification_events WHERE delivery_status = 'failed'`,
    ).first<{ n: number }>();
    expect(failedRows!.n).toBe(21);

    // Next run: Telegram healthy. The snapshot already advanced, so no NEW
    // events are generated — but the 21 failed ones are retried exactly once.
    const healthyTelegram = new FakeTelegramNotifier();
    const retried = await runMonitor({
      db: env.DB,
      client: stubClientWith(publishedWeek),
      telegram: healthyTelegram,
      config: makeConfig(),
      now: new Date("2026-11-30T12:10:00.000Z"),
    });
    expect(retried.eventsGenerated).toBe(0);
    expect(retried.eventsDelivered).toBe(21);
    expect(healthyTelegram.attempts).toHaveLength(1);
    expect(healthyTelegram.attempts[0]!.events).toHaveLength(21);

    const deliveredRows = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM notification_events WHERE delivery_status = 'delivered'`,
    ).first<{ n: number }>();
    const totalRows = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM notification_events`,
    ).first<{ n: number }>();
    expect(deliveredRows!.n).toBe(21);
    expect(totalRows!.n).toBe(21); // no duplicate rows

    // A further run retries nothing.
    const third = new FakeTelegramNotifier();
    const again = await runMonitor({
      db: env.DB,
      client: stubClientWith(publishedWeek),
      telegram: third,
      config: makeConfig(),
      now: new Date("2026-11-30T12:15:00.000Z"),
    });
    expect(again.eventsDelivered).toBe(0);
    expect(third.attempts).toHaveLength(0);
  });

  it("keeps retry delivery failures non-fatal to the monitoring cycle", async () => {
    await run({ client: stubClientWith(unpublishedWeek) });
    // Publication attempt fails (Telegram down).
    const down = new FakeTelegramNotifier();
    down.failEvents = true;
    await runMonitor({
      db: env.DB,
      client: stubClientWith(publishedWeek),
      telegram: down,
      config: makeConfig(),
      now: new Date("2026-11-30T12:05:00.000Z"),
    });

    // Even if the retry also fails AND upstream then errors, the cycle completes.
    const stillDown = new FakeTelegramNotifier();
    stillDown.failEvents = true;
    const result = await runMonitor({
      db: env.DB,
      client: stubClientThrowing(new PguAuthError(403)),
      telegram: stillDown,
      config: makeConfig(),
      now: new Date("2026-11-30T12:10:00.000Z"),
    });
    expect(result.status).toBe("auth_error");
    expect(result.errorCode).toBe("AUTH_403");
    const failedRows = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM notification_events WHERE delivery_status = 'failed'`,
    ).first<{ n: number }>();
    expect(failedRows!.n).toBe(21);
    // Lock released so the next cycle can run.
    expect(await repo().getFlag("active_run_started_at")).toBe("");
  });
});

describe("runMonitor — per-recipient delivery", () => {
  it("delivers per recipient: a failing chat blocks nobody and is retried alone", async () => {
    const twoChats = makeConfig({
      telegram: { ...makeConfig().telegram, adminChatIds: ["1001", "1002"] },
    });
    await run({ client: stubClientWith(unpublishedWeek), config: twoChats });

    // One recipient is down: partial delivery.
    const first = new FakeTelegramNotifier();
    first.failChats.add("1002");
    const r1 = await runMonitor({
      db: env.DB,
      client: stubClientWith(publishedWeek),
      telegram: first,
      config: twoChats,
      now: new Date("2026-11-30T12:05:00.000Z"),
    });
    expect(r1.eventsGenerated).toBe(21);
    expect(r1.eventsDelivered).toBe(0); // not every recipient has it yet

    const byChat = await env.DB.prepare(
      `SELECT chat_id, status, COUNT(*) AS n FROM notification_deliveries
        GROUP BY chat_id, status ORDER BY chat_id, status`,
    ).all<{ chat_id: string; status: string; n: number }>();
    expect(byChat.results).toEqual([
      { chat_id: "1001", status: "delivered", n: 21 },
      { chat_id: "1002", status: "failed", n: 21 },
    ]);
    const aggr = await env.DB.prepare(
      `SELECT delivery_status, COUNT(*) AS n FROM notification_events GROUP BY delivery_status`,
    ).all<{ delivery_status: string; n: number }>();
    expect(aggr.results).toEqual([{ delivery_status: "failed", n: 21 }]);

    // Next cycle: retry goes ONLY to the recipient that failed.
    const second = new FakeTelegramNotifier();
    const r2 = await runMonitor({
      db: env.DB,
      client: stubClientWith(publishedWeek),
      telegram: second,
      config: twoChats,
      now: new Date("2026-11-30T12:10:00.000Z"),
    });
    expect(r2.eventsGenerated).toBe(0); // snapshots already advanced
    expect(r2.eventsDelivered).toBe(21);
    expect(second.attempts).toHaveLength(1);
    expect(second.attempts[0]!.chatIds).toEqual(["1002"]); // 1001 NOT re-sent
    expect(second.attempts[0]!.events).toHaveLength(21);

    // Exactly 21 events, every delivery row delivered, no duplicates.
    const events = await env.DB.prepare(`SELECT COUNT(*) AS n FROM notification_events`).first<{ n: number }>();
    expect(events!.n).toBe(21);
    const rows = await env.DB.prepare(
      `SELECT status, COUNT(*) AS n FROM notification_deliveries GROUP BY status`,
    ).all<{ status: string; n: number }>();
    expect(rows.results).toEqual([{ status: "delivered", n: 42 }]);
    const finalAggr = await env.DB.prepare(
      `SELECT delivery_status, COUNT(*) AS n FROM notification_events GROUP BY delivery_status`,
    ).all<{ delivery_status: string; n: number }>();
    expect(finalAggr.results).toEqual([{ delivery_status: "delivered", n: 21 }]);
  });

  it("lets exactly one of two simultaneous runs acquire the lock", async () => {
    await run({ client: stubClientWith(unpublishedWeek) });

    const [a, b] = await Promise.all([
      runMonitor({
        db: env.DB,
        client: stubClientWith(publishedWeek),
        telegram: new FakeTelegramNotifier(),
        config: makeConfig(),
        now: new Date("2026-11-30T12:05:00.000Z"),
      }),
      runMonitor({
        db: env.DB,
        client: stubClientWith(publishedWeek),
        telegram: new FakeTelegramNotifier(),
        config: makeConfig(),
        now: new Date("2026-11-30T12:05:00.000Z"),
      }),
    ]);

    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual(["overlapping", "success"]);
    const winner = a.status === "success" ? a : b;
    const loser = a.status === "success" ? b : a;
    expect(loser.errorCode).toBe("OVERLAP");
    expect(winner.eventsGenerated).toBe(21);
    // Winner released the lock for subsequent cycles.
    expect(await repo().getFlag("active_run_started_at")).toBe("");

    // An expired lock is reclaimed by the next run.
    await repo().setFlag("active_run_started_at", "2026-11-30T11:00:00.000Z", "2026-11-30T11:00:00.000Z");
    const next = await runMonitor({
      db: env.DB,
      client: stubClientWith(publishedWeek),
      telegram: new FakeTelegramNotifier(),
      config: makeConfig(),
      now: new Date("2026-11-30T12:20:00.000Z"),
    });
    expect(next.status).toBe("success");
  });

  it("recovers notifications after failed deliveries and crashed runs", async () => {
    await run({ client: stubClientWith(unpublishedWeek) });

    // 1) Telegram outage: every delivery fails, nothing is lost.
    const down = new FakeTelegramNotifier();
    down.failEvents = true;
    const failed = await runMonitor({
      db: env.DB,
      client: stubClientWith(publishedWeek),
      telegram: down,
      config: makeConfig(),
      now: new Date("2026-11-30T12:05:00.000Z"),
    });
    expect(failed.eventsGenerated).toBe(21);
    expect(failed.eventsDelivered).toBe(0);
    const failedCount = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM notification_events WHERE delivery_status = 'failed'`,
    ).first<{ n: number }>();
    expect(failedCount!.n).toBe(21);

    // 2) Healthy cycle: the failed rows are retried exactly once.
    const healthy = new FakeTelegramNotifier();
    const recovered = await runMonitor({
      db: env.DB,
      client: stubClientWith(publishedWeek),
      telegram: healthy,
      config: makeConfig(),
      now: new Date("2026-11-30T12:10:00.000Z"),
    });
    expect(recovered.eventsGenerated).toBe(0);
    expect(recovered.eventsDelivered).toBe(21);
    expect(healthy.attempts).toHaveLength(1);
    expect(healthy.attempts[0]!.events).toHaveLength(21);

    // 3) Simulate a crash that abandoned PENDING rows (never attempted, stale).
    await env.DB.prepare(
      `UPDATE notification_deliveries SET status = 'pending', updated_at = '2026-11-30T11:30:00.000Z'`,
    ).run();
    await env.DB.prepare(
      `UPDATE notification_events SET delivery_status = 'pending', delivered_at = NULL`,
    ).run();

    // 4) Stale pending rows are recovered (crash recovery path).
    const after = new FakeTelegramNotifier();
    const crashRecovered = await runMonitor({
      db: env.DB,
      client: stubClientWith(publishedWeek),
      telegram: after,
      config: makeConfig(),
      now: new Date("2026-11-30T12:20:00.000Z"),
    });
    expect(crashRecovered.eventsGenerated).toBe(0);
    expect(crashRecovered.eventsDelivered).toBe(21);
    expect(after.attempts).toHaveLength(1);
    expect(after.attempts[0]!.events).toHaveLength(21);

    // 5) A further cycle retries nothing.
    const quiet = new FakeTelegramNotifier();
    const done = await runMonitor({
      db: env.DB,
      client: stubClientWith(publishedWeek),
      telegram: quiet,
      config: makeConfig(),
      now: new Date("2026-11-30T12:25:00.000Z"),
    });
    expect(done.eventsDelivered).toBe(0);
    expect(quiet.attempts).toHaveLength(0);

    // Final state: 21 events, all delivered exactly once.
    const events = await env.DB.prepare(`SELECT COUNT(*) AS n FROM notification_events`).first<{ n: number }>();
    expect(events!.n).toBe(21);
    const delivered = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM notification_events WHERE delivery_status = 'delivered'`,
    ).first<{ n: number }>();
    expect(delivered!.n).toBe(21);
  });
});

describe("runMonitor — window validation and week rollover", () => {
  it("records a sanitized WEEK_VALIDATION error and preserves the snapshot", async () => {
    const baseline = await run({ client: stubClientWith(unpublishedWeek) });
    expect(baseline.result.status).toBe("success");
    const snapshotsBefore = await repo().getMealSnapshots("week:1405/09/08");
    expect(snapshotsBefore).toHaveLength(21);

    // The live client rejects the response window (sanitized reason only).
    const invalid = new StubPguClient(() => {
      throw new WeekValidationError("first-date-mismatch");
    });
    const telegram = new FakeTelegramNotifier();
    const result = await runMonitor({
      db: env.DB,
      client: invalid,
      telegram,
      config: makeConfig(),
      now: new Date("2026-11-30T12:05:00.000Z"),
    });

    expect(result).toMatchObject({
      status: "data_error",
      errorCode: "WEEK_VALIDATION",
      skipped: false,
      eventsGenerated: 0,
      eventsDelivered: 0,
    });
    // Snapshot preserved, no publication notifications, no auth alerts.
    expect(await repo().getMealSnapshots("week:1405/09/08")).toHaveLength(21);
    expect(telegram.attempts).toHaveLength(0);
    expect(telegram.alerts).toHaveLength(0);
    const events = await env.DB.prepare(`SELECT COUNT(*) AS n FROM notification_events`).first<{ n: number }>();
    expect(events!.n).toBe(0);
    // Lock released; the run row records the sanitized error code.
    expect(await repo().getFlag("active_run_started_at")).toBe("");
    expect(await repo().getLastMonitorRun()).toMatchObject({
      status: "data_error",
      error_code: "WEEK_VALIDATION",
    });
  });

  it("switches monitoring to the new week window after a rollover", async () => {
    // Week A (1405/09/08–14): baseline, then full publication.
    await run({ client: stubClientWith(unpublishedWeek) });
    const published = await run({ client: stubClientWith(publishedWeek) });
    expect(published.result.eventsGenerated).toBe(21);
    expect(published.telegram.attempts).toHaveLength(1);

    // Rollover: upstream now serves the FOLLOWING window (1405/09/14–20).
    // The new week is a fresh baseline — no duplicate alerts for its meals.
    const rolled = await run({ client: stubClientWith(upcomingWeek) });
    expect(rolled.result.status).toBe("success");
    expect(rolled.result.eventsGenerated).toBe(0);
    expect(rolled.telegram.attempts).toHaveLength(0);

    // Both windows are tracked independently.
    const weeks = await env.DB.prepare(`SELECT COUNT(*) AS n FROM monitor_weeks`).first<{ n: number }>();
    expect(weeks!.n).toBe(2);
    expect(await repo().getMealSnapshots("week:1405/09/14")).toHaveLength(21);
    expect(await repo().getMealSnapshots("week:1405/09/08")).toHaveLength(21);

    // Re-polling the new window generates nothing further.
    const again = await run({ client: stubClientWith(upcomingWeek) });
    expect(again.result.eventsGenerated).toBe(0);
    expect(again.telegram.attempts).toHaveLength(0);
  });
});

describe("runMonitor — strict parser failures preserve state", () => {
  it("records PARSE_ERROR without overwriting the snapshot or notifying", async () => {
    const baseline = await run({ client: stubClientWith(unpublishedWeek) });
    expect(baseline.result.status).toBe("success");
    const before = await repo().getMealSnapshots("week:1405/09/08");
    expect(before).toHaveLength(21);

    // A malformed upstream payload is rejected by the strict parser.
    const malformed = new StubPguClient(() => {
      throw new ReservationParseError("FoodMenu is not an array (day[0].Meals[0])");
    });
    const telegram = new FakeTelegramNotifier();
    const result = await runMonitor({
      db: env.DB,
      client: malformed,
      telegram,
      config: makeConfig(),
      now: new Date("2026-11-30T12:05:00.000Z"),
    });

    expect(result).toMatchObject({
      status: "data_error",
      errorCode: "PARSE_ERROR",
      skipped: false,
      eventsGenerated: 0,
      eventsDelivered: 0,
    });
    // Snapshot preserved; no publication events; no alerts.
    expect(await repo().getMealSnapshots("week:1405/09/08")).toHaveLength(21);
    expect(telegram.attempts).toHaveLength(0);
    expect(telegram.alerts).toHaveLength(0);
    const events = await env.DB.prepare(`SELECT COUNT(*) AS n FROM notification_events`).first<{ n: number }>();
    expect(events!.n).toBe(0);
    expect(await repo().getFlag("active_run_started_at")).toBe("");
    expect(await repo().getLastMonitorRun()).toMatchObject({
      status: "data_error",
      error_code: "PARSE_ERROR",
    });
  });
});

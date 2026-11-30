import { beforeEach, describe, expect, it } from "vitest";
import migration0001 from "../src/db/migrations/0001_init.sql?raw";
import migration0002 from "../src/db/migrations/0002_notification_deliveries.sql?raw";
import migration0003 from "../src/db/migrations/0003_revision_and_offering_fields.sql?raw";
import { Repository } from "../src/db/repository";
import { SCHEMA_SQL, applyMigrations, applySqlScript } from "../src/db/schema";
import type { NormalizedFoodOffering } from "../src/pgu/types";
import { env, resetDb } from "./helpers";

beforeEach(async () => {
  await resetDb();
});

describe("schema and migrations", () => {
  it("applies idempotently", async () => {
    await applyMigrations(env.DB);
    await applyMigrations(env.DB);
    const res = await env.DB.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
    ).all<{ name: string }>();
    const tables = res.results.map((r) => r.name).filter((n) => !n.startsWith("_cf_"));
    expect(tables).toEqual([
      "food_offerings",
      "meal_snapshots",
      "monitor_flags",
      "monitor_runs",
      "monitor_weeks",
      "notification_deliveries",
      "notification_events",
    ]);
  });

  it("the committed migrations produce the same schema as SCHEMA_SQL", async () => {
    // Build from the raw migration files on a clean slate (ALTER-based
    // migrations are one-shot under `wrangler d1 migrations apply`, so they
    // only run against fresh tables here).
    for (const table of APP_TABLES) {
      await env.DB.prepare(`DROP TABLE IF EXISTS ${table}`).run();
    }
    await applySqlScript(env.DB, migration0001);
    await applySqlScript(env.DB, migration0002);
    await applySqlScript(env.DB, migration0003);
    const migrated = await schemaSnapshot();

    // Rebuild from SCHEMA_SQL alone: same tables, same columns, same indexes.
    // Column ORDER may differ (ALTER TABLE appends), so columns are compared
    // as sorted name sets per table.
    for (const table of APP_TABLES) {
      await env.DB.prepare(`DROP TABLE IF EXISTS ${table}`).run();
    }
    await applySqlScript(env.DB, SCHEMA_SQL);
    const canonical = await schemaSnapshot();

    expect(canonical).toEqual(migrated);
    for (const table of APP_TABLES) {
      expect(canonical[table]).toBeDefined();
    }
    // And SCHEMA_SQL itself stays idempotent.
    const beforeRepeat = await objectNames();
    await applySqlScript(env.DB, SCHEMA_SQL);
    expect(await objectNames()).toEqual(beforeRepeat);
  });

  it("stores no personal-data columns anywhere", async () => {
    const tables = [
      "monitor_weeks",
      "meal_snapshots",
      "food_offerings",
      "notification_events",
      "notification_deliveries",
      "monitor_runs",
      "monitor_flags",
    ];
    const forbidden = /last_reserved|reserve_id|device_id|student|cookie|xsrf|token/i;
    for (const table of tables) {
      const cols = await env.DB.prepare(`SELECT name FROM pragma_table_info(?)`).bind(table).all<{
        name: string;
      }>();
      for (const col of cols.results) {
        expect(`${table}.${col.name}`).not.toMatch(forbidden);
      }
    }
  });
});

describe("Repository — weeks", () => {
  it("upserts a week and preserves first_seen_at on conflict", async () => {
    const repo = new Repository(env.DB);
    await repo.upsertWeek({
      weekKey: "week:1405/09/08",
      startDate: "1405/09/08",
      endDate: "1405/09/14",
      firstSeenAt: "2026-11-30T10:00:00.000Z",
      lastCheckedAt: "2026-11-30T10:00:00.000Z",
      publicationStatus: "UNPUBLISHED",
    });
    await repo.upsertWeek({
      weekKey: "week:1405/09/08",
      startDate: "1405/09/08",
      endDate: "1405/09/14",
      firstSeenAt: "2026-11-30T11:00:00.000Z",
      lastCheckedAt: "2026-11-30T11:00:00.000Z",
      publicationStatus: "PUBLISHED",
    });
    const week = await repo.getWeek("week:1405/09/08");
    expect(week).not.toBeNull();
    expect(week!.first_seen_at).toBe("2026-11-30T10:00:00.000Z");
    expect(week!.last_checked_at).toBe("2026-11-30T11:00:00.000Z");
    expect(week!.publication_status).toBe("PUBLISHED");
    expect(await repo.getLatestWeek()).toMatchObject({ week_key: "week:1405/09/08" });
    expect(await repo.getWeek("week:nope")).toBeNull();
  });
});

describe("Repository — meal snapshots", () => {
  it("upserts snapshots keyed by (week, date, meal) without duplicates", async () => {
    const repo = new Repository(env.DB);
    const snap = {
      weekKey: "week:1405/09/08",
      date: "1405/09/08",
      mealId: 2,
      mealState: 5,
      mealStateTitle: "برنامه رزرو تعریف نشده است",
      hasPublishedMenu: false,
      normalizedSnapshot: "{}",
      contentHash: "aaaa",
      lastUpdatedAt: "2026-11-30T10:00:00.000Z",
    };
    await repo.upsertMealSnapshot(snap);
    await repo.upsertMealSnapshot({ ...snap, contentHash: "bbbb", lastUpdatedAt: "2026-11-30T11:00:00.000Z" });
    const all = await repo.getMealSnapshots("week:1405/09/08");
    expect(all).toHaveLength(1);
    expect(all[0]!.content_hash).toBe("bbbb");
    const one = await repo.getMealSnapshot("week:1405/09/08", "1405/09/08", 2);
    expect(one).not.toBeNull();
    expect(await repo.getMealSnapshot("week:1405/09/08", "1405/09/08", 3)).toBeNull();
  });
});

describe("Repository — food offerings", () => {
  const offering = (over: Partial<NormalizedFoodOffering> = {}): NormalizedFoodOffering => ({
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
    compounds: "",
    pictureUrl: [],
    maxReserveCount: 1,
    ...over,
  });

  it("replaces all offerings for a meal atomically", async () => {
    const repo = new Repository(env.DB);
    const t = "2026-11-30T10:00:00.000Z";
    await repo.replaceFoodOfferingsForMeal(
      "1405/09/08",
      2,
      [offering(), offering({ selfId: 2, selfName: "سلف خوابگاه" }), offering({ foodId: 502 })],
      t,
    );
    expect(await repo.getFoodOfferings("1405/09/08", 2)).toHaveLength(3);

    // Replacement with a smaller set removes stale rows.
    await repo.replaceFoodOfferingsForMeal("1405/09/08", 2, [offering({ price: 460000 })], t);
    const remaining = await repo.getFoodOfferings("1405/09/08", 2);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toMatchObject({ foodId: 501, selfId: 1, price: 460000, hasDailySale: false });

    // Empty replacement clears the meal entirely.
    await repo.replaceFoodOfferingsForMeal("1405/09/08", 2, [], t);
    expect(await repo.getFoodOfferings("1405/09/08", 2)).toHaveLength(0);
  });

  it("restores booleans when reading offerings", async () => {
    const repo = new Repository(env.DB);
    await repo.replaceFoodOfferingsForMeal(
      "1405/09/08",
      2,
      [offering({ hasDailySale: true })],
      "2026-11-30T10:00:00.000Z",
    );
    const [row] = await repo.getFoodOfferings("1405/09/08", 2);
    expect(row!.hasDailySale).toBe(true);
  });
});

describe("Repository — notification events", () => {
  const ev = (key: string, status = "pending") => ({
    eventKey: key,
    eventType: "MENU_PUBLISHED",
    date: "1405/09/08",
    mealId: 2,
    payload: "{}",
    createdAt: "2026-11-30T10:00:00.000Z",
    deliveryStatus: status,
  });

  it("enforces unique event keys (ON CONFLICT DO NOTHING)", async () => {
    const repo = new Repository(env.DB);
    expect(await repo.insertNotificationEvent(ev("k1"))).toBe(true);
    expect(await repo.insertNotificationEvent(ev("k1"))).toBe(false);
    expect(await repo.getNotificationEvent("k1")).not.toBeNull();
    expect(await repo.getNotificationEvent("k2")).toBeNull();
  });

  it("records delivery status transitions", async () => {
    const repo = new Repository(env.DB);
    await repo.insertNotificationEvent(ev("k1"));
    await repo.markNotificationDelivered("k1", "2026-11-30T10:01:00.000Z", "delivered");
    const row = await repo.getNotificationEvent("k1");
    expect(row).toMatchObject({ delivery_status: "delivered", delivered_at: "2026-11-30T10:01:00.000Z" });
  });

  it("returns failed or stale-pending deliveries for current admins, never delivered", async () => {
    const repo = new Repository(env.DB);
    const staleBefore = "2026-11-30T11:50:00.000Z";

    const seed = async (
      key: string,
      rowStatus: "pending" | "delivered" | "failed",
      rowUpdatedAt: string,
      chatId = "1001",
    ) => {
      await repo.insertNotificationEvent(ev(key, rowStatus === "delivered" ? "delivered" : "pending"));
      await repo.insertDeliveryRows(key, [chatId], rowUpdatedAt);
      if (rowStatus !== "pending") {
        await repo.markDeliveryRow(key, chatId, rowStatus, rowUpdatedAt, 7);
      }
    };

    await seed("failed-1", "failed", "2026-11-30T11:40:00.000Z");
    await seed("delivered-1", "delivered", "2026-11-30T11:40:00.000Z");
    await seed("stale-pending", "pending", "2026-11-30T10:00:00.000Z");
    await seed("fresh-pending", "pending", "2026-11-30T11:59:00.000Z");
    await seed("other-chat", "failed", "2026-11-30T11:40:00.000Z", "9999");

    const retryable = await repo.getRetryableDeliveryRows(staleBefore, ["1001"]);
    const keys = retryable.map((r) => r.event_key);
    expect(keys).toContain("failed-1");
    expect(keys).toContain("stale-pending");
    expect(keys).not.toContain("delivered-1");
    expect(keys).not.toContain("fresh-pending");
    expect(keys).not.toContain("other-chat"); // recipient no longer in the admin set
    expect(retryable.find((r) => r.event_key === "failed-1")).toMatchObject({ chat_id: "1001", status: "failed" });
    expect(retryable.find((r) => r.event_key === "failed-1")?.payload).toBe("{}");
  });

  it("marks delivery rows and reads them per event", async () => {
    const repo = new Repository(env.DB);
    await repo.insertNotificationEvent(ev("k-delivery"));
    await repo.insertDeliveryRows("k-delivery", ["1001", "1002"], "2026-11-30T10:00:00.000Z");

    await repo.markDeliveryRow("k-delivery", "1001", "delivered", "2026-11-30T10:01:00.000Z", 55);
    await repo.markDeliveryRow("k-delivery", "1002", "failed", "2026-11-30T10:01:00.000Z", null);

    const rows = await repo.getDeliveryRows(["k-delivery"]);
    expect(rows.map((r) => [r.chat_id, r.status, r.attempts])).toEqual([
      ["1001", "delivered", 1],
      ["1002", "failed", 1],
    ]);
    expect(rows.find((r) => r.chat_id === "1001")?.message_id).toBe(55);

    // A delivered row is never rewritten by a later attempt marking.
    await repo.markDeliveryRow("k-delivery", "1001", "failed", "2026-11-30T10:05:00.000Z", null);
    const after = await repo.getDeliveryRows(["k-delivery"]);
    expect(after.find((r) => r.chat_id === "1001")).toMatchObject({ status: "delivered", attempts: 1 });
  });
});

describe("Repository — monitor runs and flags", () => {
  it("records run lifecycle", async () => {
    const repo = new Repository(env.DB);
    const id = await repo.insertMonitorRun({ startedAt: "2026-11-30T10:00:00.000Z", status: "running" });
    expect(id).toBeGreaterThan(0);
    expect(await repo.getLastMonitorRun()).toMatchObject({ status: "running", completed_at: null });

    await repo.completeMonitorRun(id, {
      completedAt: "2026-11-30T10:00:05.000Z",
      status: "success",
      errorCode: null,
      mealsChecked: 21,
      changesDetected: 0,
    });
    const row = await repo.getLastMonitorRun();
    expect(row).toMatchObject({
      status: "success",
      completed_at: "2026-11-30T10:00:05.000Z",
      meals_checked: 21,
      changes_detected: 0,
    });
  });

  it("finds running runs within the lock window only", async () => {
    const repo = new Repository(env.DB);
    const id = await repo.insertMonitorRun({ startedAt: "2026-11-30T11:55:00.000Z", status: "running" });
    expect(
      await repo.getRunningRunWithinWindow(10, "2026-11-30T12:00:00.000Z"),
    ).toMatchObject({ id });
    // Outside the window.
    expect(await repo.getRunningRunWithinWindow(10, "2026-11-30T12:30:00.000Z")).toBeNull();
    await repo.completeMonitorRun(id, {
      completedAt: "2026-11-30T12:01:00.000Z",
      status: "success",
      errorCode: null,
      mealsChecked: 0,
      changesDetected: 0,
    });
    expect(await repo.getRunningRunWithinWindow(10, "2026-11-30T12:02:00.000Z")).toBeNull();
  });

  it("round-trips flags", async () => {
    const repo = new Repository(env.DB);
    expect(await repo.getFlag("monitor_enabled")).toBeNull();
    await repo.setFlag("monitor_enabled", "false", "2026-11-30T10:00:00.000Z");
    expect(await repo.getFlag("monitor_enabled")).toBe("false");
    await repo.setFlag("monitor_enabled", "true", "2026-11-30T11:00:00.000Z");
    expect(await repo.getFlag("monitor_enabled")).toBe("true");
    expect(await repo.getFlag("nope")).toBeNull();
  });
});

const APP_TABLES = [
  "monitor_weeks",
  "meal_snapshots",
  "food_offerings",
  "notification_events",
  "notification_deliveries",
  "monitor_runs",
  "monitor_flags",
] as const;

async function objectNames(): Promise<string[]> {
  const res = await env.DB.prepare(
    `SELECT name FROM sqlite_master WHERE type IN ('table','index') AND name NOT LIKE 'sqlite_%' ORDER BY name`,
  ).all<{ name: string }>();
  return res.results.map((r) => r.name);
}

/** Per-table sorted column names + index names (order-independent). */
async function schemaSnapshot(): Promise<Record<string, { columns: string[]; indexes: string[] }>> {
  const out: Record<string, { columns: string[]; indexes: string[] }> = {};
  for (const table of APP_TABLES) {
    const cols = await env.DB.prepare(`SELECT name FROM pragma_table_info(?)`).bind(table).all<{ name: string }>();
    const idx = await env.DB.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND name NOT LIKE 'sqlite_%' ORDER BY name`,
    ).bind(table).all<{ name: string }>();
    out[table] = {
      columns: cols.results.map((c) => c.name).sort(),
      indexes: idx.results.map((r) => r.name).sort(),
    };
  }
  return out;
}

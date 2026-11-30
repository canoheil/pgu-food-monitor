import { beforeEach, describe, expect, it } from "vitest";
import migrationSql from "../src/db/migrations/0001_init.sql?raw";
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
      "notification_events",
    ]);
  });

  it("the committed migration file applies and matches the canonical schema", async () => {
    await resetDb();
    const before = await objectNames();
    // Applying the real migration file (idempotent) must not change anything.
    await applySqlScript(env.DB, migrationSql);
    const after = await objectNames();
    expect(after).toEqual(before);
    for (const table of [
      "monitor_weeks",
      "meal_snapshots",
      "food_offerings",
      "notification_events",
      "monitor_runs",
      "monitor_flags",
    ]) {
      expect(after).toContain(table);
    }
    for (const index of [
      "idx_meal_snapshots_week",
      "idx_food_offerings_identity",
      "idx_notification_events_key",
      "idx_notification_events_status",
    ]) {
      expect(after).toContain(index);
    }
    // And the migration file is comment-only different from SCHEMA_SQL.
    expect(stripSqlComments(migrationSql)).toBe(stripSqlComments(SCHEMA_SQL));
  });

  it("stores no personal-data columns anywhere", async () => {
    const tables = [
      "monitor_weeks",
      "meal_snapshots",
      "food_offerings",
      "notification_events",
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

  it("returns failed events and stale pending events for retry, never fresh pending", async () => {
    const repo = new Repository(env.DB);
    const now = "2026-11-30T12:00:00.000Z";

    await repo.insertNotificationEvent(ev("failed-1", "failed"));
    await repo.insertNotificationEvent(ev("delivered-1", "delivered"));
    await repo.insertNotificationEvent({
      ...ev("stale-pending"),
      createdAt: "2026-11-30T10:00:00.000Z", // older than 10 minutes
    });
    await repo.insertNotificationEvent({
      ...ev("fresh-pending"),
      createdAt: "2026-11-30T11:59:00.000Z", // in-flight
    });

    const retryable = await repo.getRetryableNotificationEvents(now, 10);
    const keys = retryable.map((r) => r.event_key);
    expect(keys).toContain("failed-1");
    expect(keys).toContain("stale-pending");
    expect(keys).not.toContain("delivered-1");
    expect(keys).not.toContain("fresh-pending");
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

async function objectNames(): Promise<string[]> {
  const res = await env.DB.prepare(
    `SELECT name FROM sqlite_master WHERE type IN ('table','index') AND name NOT LIKE 'sqlite_%' ORDER BY name`,
  ).all<{ name: string }>();
  return res.results.map((r) => r.name);
}

function stripSqlComments(sql: string): string {
  return sql
    .split("\n")
    .map((line) => line.replace(/--.*$/, "").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

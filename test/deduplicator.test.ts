import { beforeEach, describe, expect, it } from "vitest";
import { Repository } from "../src/db/repository";
import { deduplicateEvents } from "../src/monitor/deduplicator";
import type { NotificationEventRecord } from "../src/monitor/types";
import { env, resetDb } from "./helpers";

function makeEvent(key: string): NotificationEventRecord {
  return {
    event_key: key,
    event_type: "MENU_PUBLISHED",
    date: "1405/09/08",
    meal_id: 2,
    payload: "{}",
    created_at: "2026-11-30T12:00:00.000Z",
    delivered_at: null,
    delivery_status: "pending",
  };
}

beforeEach(async () => {
  await resetDb();
});

describe("deduplicateEvents", () => {
  it("passes through events that were never recorded", async () => {
    const repo = new Repository(env.DB);
    const result = await deduplicateEvents(repo, [makeEvent("new-1"), makeEvent("new-2")]);
    expect(result.map((e) => e.event_key)).toEqual(["new-1", "new-2"]);
  });

  it("drops events already delivered — no duplicate Telegram messages", async () => {
    const repo = new Repository(env.DB);
    await repo.insertNotificationEvent({
      eventKey: "delivered-1",
      eventType: "MENU_PUBLISHED",
      date: "1405/09/08",
      mealId: 2,
      payload: "{}",
      createdAt: "2026-11-30T11:00:00.000Z",
      deliveryStatus: "delivered",
    });
    const result = await deduplicateEvents(repo, [makeEvent("delivered-1"), makeEvent("new-1")]);
    expect(result.map((e) => e.event_key)).toEqual(["new-1"]);
  });

  it("drops events still pending from an in-flight run", async () => {
    const repo = new Repository(env.DB);
    await repo.insertNotificationEvent({
      eventKey: "pending-1",
      eventType: "MENU_PUBLISHED",
      date: "1405/09/08",
      mealId: 2,
      payload: "{}",
      createdAt: "2026-11-30T11:59:00.000Z",
      deliveryStatus: "pending",
    });
    const result = await deduplicateEvents(repo, [makeEvent("pending-1")]);
    expect(result).toEqual([]);
  });

  it("re-admits previously failed events so delivery can be retried", async () => {
    const repo = new Repository(env.DB);
    await repo.insertNotificationEvent({
      eventKey: "failed-1",
      eventType: "MENU_PUBLISHED",
      date: "1405/09/08",
      mealId: 2,
      payload: "{}",
      createdAt: "2026-11-30T11:00:00.000Z",
      deliveryStatus: "failed",
    });
    const result = await deduplicateEvents(repo, [makeEvent("failed-1")]);
    expect(result.map((e) => e.event_key)).toEqual(["failed-1"]);
  });

  it("filters a mixed batch correctly", async () => {
    const repo = new Repository(env.DB);
    for (const [key, status] of [
      ["a-delivered", "delivered"],
      ["a-pending", "pending"],
      ["a-failed", "failed"],
    ] as const) {
      await repo.insertNotificationEvent({
        eventKey: key,
        eventType: "FOOD_ADDED",
        date: "1405/09/08",
        mealId: 2,
        payload: "{}",
        createdAt: "2026-11-30T11:00:00.000Z",
        deliveryStatus: status,
      });
    }
    const batch = ["a-delivered", "a-pending", "a-failed", "a-new"].map(makeEvent);
    const result = await deduplicateEvents(repo, batch);
    expect(result.map((e) => e.event_key)).toEqual(["a-failed", "a-new"]);
  });

  it("is deterministic for identical inputs", async () => {
    const repo = new Repository(env.DB);
    const events = [makeEvent("x1"), makeEvent("x2")];
    const first = await deduplicateEvents(repo, events);
    // Simulate a Worker restart: same events, same DB — same filtered result.
    const second = await deduplicateEvents(repo, events);
    expect(second.map((e) => e.event_key)).toEqual(first.map((e) => e.event_key));
    expect(second.map((e) => e.event_key)).toEqual(["x1", "x2"]);
  });
});

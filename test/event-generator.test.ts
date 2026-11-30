import { describe, expect, it } from "vitest";
import { diffMeal } from "../src/monitor/diff-engine";
import { generateEvents } from "../src/monitor/event-generator";
import type { EventPayload, NotificationEventRecord } from "../src/monitor/types";
import { normalizeWeek } from "../src/pgu/normalizer";
import { parseReservationResponse } from "../src/pgu/parser";
import type { ReservationResponse } from "../src/pgu/types";
import { findMeal, mixedWeek, normalizedWeek, publishedWeek, unpublishedWeek } from "./helpers";

const DATE = "1405/09/08";
const NOW = "2026-11-30T12:00:00.000Z";

function payloadOf(ev: NotificationEventRecord): EventPayload {
  return JSON.parse(ev.payload) as EventPayload;
}

function rawClone(raw: unknown): ReservationResponse {
  return parseReservationResponse(structuredClone(raw));
}

describe("generateEvents", () => {
  it("produces no events for a baseline (first sighting)", () => {
    const curr = findMeal(normalizedWeek(publishedWeek), DATE, 2);
    expect(generateEvents(diffMeal(null, curr), NOW)).toEqual([]);
  });

  it("emits a single MENU_PUBLISHED event and suppresses food-level events on initial publication", () => {
    const prev = findMeal(normalizedWeek(unpublishedWeek), DATE, 2);
    const curr = findMeal(normalizedWeek(publishedWeek), DATE, 2);
    const diff = diffMeal(prev, curr);
    // The diff carries added offerings, but they are part of the publication.
    expect(diff.addedOfferings.length).toBeGreaterThan(0);
    const events = generateEvents(diff, NOW);
    expect(events).toHaveLength(1);
    expect(events[0]!.event_type).toBe("MENU_PUBLISHED");
    const payload = payloadOf(events[0]!);
    expect(payload.offerings).toHaveLength(10);
    expect(payload.date).toBe(DATE);
    expect(payload.mealId).toBe(2);
    expect(payload.mealStateTitle).toBe("فعال");
  });

  it("emits RESERVATION_OPENED when an already-published meal opens", () => {
    const prevRaw = rawClone(publishedWeek);
    const target = prevRaw[0]!.Meals.find((m) => m.MealId === 2)!;
    target.MealState = 4;
    target.MealStateTitle = "خارج از محدوده برنامه زمانبندی رزرو";
    const prev = findMeal(normalizeWeek(prevRaw), DATE, 2);
    const curr = findMeal(normalizedWeek(publishedWeek), DATE, 2);
    const events = generateEvents(diffMeal(prev, curr), NOW);
    expect(events).toHaveLength(1);
    expect(events[0]!.event_type).toBe("RESERVATION_OPENED");
    expect(payloadOf(events[0]!).toState).toBe("RESERVATION_OPEN");
  });

  it("emits STATE_CHANGED for other transitions", () => {
    const currRaw = rawClone(publishedWeek);
    const target = currRaw[0]!.Meals.find((m) => m.MealId === 2)!;
    target.MealState = 4;
    target.MealStateTitle = "خارج از محدوده برنامه زمانبندی رزرو";
    const prev = findMeal(normalizedWeek(publishedWeek), DATE, 2);
    const curr = findMeal(normalizeWeek(currRaw), DATE, 2);
    const events = generateEvents(diffMeal(prev, curr), NOW);
    expect(events).toHaveLength(1);
    expect(events[0]!.event_type).toBe("STATE_CHANGED");
    expect(payloadOf(events[0]!)).toMatchObject({
      fromState: "RESERVATION_OPEN",
      toState: "OUTSIDE_SCHEDULE",
    });
  });

  it("emits FOOD_ADDED / FOOD_REMOVED / FOOD_CHANGED independently", () => {
    const base = normalizedWeek(publishedWeek);

    // Added
    const addRaw = rawClone(publishedWeek);
    addRaw[0]!.Meals.find((m) => m.MealId === 2)!.FoodMenu.push({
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
    const addedEvents = generateEvents(
      diffMeal(findMeal(base, DATE, 2), findMeal(normalizeWeek(addRaw), DATE, 2)),
      NOW,
    );
    expect(addedEvents.map((e) => e.event_type)).toEqual(["FOOD_ADDED"]);
    expect(payloadOf(addedEvents[0]!).offerings?.[0]?.foodId).toBe(599);

    // Removed
    const removeRaw = rawClone(publishedWeek);
    removeRaw[0]!.Meals.find((m) => m.MealId === 2)!.FoodMenu.splice(0, 1);
    const removedEvents = generateEvents(
      diffMeal(findMeal(base, DATE, 2), findMeal(normalizeWeek(removeRaw), DATE, 2)),
      NOW,
    );
    expect(removedEvents.map((e) => e.event_type)).toEqual(["FOOD_REMOVED"]);

    // Changed
    const changeRaw = rawClone(publishedWeek);
    changeRaw[0]!.Meals.find((m) => m.MealId === 2)!.FoodMenu[0]!.SelfMenu[0]!.Price = 999999;
    const changedEvents = generateEvents(
      diffMeal(findMeal(base, DATE, 2), findMeal(normalizeWeek(changeRaw), DATE, 2)),
      NOW,
    );
    expect(changedEvents.map((e) => e.event_type)).toEqual(["FOOD_CHANGED"]);
    expect(payloadOf(changedEvents[0]!).changes?.[0]?.fields.map((f) => f.field)).toEqual(["price"]);
  });

  it("returns no events when nothing changed", () => {
    const week = normalizedWeek(publishedWeek);
    for (const curr of week) {
      const prev = findMeal(week, curr.date, curr.mealId);
      expect(generateEvents(diffMeal(prev, curr), NOW)).toEqual([]);
    }
  });
});

describe("event keys — determinism", () => {
  it("produces identical event keys across invocations and timestamps", () => {
    const prev = findMeal(normalizedWeek(unpublishedWeek), DATE, 2);
    const curr = findMeal(normalizedWeek(publishedWeek), DATE, 2);
    const diff = diffMeal(prev, curr);
    const a = generateEvents(diff, "2026-11-30T12:00:00.000Z");
    const b = generateEvents(diff, "2027-01-01T00:00:00.000Z");
    expect(a[0]!.event_key).toBe(b[0]!.event_key);
    expect(a[0]!.event_key).toContain("MENU_PUBLISHED");
    expect(a[0]!.event_key).toContain(DATE);
    // created_at still reflects the run timestamp.
    expect(b[0]!.created_at).toBe("2027-01-01T00:00:00.000Z");
  });

  it("produces different keys for different added-food sets", () => {
    const base = normalizedWeek(publishedWeek);
    const mkDiffWithExtra = (foodId: number) => {
      const raw = rawClone(publishedWeek);
      raw[0]!.Meals.find((m) => m.MealId === 2)!.FoodMenu.push({
        FoodId: foodId,
        FoodName: `غذا ${foodId}`,
        PictureUrl: [],
        FoodType: 1,
        Compounds: "",
        FoodState: 0,
        SelfMenu: [
          {
            SelfId: 1,
            SelfName: "سلف مرکزی",
            Price: 100000,
            Yarane: 0,
            ShowPrice: 100000,
            MaxReserveCount: 1,
            HasDailySale: false,
          },
        ],
      });
      return diffMeal(findMeal(base, DATE, 2), findMeal(normalizeWeek(raw), DATE, 2));
    };
    const a = generateEvents(mkDiffWithExtra(701), NOW);
    const b = generateEvents(mkDiffWithExtra(702), NOW);
    expect(a[0]!.event_type).toBe("FOOD_ADDED");
    expect(b[0]!.event_type).toBe("FOOD_ADDED");
    expect(a[0]!.event_key).not.toBe(b[0]!.event_key);
  });

  it("produces one event per published meal for a partial-publication cycle", () => {
    const prevWeek = normalizedWeek(unpublishedWeek);
    const currWeek = normalizedWeek(mixedWeek);
    const events = currWeek.flatMap((curr) =>
      generateEvents(diffMeal(findMeal(prevWeek, curr.date, curr.mealId), curr), NOW),
    );
    expect(events).toHaveLength(2);
    expect(events.every((e) => e.event_type === "MENU_PUBLISHED")).toBe(true);
    expect(new Set(events.map((e) => e.event_key)).size).toBe(2);
  });
});

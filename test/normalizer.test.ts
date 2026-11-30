import { describe, expect, it } from "vitest";
import {
  contentHashOf,
  deserializeNormalizedMeal,
  normalizeMeal,
  normalizeWeek,
  offeringKey,
  serializeNormalizedMeal,
} from "../src/pgu/normalizer";
import { parseReservationResponse } from "../src/pgu/parser";
import type { NormalizedFoodOffering } from "../src/pgu/types";
import { findMeal, normalizedWeek, publishedWeek, unpublishedWeek } from "./helpers";

const DATE = "1405/09/08";

function offering(overrides: Partial<NormalizedFoodOffering> = {}): NormalizedFoodOffering {
  return {
    date: DATE,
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
    ...overrides,
  };
}

describe("normalizeMeal", () => {
  it("flattens FoodMenu x SelfMenu into per-self offerings", () => {
    const week = parseReservationResponse(publishedWeek);
    const raw = week[0]!.Meals.find((m) => m.MealId === 2)!;
    expect(raw.FoodMenu.length).toBe(5);
    const normalized = normalizeMeal(raw);
    // 5 foods x 2 cafeterias = 10 offerings, each with a stable identity.
    expect(normalized.offerings).toHaveLength(10);
    for (const o of normalized.offerings) {
      expect(o.date).toBe(DATE);
      expect(o.mealId).toBe(2);
    }
    const keys = normalized.offerings.map(offeringKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("sorts offerings by stable identity so order never matters", () => {
    const week = parseReservationResponse(publishedWeek);
    const raw = week[0]!.Meals.find((m) => m.MealId === 2)!;
    const a = normalizeMeal(raw);
    const shuffled = structuredClone(raw);
    shuffled.FoodMenu = [...shuffled.FoodMenu].reverse();
    for (const f of shuffled.FoodMenu) f.SelfMenu = [...f.SelfMenu].reverse();
    const b = normalizeMeal(shuffled);
    expect(b.offerings.map(offeringKey)).toEqual(a.offerings.map(offeringKey));
    expect(contentHashOf(a)).toBe(contentHashOf(b));
  });
});

describe("normalizeWeek", () => {
  it("flattens seven days x three meals into 21 normalized meals", () => {
    const meals = normalizedWeek(unpublishedWeek);
    expect(meals).toHaveLength(21);
    const dates = new Set(meals.map((m) => m.date));
    expect(dates.size).toBe(7);
  });
});

describe("offeringKey", () => {
  it("encodes date | mealId | foodId | selfId", () => {
    expect(offeringKey(offering())).toBe(`${DATE}|2|501|1`);
    expect(offeringKey(offering({ selfId: 2 }))).toBe(`${DATE}|2|501|2`);
    expect(offeringKey(offering({ foodId: 502 }))).toBe(`${DATE}|2|502|1`);
  });
});

describe("serialization", () => {
  it("round-trips through serialize/deserialize", () => {
    const meal = findMeal(normalizedWeek(publishedWeek), DATE, 2);
    const restored = deserializeNormalizedMeal(serializeNormalizedMeal(meal));
    expect(restored).toEqual(meal);
    expect(contentHashOf(restored)).toBe(contentHashOf(meal));
  });

  it("produces a deterministic hash for identical content", () => {
    const a = findMeal(normalizedWeek(publishedWeek), DATE, 2);
    const b = findMeal(normalizedWeek(publishedWeek), DATE, 2);
    expect(contentHashOf(a)).toBe(contentHashOf(b));
    expect(contentHashOf(a)).toMatch(/^[0-9a-f]{8}$/);
  });

  it("produces different hashes for different content", () => {
    const pub = findMeal(normalizedWeek(publishedWeek), DATE, 2);
    const unpub = findMeal(normalizedWeek(unpublishedWeek), DATE, 2);
    expect(contentHashOf(pub)).not.toBe(contentHashOf(unpub));
  });
});

describe("insensitivity to non-meaningful fields", () => {
  it("ignores LastReserved differences entirely", () => {
    const a = parseReservationResponse(unpublishedWeek);
    const b = structuredClone(unpublishedWeek) as unknown as ReturnType<typeof parseReservationResponse>;
    // Parser strips LastReserved, so injecting different personal data must
    // not change a single normalized byte.
    for (const day of b) {
      for (const meal of day.Meals) {
        (meal as unknown as { LastReserved: unknown[] }).LastReserved = [
          { ReserveId: 424242, DeviceId: "other-device" },
        ];
      }
    }
    const parsedB = parseReservationResponse(b);
    expect(JSON.stringify(normalizeWeek(parsedB))).toBe(JSON.stringify(normalizeWeek(a)));
  });

  it("ignores ActiveDay changes", () => {
    const base = parseReservationResponse(publishedWeek);
    const flipped = structuredClone(publishedWeek) as unknown as ReturnType<typeof parseReservationResponse>;
    for (const day of flipped) day.ActiveDay = !day.ActiveDay;
    const parsedFlipped = parseReservationResponse(flipped);
    expect(JSON.stringify(normalizeWeek(parsedFlipped))).toBe(JSON.stringify(normalizeWeek(base)));
  });
});

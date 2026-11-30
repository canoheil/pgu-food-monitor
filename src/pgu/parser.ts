import type {
  FoodItem,
  FoodTypeMenu,
  ReservationDay,
  ReservationMeal,
  ReservationResponse,
  SelfMenuItem,
} from "./types";

/** Thrown when the upstream payload cannot be interpreted as a reservation week. */
export class ReservationParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReservationParseError";
  }
}

function asString(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

function asNumber(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function asBoolean(v: unknown, fallback = false): boolean {
  return typeof v === "boolean" ? v : fallback;
}

function asArray<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

function validateSelfMenu(raw: unknown): SelfMenuItem {
  const s = (raw ?? {}) as Record<string, unknown>;
  return {
    SelfId: asNumber(s["SelfId"], 0),
    SelfName: asString(s["SelfName"]),
    Price: asNumber(s["Price"]),
    Yarane: asNumber(s["Yarane"]),
    ShowPrice: asNumber(s["ShowPrice"]),
    MaxReserveCount: asNumber(s["MaxReserveCount"]),
    HasDailySale: asBoolean(s["HasDailySale"]),
  };
}

function validateFoodItem(raw: unknown): FoodItem {
  const f = (raw ?? {}) as Record<string, unknown>;
  return {
    FoodId: asNumber(f["FoodId"]),
    FoodName: asString(f["FoodName"]),
    PictureUrl: asArray<string>(f["PictureUrl"]),
    FoodType: asNumber(f["FoodType"]),
    Compounds: asString(f["Compounds"]),
    FoodState: asNumber(f["FoodState"]),
    SelfMenu: asArray<unknown>(f["SelfMenu"]).map(validateSelfMenu),
  };
}

function validateMeal(raw: unknown): ReservationMeal {
  const m = (raw ?? {}) as Record<string, unknown>;
  return {
    Id: asNumber(m["Id"]),
    Date: asString(m["Date"]),
    MiladiDayDate: asString(m["MiladiDayDate"]),
    DayName: asString(m["DayName"]),
    MealId: asNumber(m["MealId"]),
    MealName: asString(m["MealName"]),
    MealState: asNumber(m["MealState"], -1),
    CanChangeSelf: asBoolean(m["CanChangeSelf"]),
    MealStateTitle: asString(m["MealStateTitle"]),
    FoodCountLimit: asArray<Record<string, unknown>>(m["FoodCountLimit"]).map((c) => ({
      FoodType: asNumber(c["FoodType"]),
      PriceType: asNumber(c["PriceType"]),
      MaxCount: asNumber(c["MaxCount"]),
      TotalCount: asNumber(c["TotalCount"]),
    })),
    FoodTypeMenu: asArray<Record<string, unknown>>(m["FoodTypeMenu"]).map((t): FoodTypeMenu => ({
      ID: asNumber(t["ID"]),
      Name: asString(t["Name"]),
      _Total: asNumber(t["_Total"]),
    })),
    FoodMenu: asArray<unknown>(m["FoodMenu"]).map(validateFoodItem),
  };
}

function validateDay(raw: unknown, index: number): ReservationDay {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ReservationParseError(`Day at index ${index} is not an object`);
  }
  const d = raw as Record<string, unknown>;
  return {
    GroupId: asNumber(d["GroupId"]),
    DayId: asNumber(d["DayId"]),
    DayDate: asString(d["DayDate"]),
    MiladiDayDate: asString(d["MiladiDayDate"]),
    DayTitle: asString(d["DayTitle"]),
    DayState: asNumber(d["DayState"], -1),
    DayStateTitle: asString(d["DayStateTitle"]),
    ActiveDay: asBoolean(d["ActiveDay"]),
    Meals: asArray<unknown>(d["Meals"]).map((m) => validateMeal(m)),
  };
}

/**
 * Parse and sanitize the seven-day reservation response.
 *
 * Throws {@link ReservationParseError} on malformed input. The result is fully
 * sanitized: `LastReserved` and any other personal-data fields are stripped.
 */
export function parseReservationResponse(raw: unknown): ReservationResponse {
  if (!Array.isArray(raw)) {
    throw new ReservationParseError("Reservation response is not an array");
  }
  if (raw.length === 0) {
    throw new ReservationParseError("Reservation response is empty");
  }
  return raw.map((day, i) => validateDay(day, i));
}

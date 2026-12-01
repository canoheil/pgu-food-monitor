import type {
  FoodItem,
  FoodTypeMenu,
  ReservationDay,
  ReservationMeal,
  ReservationResponse,
  SelfMenuItem,
} from "./types";

/**
 * Thrown when the upstream payload cannot be interpreted as a reservation week.
 *
 * Messages are SANITIZED: they carry only a field name and positional
 * indexes (day/meal/food) — never response contents, personal data,
 * cookies, or tokens.
 */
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

/**
 * A field that MUST be a real array. Missing or malformed arrays are never
 * silently coerced to `[]` — an empty array and a broken response are
 * different things, and only the former may ever look like an unpublished
 * menu.
 */
function requireArray(v: unknown, field: string, where: string): unknown[] {
  if (!Array.isArray(v)) {
    throw new ReservationParseError(`${field} is not an array (${where})`);
  }
  return v;
}

/** Elements of a structured array must be plain objects. */
function requireObjectElements(arr: unknown[], field: string, where: string): Record<string, unknown>[] {
  return arr.map((el, i) => {
    if (typeof el !== "object" || el === null || Array.isArray(el)) {
      throw new ReservationParseError(`${field} element is not an object (${where}[${i}])`);
    }
    return el as Record<string, unknown>;
  });
}

function validateSelfMenu(raw: Record<string, unknown>): SelfMenuItem {
  return {
    SelfId: asNumber(raw["SelfId"], 0),
    SelfName: asString(raw["SelfName"]),
    Price: asNumber(raw["Price"]),
    Yarane: asNumber(raw["Yarane"]),
    ShowPrice: asNumber(raw["ShowPrice"]),
    MaxReserveCount: asNumber(raw["MaxReserveCount"]),
    HasDailySale: asBoolean(raw["HasDailySale"]),
  };
}

function validateFoodItem(raw: Record<string, unknown>, where: string): FoodItem {
  const pictureUrl = requireArray(raw["PictureUrl"], "PictureUrl", where);
  pictureUrl.forEach((p, i) => {
    if (typeof p !== "string") {
      throw new ReservationParseError(`PictureUrl element is not a string (${where}[${i}])`);
    }
  });
  const selfMenu = requireArray(raw["SelfMenu"], "SelfMenu", where);

  return {
    FoodId: asNumber(raw["FoodId"], 0),
    FoodName: asString(raw["FoodName"]),
    PictureUrl: pictureUrl as string[],
    FoodType: asNumber(raw["FoodType"], 0),
    Compounds: asString(raw["Compounds"]),
    FoodState: asNumber(raw["FoodState"], 0),
    SelfMenu: requireObjectElements(selfMenu, "SelfMenu", where).map(validateSelfMenu),
  };
}

function validateMeal(raw: Record<string, unknown>, where: string): ReservationMeal {
  const foodCountLimit = requireArray(raw["FoodCountLimit"], "FoodCountLimit", where);
  const foodTypeMenu = requireArray(raw["FoodTypeMenu"], "FoodTypeMenu", where);
  const foodMenu = requireArray(raw["FoodMenu"], "FoodMenu", where);

  return {
    Id: asNumber(raw["Id"], 0),
    Date: asString(raw["Date"]),
    MiladiDayDate: asString(raw["MiladiDayDate"]),
    DayName: asString(raw["DayName"]),
    MealId: asNumber(raw["MealId"], 0),
    MealName: asString(raw["MealName"]),
    MealState: asNumber(raw["MealState"], -1),
    CanChangeSelf: asBoolean(raw["CanChangeSelf"]),
    MealStateTitle: asString(raw["MealStateTitle"]),
    FoodCountLimit: requireObjectElements(foodCountLimit, "FoodCountLimit", where).map((c) => ({
      FoodType: asNumber(c["FoodType"], 0),
      PriceType: asNumber(c["PriceType"], 0),
      MaxCount: asNumber(c["MaxCount"], 0),
      TotalCount: asNumber(c["TotalCount"], 0),
    })),
    FoodTypeMenu: requireObjectElements(foodTypeMenu, "FoodTypeMenu", where).map((t): FoodTypeMenu => ({
      ID: asNumber(t["ID"], 0),
      Name: asString(t["Name"]),
      _Total: asNumber(t["_Total"], 0),
    })),
    FoodMenu: requireObjectElements(foodMenu, "FoodMenu", where).map((f, i) =>
      validateFoodItem(f, `${where}.FoodMenu[${i}]`),
    ),
  };
}

function validateDay(raw: unknown, index: number): ReservationDay {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ReservationParseError(`Day at index ${index} is not an object`);
  }
  const d = raw as Record<string, unknown>;
  const where = `day[${index}]`;
  const meals = requireArray(d["Meals"], "Meals", where);

  return {
    GroupId: asNumber(d["GroupId"], 0),
    DayId: asNumber(d["DayId"], 0),
    DayDate: asString(d["DayDate"]),
    MiladiDayDate: asString(d["MiladiDayDate"]),
    DayTitle: asString(d["DayTitle"]),
    DayState: asNumber(d["DayState"], -1),
    DayStateTitle: asString(d["DayStateTitle"]),
    ActiveDay: asBoolean(d["ActiveDay"], false),
    Meals: requireObjectElements(meals, "Meals", where).map((m, i) =>
      validateMeal(m, `${where}.Meals[${i}]`),
    ),
  };
}

/**
 * Parse and sanitize the seven-day reservation response.
 *
 * Throws {@link ReservationParseError} on malformed input. Array fields
 * (`Meals`, `FoodMenu`, `FoodTypeMenu`, `FoodCountLimit`, `SelfMenu`,
 * `PictureUrl`) must be REAL arrays — missing or wrongly-typed values are
 * rejected instead of being coerced into empty arrays (an unpublished menu
 * has empty `FoodMenu`, but a broken response must never look like one).
 * The result is fully sanitized: `LastReserved` and any other personal-data
 * fields are stripped by the explicit field copy above.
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

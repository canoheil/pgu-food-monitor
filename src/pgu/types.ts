// ---------------------------------------------------------------------------
// Verified upstream API response structures (see project specification §5).
// Only fields that drive monitoring are retained; personal-data fields such as
// LastReserved are explicitly excluded from every stored/normalized shape.
// ---------------------------------------------------------------------------

export interface FoodCountLimit {
  FoodType: number;
  PriceType: number;
  MaxCount: number;
  TotalCount: number;
}

export interface FoodTypeMenu {
  ID: number;
  Name: string;
  _Total: number;
}

export interface SelfMenuItem {
  SelfId: number;
  SelfName: string;
  Price: number;
  Yarane: number;
  ShowPrice: number;
  MaxReserveCount: number;
  HasDailySale: boolean;
}

export interface FoodItem {
  FoodId: number;
  FoodName: string;
  PictureUrl: string[];
  FoodType: number;
  Compounds: string;
  FoodState: number;
  SelfMenu: SelfMenuItem[];
}

export interface ReservationMeal {
  Id: number;
  Date: string;
  MiladiDayDate: string;
  DayName: string;
  MealId: number;
  MealName: string;
  MealState: number;
  CanChangeSelf: boolean;
  MealStateTitle: string;
  FoodCountLimit: FoodCountLimit[];
  FoodTypeMenu: FoodTypeMenu[];
  FoodMenu: FoodItem[];
  // LastReserved is intentionally NOT part of the typed model we retain.
  // See parser.ts which always strips it.
}

export interface ReservationDay {
  GroupId: number;
  DayId: number;
  DayDate: string;
  MiladiDayDate: string;
  DayTitle: string;
  DayState: number;
  DayStateTitle: string;
  ActiveDay: boolean;
  Meals: ReservationMeal[];
}

export type ReservationResponse = ReservationDay[];

// ---------------------------------------------------------------------------
// Internal monitoring state (spec §8).
// ---------------------------------------------------------------------------

export type MealInternalState =
  | "UNPUBLISHED"
  | "MENU_PUBLISHED"
  | "RESERVATION_OPEN"
  | "OUTSIDE_SCHEDULE"
  | "UNKNOWN";

// ---------------------------------------------------------------------------
// Normalized, storage-friendly shapes. These are what we persist and diff.
// ---------------------------------------------------------------------------

export interface NormalizedFoodOffering {
  date: string;
  mealId: number;
  foodId: number;
  selfId: number;
  foodName: string;
  selfName: string;
  foodType: number;
  price: number;
  showPrice: number;
  yarane: number;
  foodState: number;
  hasDailySale: boolean;
  /** Opaque upstream text (ingredients). Compared as-is; no interpretation. */
  compounds: string;
  /** Picture URLs, sorted — order carries no meaning. */
  pictureUrl: string[];
  /** Opaque numeric limit copied from SelfMenu. NOT interpreted as capacity. */
  maxReserveCount: number;
}

/** Meal-level menu category entry (FoodTypeMenu). `_Total` kept as opaque count. */
export interface NormalizedFoodTypeMenu {
  id: number;
  name: string;
  total: number;
}

/** Meal-level per-type numeric limits (FoodCountLimit). Values are opaque. */
export interface NormalizedFoodCountLimit {
  foodType: number;
  priceType: number;
  maxCount: number;
  totalCount: number;
}

export interface NormalizedMeal {
  date: string;
  mealId: number;
  mealName: string;
  dayName: string;
  mealState: number;
  mealStateTitle: string;
  hasPublishedMenu: boolean;
  internalState: MealInternalState;
  /** Whether the user may switch cafeteria for this meal (CanChangeSelf). */
  canChangeSelf: boolean;
  foodTypeMenu: NormalizedFoodTypeMenu[];
  foodCountLimits: NormalizedFoodCountLimit[];
  offerings: NormalizedFoodOffering[];
}

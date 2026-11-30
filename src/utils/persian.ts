const WESTERN = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
const PERSIAN = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"];

/** Convert western digits (and any other characters) to Persian digits. */
export function toPersianDigits(input: string | number): string {
  const s = String(input);
  let out = "";
  for (const ch of s) {
    const idx = WESTERN.indexOf(ch);
    out += idx >= 0 ? PERSIAN[idx] : ch;
  }
  return out;
}

/** Persian labels for the three meal ids observed in the API. */
export const MEAL_NAMES_PERSIAN: Record<number, string> = {
  1: "صبحانه", // Breakfast
  2: "ناهار", // Lunch
  3: "شام", // Dinner
};

/** Persian label for a meal id, falling back to a numeric form. */
export function mealLabel(mealId: number): string {
  return MEAL_NAMES_PERSIAN[mealId] ?? `وعده ${toPersianDigits(mealId)}`;
}

/** Persian weekday labels keyed by the API's DayName values (best effort). */
export const PERSIAN_EMOJI = {
  breakfast: "🌅",
  lunch: "☀️",
  dinner: "🌙",
  calendar: "📅",
  bell: "🔔",
  plate: "🍽️",
} as const;

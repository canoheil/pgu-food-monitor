/**
 * Construction of the upstream Reservation request.
 *
 * The query follows the VERIFIED navigation rule (docs/api-discovery.md):
 *
 *   TargetWeekStart = SelectedWeekStart + NavigationDays
 *
 * - current week: `navigation=0`, `lastdate` omitted
 * - upcoming week: `lastdate` = current Iranian week's Saturday,
 *   `navigation=7`
 * - previous/following week: `lastdate` = selected week's Saturday,
 *   `navigation=-7` / `7`
 *
 * Dates are computed dynamically from the current instant in Asia/Tehran —
 * no example date is ever hardcoded.
 */
import { upcomingWeekWindow } from "./week-window";

export interface ReservationQueryConfig {
  baseUrl: string;
  path: string;
  referer?: string;
  /** Selected week's starting Saturday (`YYYY/MM/DD`) — verified parameter. */
  lastdate?: string;
  /** Signed day offset from the selected week's start — verified parameter. */
  navigation?: string;
  /** Additional explicit parameters. */
  extraParams?: Record<string, string>;
}

export function buildReservationUrl(config: ReservationQueryConfig): string {
  const base = config.baseUrl.replace(/\/+$/, "");
  const path = config.path.startsWith("/") ? config.path : `/${config.path}`;
  const url = new URL(path, base);

  if (config.lastdate) {
    url.searchParams.set("lastdate", config.lastdate);
  }
  if (config.navigation !== undefined && config.navigation !== "") {
    url.searchParams.set("navigation", config.navigation);
  }
  if (config.extraParams) {
    for (const [k, v] of Object.entries(config.extraParams)) {
      if (v !== undefined && v !== "") {
        url.searchParams.set(k, v);
      }
    }
  }
  return url.toString();
}

/** Query parameters produced by the verified navigation rule. */
export interface WeekNavigation {
  /** Starting Saturday of the selected week (`YYYY/MM/DD`), omitted for `navigation=0`. */
  lastdate?: string;
  /** Signed day offset from the selected week's start. */
  navigation: string;
}

/**
 * Build navigation parameters for a target week.
 *
 * @param selectedWeekStartJalali Saturday of the currently selected week
 *   (`YYYY/MM/DD`); ignored when `navigationDays === 0`.
 * @param navigationDays days to move: 0 = current week, 7 = next week,
 *   -7 = previous week.
 * @throws if a provided week start is not a valid Jalali date
 */
export function weekNavigation(
  selectedWeekStartJalali: string | null | undefined,
  navigationDays: number,
): WeekNavigation {
  if (navigationDays === 0 || !selectedWeekStartJalali) {
    // Observed current-week request: navigation=0 with no lastdate parameter.
    return { navigation: String(navigationDays) };
  }
  if (!/^\d{4}\/\d{2}\/\d{2}$/.test(selectedWeekStartJalali)) {
    throw new Error("selected week start must be YYYY/MM/DD");
  }
  return { lastdate: selectedWeekStartJalali, navigation: String(navigationDays) };
}

/**
 * Parameters for the automatic upcoming-week request at instant `now`:
 * `lastdate` = current Iranian week's Saturday, `navigation=7`.
 */
export function upcomingWeekNavigation(now: Date): WeekNavigation {
  const window = upcomingWeekWindow(now);
  return weekNavigation(window.currentWeekSaturday, 7);
}

export interface ReservationHeaderConfig {
  cookie?: string;
  xsrfToken?: string;
  referer?: string;
  accept?: string;
}

/**
 * Build the request headers required by the upstream endpoint.
 * Credentials are passed through from configuration and are never logged.
 */
export function buildReservationHeaders(config: ReservationHeaderConfig): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: config.accept ?? "application/json, text/plain, */*",
  };
  if (config.cookie) headers["Cookie"] = config.cookie;
  if (config.xsrfToken) headers["X-XSRF-Token"] = config.xsrfToken;
  if (config.referer) headers["Referer"] = config.referer;
  return headers;
}

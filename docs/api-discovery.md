# API discovery — self.pgu.ac.ir Reservation endpoint

Facts below are from the project specification's verified observations and the
implementation built against them. Anything not listed as **verified** is an
open question and must not be assumed by code.

## Verified

- **Endpoint:** `GET https://self.pgu.ac.ir/api/v0/Reservation`
- **Query parameters (VERIFIED by authenticated Firefox network inspection):**
  | Request | Query |
  | --- | --- |
  | Current week | `navigation=0`, `lastdate` omitted/empty |
  | Next week | `lastdate=<current week's Saturday>&navigation=7` |
  | Following week | `lastdate=<selected week's Saturday>&navigation=7` |
  | Previous week | `lastdate=<current week's Saturday>&navigation=-7` |

  Observed examples (synthetic — **never hardcoded**; the code recomputes
  them from the current instant in `Asia/Tehran`):
  `?lastdate=1405/09/07&navigation=7` → response 1405/09/14–20;
  `?lastdate=1405/09/14&navigation=7` → response 1405/09/21–27;
  `?lastdate=1405/09/07&navigation=-7` → response 1405/08/30–09/06.

  **Rule:** `TargetWeekStart = SelectedWeekStart + NavigationDays`
  (`lastdate` = starting Saturday of the selected Iranian week).
- **Response window validation (implemented):** the monitor always requests
  the upcoming week (`lastdate` = current Iranian week's Saturday,
  `navigation=7`) and accepts the response only when it is exactly seven
  consecutive days starting on that upcoming Saturday. Anything else
  (wrong first/last date, missing/duplicate/invalid dates, malformed shape)
  is rejected with a sanitized `WEEK_VALIDATION` reason — snapshots are
  preserved and no publication events are generated.
- **Auth:** session `Cookie` + `X-XSRF-Token` header + `Accept: application/json`
  + university `Referer`. No request payload. Unauthenticated requests are
  redirected (302) into the IdentityServer4 flow.
- **Response:** array of **7 day objects**, each with **3 meals**
  (`MealId` 1 = صبحانه, 2 = ناهار, 3 = شام).
- **MealState values observed:**
  | Value | Title | Meaning |
  | --- | --- | --- |
  | 5 | برنامه رزرو تعریف نشده است | Unpublished (empty `FoodMenu`) |
  | 0 | فعال | Reservation window open (user-confirmed) |
  | 4 | خارج از محدوده برنامه زمانبندی رزرو | Outside schedule — **menu may still be valid** |
  | 1 | رزرو شده ها | **Unknown semantics — classified UNKNOWN** |
- **FoodCountLimit:** `MaxCount = 0` was observed in an *active* meal.
  `MaxCount`/`TotalCount`/`MaxReserveCount` semantics are unverified — the
  code never infers capacity from them.
- **DayState / ActiveDay** do not track menu publication (state 0 appeared
  while all meals were unpublished). Not used as signals.
- **LastReserved** may contain personal reservation data. It is stripped by
  the parser and never stored, logged, or notified.
- **Cloudflare connectivity:** a deployed Worker reached
  `https://self.pgu.ac.ir/` (302 → OIDC) and `/api/v0/Meal` (302 auth denial).
  This proves *network* reachability only — **authenticated** access to
  `/api/v0/Reservation` from a Worker is **not yet verified**.

## Open questions (block live monitoring)

1. ~~Which parameters select the upcoming week?~~ **RESOLVED** — verified
   navigation rule above; implemented in `src/pgu/query-builder.ts` +
   `src/pgu/week-window.ts` and covered by tests.
2. Does a Worker egress request carry a session accepted by the university
   (cookie scope, IP/device binding, TLS fingerprint)? Requires a **fresh**
   session test. *(Authenticated Cloudflare API integration is NOT yet
   verified — no authenticated Worker request has succeeded.)*
3. Meaning of `MealState 1`, `FoodState`, `FoodCountLimit.*`,
   `MaxReserveCount`, `HasDailySale`.
4. Session lifetime and renewal path (see authentication.md).

## Code map

- Navigation parameters: `src/pgu/query-builder.ts` (`weekNavigation`,
  `upcomingWeekNavigation`) implementing the verified rule.
- Date calculation: `src/pgu/week-window.ts` — Tehran civil date via `Intl`
  (explicit `Asia/Tehran`), Iranian-week Saturday, Jalali conversion via
  **`jalaali-js`** (pure functions; month/year boundaries are table-driven).
- Response validation: `src/pgu/week-validator.ts` (window checks with
  sanitized reason codes) + `src/pgu/parser.ts` (structural sanitization;
  an auth error is never parsed as an empty menu because non-2xx/redirect
  responses never reach the parser).
- Fixtures: `test/fixtures/{unpublished,published,mixed}-week.json` and
  `upcoming-week.json` (1405/09/14–20, the verified upcoming window) —
  synthetic, derived from the observed shapes above.

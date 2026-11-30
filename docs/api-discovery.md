# API discovery — self.pgu.ac.ir Reservation endpoint

Facts below are from the project specification's verified observations and the
implementation built against them. Anything not listed as **verified** is an
open question and must not be assumed by code.

## Verified

- **Endpoint:** `GET https://self.pgu.ac.ir/api/v0/Reservation`
- **Observed (unverified-for-upcoming-week) query parameters:** `lastdate`,
  `navigation`. Example observed request:
  `/api/v0/Reservation?lastdate=1405/09/07&navigation=-7`
  — the direction/meaning of `navigation` is **unknown**, and this example is
  **not** confirmed to select the upcoming week.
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

1. Which exact `lastdate` / `navigation` (or other) parameters select the
   **upcoming week**? Do not invent values — the query builder only emits
   parameters explicitly provided via configuration
   (`PGU_QUERY_LASTDATE`, `PGU_QUERY_NAVIGATION`).
2. Does a Worker egress request carry a session accepted by the university
   (cookie scope, IP/device binding, TLS fingerprint)? Requires a **fresh**
   session test.
3. Meaning of `MealState 1`, `FoodState`, `FoodCountLimit.*`,
   `MaxReserveCount`, `HasDailySale`.
4. Session lifetime and renewal path (see authentication.md).

## Code map

- Request construction: `src/pgu/query-builder.ts` (explicit config only).
- Response validation: `src/pgu/parser.ts` (throws on malformed input;
  an auth error is never parsed as an empty menu because non-2xx/redirect
  responses never reach the parser).
- Fixtures: `test/fixtures/{unpublished,published,mixed}-week.json` —
  synthetic, derived from the observed shapes above.

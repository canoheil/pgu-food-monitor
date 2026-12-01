# Authentication and session handling

## What the upstream requires

The university site sits behind IdentityServer4. An authenticated
`/api/v0/Reservation` request observed from a browser carried:

- a `Cookie` header with session cookies,
- an `X-XSRF-Token` header,
- `Accept: application/json, text/plain, */*`,
- the site's `Referer`.

Login may involve CAPTCHA, a 4-digit OTP/2FA, or external SSO.

## Design decisions

- **Automated login (user-approved 2026-12-01).** The account's login flow is
  a plain username/password form with **no CAPTCHA and no OTP** observed, so
  the Worker performs the full IdentityServer4 flow itself when credentials
  are configured (`PGU_USERNAME` / `PGU_PASSWORD` secrets):
  1. `GET /` → follow redirects manually to the login page.
  2. Parse the page's `modelJson` block (`loginUrl`, `idsrv.xsrf` field).
  3. `POST` username + password + anti-forgery field (form-urlencoded).
  4. Follow the OIDC round-trip (authorize → `form_post` `id_token` page →
     POST to the redirect URI) and collect the app session cookie.
  On an authentication failure during data fetch the Worker logs in once and
  retries exactly once. The fresh cookie lives in memory only — never in D1,
  never in logs. Login failures surface as sanitized `LOGIN_*` codes.
  CAPTCHA (`havecaptcha != 0`) or 2FA pages are detected and reported as
  `LOGIN_REJECTED` — they are never solved or bypassed.
- **Session supplied as secrets.** A human obtains a fresh authenticated
  session in a browser and provides two Worker secrets:
  - `PGU_COOKIE`
  - `PGU_X_XSRF_TOKEN`
  Values are passed straight into request headers; they are never logged,
  never written to D1, never included in error messages (errors carry only
  status codes/classes).
- **Redirects are failures.** The client uses `redirect: "manual"`; any 3xx
  (OIDC bounce), 401, or 403 becomes `PguAuthError` — never an empty menu.
- **Snapshots are protected.** On auth failure the run records a sanitized
  error, leaves the last valid snapshot untouched, notifies the admin
  (throttled to one alert per 6 hours), and performs no menu comparisons
  until valid data returns.
- **Credentials hygiene.** Real values live only in Worker Secrets (or
  `.dev.vars` locally, which is gitignored). `.dev.vars.example` documents the
  expected names. Credentials previously pasted into chat are treated as
  **compromised and must never be reused**.

## Known limitations (be honest about these)

- **Session expiry is inevitable.** IdentityServer4 sessions end; the Worker
  cannot renew them unattended. When it happens you get
  `AUTH_<status>` alerts and paused comparisons until you paste a fresh
  session.
- **Authenticated Worker access is unverified.** Cloudflare egress reaches the
  site (302s observed), but whether the university accepts a Worker-carried
  session cookie is an open question — see `docs/api-discovery.md`.
  This is why `MONITOR_ENABLED` defaults to `false`.
- **Rate limiting.** The monitor polls at most every 5 minutes (cron) with a
  10-minute overlap lock and backs off on HTTP 429 (`Retry-After` honored);
  still, be considerate — do not lower the interval casually.
- **One session, one Worker.** Sharing the cookie with an active browser
  session may invalidate it (single-session policies vary). Prefer a
  dedicated login for the bot.

## Enabling live monitoring (only after verification)

1. Obtain a **fresh** session (never reuse exposed values).
2. Set `PGU_COOKIE` and `PGU_X_XSRF_TOKEN` via `wrangler secret put`.
3. No query configuration is needed: the Worker computes the upcoming-week
   request automatically (`lastdate` = current Iranian week's Saturday in
   `Asia/Tehran`, `navigation=7`) and validates the response window.
4. Run `/check` from an admin chat and confirm a `success` run in `/status`.
5. Only then set `"MONITOR_ENABLED": "true"` in `wrangler.jsonc` and redeploy.

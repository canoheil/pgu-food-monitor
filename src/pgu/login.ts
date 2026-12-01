/**
 * Automated login for the PGU (self.pgu.ac.ir) IdentityServer4 flow.
 *
 * Design (user-approved override of the original "no automated login"
 * decision — the account uses a plain username/password form with no
 * CAPTCHA or OTP observed):
 *
 *  1. GET the site root and follow redirects manually until the login page.
 *  2. Parse the page's `modelJson` block: `loginUrl` and the anti-forgery
 *     field (`idsrv.xsrf`).
 *  3. POST username + password + anti-forgery field (form-urlencoded).
 *  4. Follow the OIDC round-trip: authorize → form_post page carrying the
 *     `id_token` → POST it to the redirect URI → the app session cookie is
 *     issued.
 *
 * Credentials and cookies are never logged, never written to D1, and never
 * included in error messages (errors carry sanitized reason codes only).
 */

// --- Errors -----------------------------------------------------------------

/** Sanitized login failure. `code` is safe to log / alert. */
export class PguLoginFailedError extends Error {
  constructor(public readonly code: string) {
    super(`PGU login failed (${code})`);
    this.name = "PguLoginFailedError";
  }
}

// --- Login page model -------------------------------------------------------

export interface PguLoginModel {
  loginUrl: string;
  xsrfName: string;
  xsrfValue: string;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/**
 * Extract the login endpoint and anti-forgery field from the login page's
 * `<script id="modelJson" type="application/json">` block.
 */
export function parseLoginModel(html: string): PguLoginModel | null {
  const match = html.match(
    /<script[^>]*id=['"]modelJson['"][^>]*type=['"]application\/json['"][^>]*>([\s\S]*?)<\/script>/i,
  );
  if (!match?.[1]) return null;
  const json = decodeEntities(match[1]);
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  const model = parsed as {
    loginUrl?: unknown;
    antiForgery?: { name?: unknown; value?: unknown };
  };
  if (
    typeof model.loginUrl !== "string" ||
    typeof model.antiForgery?.name !== "string" ||
    typeof model.antiForgery?.value !== "string"
  ) {
    return null;
  }
  return {
    loginUrl: model.loginUrl,
    xsrfName: model.antiForgery.name,
    xsrfValue: model.antiForgery.value,
  };
}

export interface AutoPostForm {
  action: string;
  fields: Record<string, string>;
}

/**
 * Parse the OIDC `response_mode=form_post` auto-submit page (action +
 * hidden fields such as `id_token`, `state`, `session_state`).
 */
export function parseAutoPostForm(html: string): AutoPostForm | null {
  const formMatch = html.match(/<form[^>]*>/i);
  if (!formMatch?.[0]) return null;
  const actionMatch = formMatch[0].match(/action=["']([^"']*)["']/i);
  if (!actionMatch?.[1]) return null;
  const fields: Record<string, string> = {};
  const inputRe = /<input\b[^>]*>/gi;
  let input: RegExpExecArray | null;
  while ((input = inputRe.exec(html)) !== null) {
    const tag = input[0];
    if (!/\btype=["']hidden["']/i.test(tag)) continue;
    const name = tag.match(/\bname=["']([^"']*)["']/i)?.[1];
    if (!name) continue;
    const value = tag.match(/\bvalue=["']([^"']*)["']/i)?.[1] ?? "";
    fields[name] = decodeEntities(value);
  }
  return { action: decodeEntities(actionMatch[1]), fields };
}

// --- Cookie jar -------------------------------------------------------------

/** Minimal cookie jar: accumulates Set-Cookie pairs across redirect hops. */
export class CookieJar {
  private readonly jar = new Map<string, string>();

  absorb(res: Response): void {
    const list =
      typeof (res.headers as { getSetCookie?: () => string[] }).getSetCookie === "function"
        ? (res.headers as { getSetCookie: () => string[] }).getSetCookie()
        : [];
    for (const line of list) {
      const pair = line.split(";")[0] ?? "";
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /expires=Thu, 01 Jan 1970/i.test(line)) {
        this.jar.delete(name);
      } else {
        this.jar.set(name, value);
      }
    }
  }

  header(): string {
    return [...this.jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

// --- Login flow -------------------------------------------------------------

export interface PguLoginConfig {
  baseUrl: string;
  username: string;
  password: string;
  referer?: string;
}

/** Browser-like UA: the upstream serves an Angular login template. */
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:161.0) Gecko/20100101 Firefox/161.0";

const MAX_HOPS = 10;

interface HopOptions {
  referer: string;
}

async function getFollowRedirects(
  startUrl: string,
  jar: CookieJar,
  fetchFn: typeof fetch,
  opts: HopOptions,
): Promise<{ finalUrl: string; res: Response } | null> {
  let url = startUrl;
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    let res: Response;
    try {
      res = await fetchFn(url, {
        signal: AbortSignal.timeout(30_000),
        method: "GET",
        redirect: "manual",
        headers: {
          Cookie: jar.header(),
          Referer: opts.referer,
          "User-Agent": USER_AGENT,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
      });
    } catch {
      throw new PguLoginFailedError("LOGIN_NETWORK");
    }
    jar.absorb(res);
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("Location");
      if (!location) throw new PguLoginFailedError("LOGIN_FLOW");
      url = new URL(location, url).toString();
      continue;
    }
    if (res.status !== 200) {
      throw new PguLoginFailedError(`LOGIN_HTTP_${res.status}`);
    }
    return { finalUrl: url, res };
  }
  return null; // redirect loop
}

/**
 * Run the full login flow and return the accumulated session `Cookie`
 * header value for authenticated API requests.
 */
export async function loginPgu(
  config: PguLoginConfig,
  fetchFn: typeof fetch,
): Promise<string> {
  const jar = new CookieJar();
  const rootReferer = config.referer ?? `${config.baseUrl}/`;

  // 1-2. Reach the login page and parse its model.
  const loginPage = await getFollowRedirects(`${config.baseUrl}/`, jar, fetchFn, {
    referer: rootReferer,
  });
  if (!loginPage) throw new PguLoginFailedError("LOGIN_FLOW");
  const loginHtml = await loginPage.res.text();
  const model = parseLoginModel(loginHtml);
  if (!model) throw new PguLoginFailedError("LOGIN_PAGE");

  // 3. Submit credentials.
  const loginEndpoint = new URL(model.loginUrl, loginPage.finalUrl).toString();
  const loginBody = new URLSearchParams({
    username: config.username,
    password: config.password,
    [model.xsrfName]: model.xsrfValue,
  }).toString();

  let post: Response;
  try {
    post = await fetchFn(loginEndpoint, {
        signal: AbortSignal.timeout(30_000),
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: jar.header(),
        Referer: loginPage.finalUrl,
        "User-Agent": USER_AGENT,
      },
      body: loginBody,
    });
  } catch {
    throw new PguLoginFailedError("LOGIN_NETWORK");
  }
  jar.absorb(post);

  if (post.status === 200) {
    // The login page came back — credentials rejected (or 2FA/captcha gate).
    throw new PguLoginFailedError("LOGIN_REJECTED");
  }
  if (!(post.status >= 300 && post.status < 400)) {
    throw new PguLoginFailedError(`LOGIN_HTTP_${post.status}`);
  }
  const authorizeLocation = post.headers.get("Location");
  if (!authorizeLocation) throw new PguLoginFailedError("LOGIN_FLOW");

  // 4. OIDC round-trip: authorize → form_post page → POST id_token.
  const formPage = await getFollowRedirects(
    new URL(authorizeLocation, loginEndpoint).toString(),
    jar,
    fetchFn,
    { referer: loginEndpoint },
  );
  if (!formPage) throw new PguLoginFailedError("LOGIN_FLOW");
  const formHtml = await formPage.res.text();
  if (parseLoginModel(formHtml)) {
    // Bounced back to the login page: the session was not established.
    throw new PguLoginFailedError("LOGIN_REJECTED");
  }
  const form = parseAutoPostForm(formHtml);
  if (!form) throw new PguLoginFailedError("LOGIN_FLOW");

  const actionUrl = new URL(form.action || formPage.finalUrl, formPage.finalUrl).toString();
  let final: Response;
  try {
    final = await fetchFn(actionUrl, {
        signal: AbortSignal.timeout(30_000),
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: jar.header(),
        Referer: formPage.finalUrl,
        "User-Agent": USER_AGENT,
      },
      body: new URLSearchParams(form.fields).toString(),
    });
  } catch {
    throw new PguLoginFailedError("LOGIN_NETWORK");
  }
  jar.absorb(final);

  // Settle any remaining redirects so the app session cookie is issued.
  if (final.status >= 300 && final.status < 400) {
    const location = final.headers.get("Location");
    if (location) {
      await getFollowRedirects(new URL(location, actionUrl).toString(), jar, fetchFn, {
        referer: rootReferer,
      });
    }
  }

  const cookie = jar.header();
  if (!cookie) throw new PguLoginFailedError("LOGIN_NO_SESSION");
  return cookie;
}

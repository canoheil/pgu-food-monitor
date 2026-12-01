import { describe, expect, it } from "vitest";
import {
  CookieJar,
  parseAutoPostForm,
  parseLoginModel,
  loginPgu,
} from "../src/pgu/login";

// --- Fixtures (synthetic, derived from the observed page structure) ----------

const LOGIN_PAGE_HTML = `<!doctype html>
<script id='modelJson' type='application/json'>
{"loginUrl":"/identity/login?signin=abc123","antiForgery":{"name":"idsrv.xsrf","value":"xsrf-token-value"},"allowRememberMe":true,"rememberMe":false,"username":null,"externalProviders":[],"clientName":"SPA Client"}
</script>
<form name="form" method="post" action="{{model.loginUrl}}" class="login-form">
<input type="text" name="username" /><input type="password" name="password" />
</form>`;

const FORM_POST_HTML = `<!doctype html>
<form method="post" action="https://self.pgu.ac.ir/">
<input type="hidden" name="id_token" value="eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.sig" />
<input type="hidden" name="state" value="OpenIdConnect.AuthenticationProperties%3Dstate123" />
<input type="hidden" name="session_state" value="sess" />
<noscript><button>Continue</button></noscript>
</form>`;

function htmlResponse(body: string, status = 200, cookies: string[] = []): Response {
  const headers = new Headers({ "Content-Type": "text/html" });
  for (const c of cookies) headers.append("Set-Cookie", c);
  return new Response(body, { status, headers });
}

function redirectResponse(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ Location: location });
  for (const c of cookies) headers.append("Set-Cookie", c);
  return new Response(null, { status: 302, headers });
}

interface ScriptedStep {
  respond: (url: string, init?: RequestInit) => Response;
}

function scriptedFetch(steps: ScriptedStep[]): {
  fetchFn: typeof fetch;
  urls: string[];
  posts: Array<{ url: string; body: string }>;
} {
  let i = 0;
  const urls: string[] = [];
  const posts: Array<{ url: string; body: string }> = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const url = String(input);
    urls.push(url);
    if (init?.method === "POST") posts.push({ url, body: String(init.body) });
    const step = steps[i];
    i += 1;
    if (!step) throw new Error("no scripted step");
    return step.respond(url, init);
  };
  return { fetchFn, urls, posts };
}

const LOGIN_CONFIG = {
  baseUrl: "https://self.pgu.ac.ir",
  username: "user",
  password: "pass",
  referer: "https://self.pgu.ac.ir/",
};

function happyFlowSteps(): ScriptedStep[] {
  return [
    // GET / -> 302 authorize
    { respond: () => redirectResponse("https://self.pgu.ac.ir/identity/connect/authorize?x=1") },
    // GET authorize -> 302 login?signin
    { respond: () => redirectResponse("/identity/login?signin=abc123") },
    // GET login page -> 200 modelJson
    { respond: () => htmlResponse(LOGIN_PAGE_HTML, 200, ["idsrv.server=/Hkh8ab="]) },
    // POST login -> 302 authorize
    {
      respond: () =>
        redirectResponse("/identity/connect/authorize/callback?x=1", ["idsrv.session=abc"]),
    },
    // GET authorize callback -> 200 form_post page
    { respond: () => htmlResponse(FORM_POST_HTML) },
    // POST id_token to redirect_uri -> 302 /
    { respond: () => redirectResponse("/", ["JahangostarSetare=SESSION%2BVALUES;", "__RequestVerificationToken=rfq"]) },
    // GET / -> 200
    { respond: () => htmlResponse("<html>app</html>") },
  ];
}

// --- Parsers ----------------------------------------------------------------

describe("parseLoginModel", () => {
  it("extracts loginUrl and the anti-forgery field", () => {
    const model = parseLoginModel(LOGIN_PAGE_HTML);
    expect(model).not.toBeNull();
    expect(model?.loginUrl).toBe("/identity/login?signin=abc123");
    expect(model?.xsrfName).toBe("idsrv.xsrf");
    expect(model?.xsrfValue).toBe("xsrf-token-value");
  });

  it("decodes HTML entities in the JSON block", () => {
    const html = LOGIN_PAGE_HTML.replace("/identity/login?signin=abc123", "/identity/login?a=1&amp;b=2");
    expect(parseLoginModel(html)?.loginUrl).toBe("/identity/login?a=1&b=2");
  });

  it("returns null for a page without the model block", () => {
    expect(parseLoginModel("<html>other</html>")).toBeNull();
  });
});

describe("parseAutoPostForm", () => {
  it("extracts the action and hidden fields", () => {
    const form = parseAutoPostForm(FORM_POST_HTML);
    expect(form?.action).toBe("https://self.pgu.ac.ir/");
    expect(form?.fields["id_token"]).toContain("eyJ");
    expect(form?.fields["state"]).toContain("state123");
    expect(form?.fields["session_state"]).toBe("sess");
  });

  it("ignores non-hidden inputs", () => {
    const form = parseAutoPostForm('<form action="/x"><input type="text" name="u" /><input type="hidden" name="t" value="v" /></form>');
    expect(form?.fields).toEqual({ t: "v" });
  });
});

describe("CookieJar", () => {
  it("accumulates, replaces and deletes cookies", () => {
    const jar = new CookieJar();
    jar.absorb(htmlResponse("x", 200, ["a=1", "b=2"]));
    jar.absorb(htmlResponse("x", 200, ["a=3"]));
    expect(jar.header()).toBe("a=3; b=2");
    jar.absorb(htmlResponse("x", 200, ["b=; Expires=Thu, 01 Jan 1970 00:00:00 GMT"]));
    expect(jar.header()).toBe("a=3");
  });
});

// --- Full flow --------------------------------------------------------------

describe("loginPgu", () => {
  it("performs the full flow and returns the session cookie", async () => {
    const { fetchFn, urls, posts } = scriptedFetch(happyFlowSteps());
    const cookie = await loginPgu(LOGIN_CONFIG, fetchFn);

    expect(cookie).toContain("JahangostarSetare=SESSION%2BVALUES;");
    expect(cookie).toContain("__RequestVerificationToken=rfq");
    expect(cookie).toContain("idsrv.session=abc");

    // Credentials posted to the model's loginUrl with the xsrf field.
    expect(posts).toHaveLength(2);
    expect(urls[2]).toContain("/identity/login?signin=abc123");
    const loginBody = new URLSearchParams(posts[0]!.body);
    expect(loginBody.get("username")).toBe("user");
    expect(loginBody.get("password")).toBe("pass");
    expect(loginBody.get("idsrv.xsrf")).toBe("xsrf-token-value");

    // The id_token form is posted to the redirect URI.
    expect(posts[1]!.url).toBe("https://self.pgu.ac.ir/");
    expect(new URLSearchParams(posts[1]!.body).get("id_token")).toContain("eyJ");
  });

  it("rejects when the login page returns 200 after posting credentials", async () => {
    const steps = happyFlowSteps();
    steps[3] = { respond: () => htmlResponse(LOGIN_PAGE_HTML) }; // login failed
    const { fetchFn } = scriptedFetch(steps);
    await expect(loginPgu(LOGIN_CONFIG, fetchFn)).rejects.toMatchObject({
      name: "PguLoginFailedError",
      code: "LOGIN_REJECTED",
    });
  });

  it("rejects when the OIDC round-trip bounces back to the login page", async () => {
    const steps = happyFlowSteps();
    steps[4] = { respond: () => htmlResponse(LOGIN_PAGE_HTML) };
    const { fetchFn } = scriptedFetch(steps);
    await expect(loginPgu(LOGIN_CONFIG, fetchFn)).rejects.toMatchObject({ code: "LOGIN_REJECTED" });
  });

  it("reports a non-200 login page as LOGIN_PAGE", async () => {
    const { fetchFn } = scriptedFetch([
      { respond: () => redirectResponse("/identity/login?signin=abc") },
      { respond: () => redirectResponse("/identity/login?signin=abc") },
      { respond: () => htmlResponse("<html>gateway error</html>", 502) },
    ]);
    await expect(loginPgu(LOGIN_CONFIG, fetchFn)).rejects.toMatchObject({ code: "LOGIN_HTTP_502" });
  });

  it("reports a login page without modelJson as LOGIN_PAGE", async () => {
    const { fetchFn } = scriptedFetch([
      { respond: () => htmlResponse("<html>no model</html>") },
    ]);
    await expect(loginPgu(LOGIN_CONFIG, fetchFn)).rejects.toMatchObject({ code: "LOGIN_PAGE" });
  });
});

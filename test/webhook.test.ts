import { beforeEach, describe, expect, it } from "vitest";
import { Repository } from "../src/db/repository";
import { PguClientDisabledError } from "../src/pgu/client";
import { dispatchUpdate, handleWebhookRequest, type WebhookDeps } from "../src/telegram/webhook";
import {
  env,
  FakeTelegramNotifier,
  makeConfig,
  resetDb,
  stubClientThrowing,
  stubClientWith,
  unpublishedWeek,
} from "./helpers";

beforeEach(async () => {
  await resetDb();
});

/** Deps with the concrete fake notifier so tests can inspect recorded calls. */
type TestDeps = WebhookDeps & { telegram: FakeTelegramNotifier };

function makeDeps(over: Partial<WebhookDeps> = {}): TestDeps {
  const config = over.config ?? makeConfig();
  return {
    config,
    repo: new Repository(env.DB),
    db: env.DB,
    client: over.client ?? stubClientWith(unpublishedWeek),
    telegram: (over.telegram as FakeTelegramNotifier | undefined) ?? new FakeTelegramNotifier(),
    now: over.now ?? new Date("2026-11-30T12:00:00.000Z"),
  };
}

function webhookRequest(body: unknown, secret?: string): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (secret !== undefined) headers["X-Telegram-Bot-Api-Secret-Token"] = secret;
  return new Request("https://worker.example/telegram", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function updateFrom(chatId: number, text: string) {
  return {
    message: {
      message_id: 1,
      from: { id: chatId, username: "admin" },
      chat: { id: chatId, type: "private" },
      text,
    },
  };
}

describe("handleWebhookRequest — secret verification", () => {
  it("rejects requests without the webhook secret", async () => {
    const deps = makeDeps();
    const res = await handleWebhookRequest(webhookRequest(updateFrom(1001, "/start")), deps);
    expect(res.status).toBe(401);
    expect(deps.telegram.replies).toHaveLength(0);
  });

  it("rejects requests with a wrong webhook secret", async () => {
    const deps = makeDeps();
    const res = await handleWebhookRequest(
      webhookRequest(updateFrom(1001, "/start"), "wrong-secret"),
      deps,
    );
    expect(res.status).toBe(401);
    expect(deps.telegram.replies).toHaveLength(0);
  });

  it("rejects malformed JSON bodies", async () => {
    const deps = makeDeps();
    const res = await handleWebhookRequest(webhookRequest("{not json", "test-secret"), deps);
    expect(res.status).toBe(400);
  });

  it("accepts a correctly signed update and returns 200", async () => {
    const deps = makeDeps();
    const res = await handleWebhookRequest(
      webhookRequest(updateFrom(1001, "/help"), "test-secret"),
      deps,
    );
    expect(res.status).toBe(200);
    expect(deps.telegram.replies).toHaveLength(1);
    expect(deps.telegram.replies[0]).toMatchObject({ chatId: "1001" });
    expect(deps.telegram.replies[0]!.text).toContain("/check");
  });
});

describe("dispatchUpdate — server-side authorization", () => {
  it("blocks non-admin users and executes nothing", async () => {
    const deps = makeDeps();
    await dispatchUpdate(updateFrom(9999, "/pause"), deps);
    expect(deps.telegram.replies).toHaveLength(1);
    expect(deps.telegram.replies[0]!.text).toContain("غیرمجاز");
    // The pause flag must NOT have been set by the unauthorized attempt.
    expect(await deps.repo.getFlag("monitor_enabled")).toBeNull();
  });

  it("ignores updates without a text message", async () => {
    const deps = makeDeps();
    await dispatchUpdate({ message: { chat: { id: 1001, type: "private" } } }, deps);
    expect(deps.telegram.replies).toHaveLength(0);
  });

  it("answers unknown commands with a help hint", async () => {
    const deps = makeDeps();
    await dispatchUpdate(updateFrom(1001, "/launch"), deps);
    expect(deps.telegram.replies[0]!.text).toContain("نامشخص");
  });
});

describe("dispatchUpdate — admin commands", () => {
  it("/start shows the admin interface", async () => {
    const deps = makeDeps();
    await dispatchUpdate(updateFrom(1001, "/start"), deps);
    const text = deps.telegram.replies[0]!.text;
    expect(text).toContain("مانیتور غذای دانشگاه خلیج فارس");
    expect(text).toContain("/status");
    expect(text).toContain("/pause");
  });

  it("/pause and /resume toggle the persisted flag", async () => {
    const deps = makeDeps();
    await dispatchUpdate(updateFrom(1001, "/pause"), deps);
    expect(await deps.repo.getFlag("monitor_enabled")).toBe("false");
    expect(deps.telegram.replies[0]!.text).toContain("متوقف");

    await dispatchUpdate(updateFrom(1001, "/resume"), deps);
    expect(await deps.repo.getFlag("monitor_enabled")).toBe("true");
    expect(deps.telegram.replies[1]!.text).toContain("از سر گرفته شد");
  });

  it("/status reports monitor state", async () => {
    const deps = makeDeps();
    await dispatchUpdate(updateFrom(1001, "/status"), deps);
    const text = deps.telegram.replies[0]!.text;
    expect(text).toContain("وضعیت مانیتور");
    expect(text).toContain("هنوز اجرایی ثبت نشده است");
  });

  it("/check runs a forced monitoring cycle and summarizes the result", async () => {
    const deps = makeDeps();
    await dispatchUpdate(updateFrom(1001, "/check"), deps);
    expect(deps.telegram.replies).toHaveLength(1);
    const text = deps.telegram.replies[0]!.text;
    expect(text).toContain("بررسی انجام شد");
    // Unpublished baseline: 21 meals checked, no changes.
    expect(text).toContain("۲۱");
    expect(await deps.repo.getLastMonitorRun()).toMatchObject({ status: "success" });
  });

  it("/check surfaces a disabled live client instead of failing", async () => {
    const deps = makeDeps({
      config: makeConfig({ monitorEnabled: false, pgu: { ...makeConfig().pgu, enabled: false } }),
      client: stubClientThrowing(new PguClientDisabledError()),
    });
    await dispatchUpdate(updateFrom(1001, "/check"), deps);
    const text = deps.telegram.replies[0]!.text;
    expect(text).toContain("محدودیت");
    expect(text).toContain("disabled");
  });

  it("forwards command replies to the requesting admin chat only", async () => {
    const deps = makeDeps();
    await dispatchUpdate(updateFrom(2002, "/help"), deps);
    expect(deps.telegram.replies).toHaveLength(1);
    expect(deps.telegram.replies[0]!.chatId).toBe("2002");
  });
});

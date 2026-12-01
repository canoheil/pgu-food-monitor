import { beforeEach, describe, expect, it } from "vitest";
import { SELF, createScheduledController } from "cloudflare:test";
import worker from "../src/index";
import { handleScheduled } from "../src/scheduled";
import { Repository } from "../src/db/repository";
import { env, resetDb } from "./helpers";

beforeEach(async () => {
  await resetDb();
});

describe("HTTP routes", () => {
  it("GET /healthz returns ok", async () => {
    const res = await SELF.fetch("https://worker.example/healthz");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });

  it("GET /status returns monitor status JSON", async () => {
    const res = await SELF.fetch("https://worker.example/status");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("application/json");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      monitorEnabled: true, // MONITOR_ENABLED=true in wrangler.jsonc (approved live monitoring)
      paused: false,
      liveClientEnabled: true,
      lastRun: null,
      targetWeek: null,
    });
  });

  it("GET /status reflects persisted run and week data", async () => {
    const repo = new Repository(env.DB);
    const id = await repo.insertMonitorRun({ startedAt: "2026-11-30T10:00:00.000Z", status: "running" });
    await repo.completeMonitorRun(id, {
      completedAt: "2026-11-30T10:00:05.000Z",
      status: "auth_error",
      errorCode: "AUTH_401",
      mealsChecked: 0,
      changesDetected: 0,
    });
    await repo.upsertWeek({
      weekKey: "week:1405/09/08",
      startDate: "1405/09/08",
      endDate: "1405/09/14",
      firstSeenAt: "2026-11-30T10:00:00.000Z",
      lastCheckedAt: "2026-11-30T10:00:05.000Z",
      publicationStatus: "UNPUBLISHED",
    });
    await repo.setFlag("monitor_enabled", "false", "2026-11-30T10:00:00.000Z");

    const res = await SELF.fetch("https://worker.example/status");
    const body = (await res.json()) as {
      paused: boolean;
      lastRun: { status: string; errorCode: string } | null;
      targetWeek: { weekKey: string; publicationStatus: string } | null;
    };
    expect(body.paused).toBe(true);
    expect(body.lastRun).toMatchObject({ status: "auth_error", errorCode: "AUTH_401" });
    expect(body.targetWeek).toEqual({
      weekKey: "week:1405/09/08",
      start: "1405/09/08",
      end: "1405/09/14",
      publicationStatus: "UNPUBLISHED",
    });
  });

  it("rejects unknown routes", async () => {
    expect((await SELF.fetch("https://worker.example/nope")).status).toBe(404);
    expect((await SELF.fetch("https://worker.example/healthz", { method: "POST" })).status).toBe(404);
  });

  it("rejects unsigned Telegram webhook POSTs", async () => {
    const res = await SELF.fetch("https://worker.example/telegram", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: { chat: { id: 1001, type: "private" }, text: "/start" } }),
    });
    expect(res.status).toBe(401);
  });
});

describe("scheduled (cron) handler", () => {
  it("runs safely while monitoring is disabled and performs no upstream fetch", async () => {
    // The disabled gate short-circuits before any run is recorded; monitoring
    // is enabled in wrangler.jsonc, so the disabled path is exercised via an
    // explicit env override.
    await handleScheduled({ ...env, MONITOR_ENABLED: "false" });
    const repo = new Repository(env.DB);
    expect(await repo.getLastMonitorRun()).toBeNull();
    expect(await repo.getLatestWeek()).toBeNull();
    expect(await repo.getFlag("active_run_started_at")).toBe("");
  });

  it("is wired on the worker export", async () => {
    await worker.scheduled(createScheduledController(), { ...env, MONITOR_ENABLED: "false" });
    const repo = new Repository(env.DB);
    expect(await repo.getLastMonitorRun()).toBeNull();
  });
});

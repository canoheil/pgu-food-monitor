import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import type { Env } from "../src/env";

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: {} as D1Database,
    PGU_BASE_URL: "https://self.pgu.ac.ir",
    PGU_RESERVATION_PATH: "/api/v0/Reservation",
    PGU_REFERER: "https://self.pgu.ac.ir/",
    TELEGRAM_BOT_TOKEN: "test-token",
    TELEGRAM_WEBHOOK_SECRET: "test-secret",
    ADMIN_CHAT_IDS: "1001, 2002",
    MONITOR_ENABLED: "false",
    ...overrides,
  };
}

describe("loadConfig", () => {
  it("keeps monitoring disabled unless MONITOR_ENABLED is exactly 'true'", () => {
    expect(loadConfig(makeEnv({ MONITOR_ENABLED: "false" })).monitorEnabled).toBe(false);
    expect(loadConfig(makeEnv({ MONITOR_ENABLED: undefined })).monitorEnabled).toBe(false);
    expect(loadConfig(makeEnv({ MONITOR_ENABLED: "TRUE" })).monitorEnabled).toBe(false);
    expect(loadConfig(makeEnv({ MONITOR_ENABLED: "1" })).monitorEnabled).toBe(false);
    expect(loadConfig(makeEnv({ MONITOR_ENABLED: "true" })).monitorEnabled).toBe(true);
  });

  it("ties the live client's enabled flag to the monitor toggle", () => {
    expect(loadConfig(makeEnv({ MONITOR_ENABLED: "false" })).pgu.enabled).toBe(false);
    expect(loadConfig(makeEnv({ MONITOR_ENABLED: "true" })).pgu.enabled).toBe(true);
  });

  it("carries no query-parameter configuration (window is computed dynamically)", () => {
    const config = loadConfig(makeEnv());
    expect(config.pgu).not.toHaveProperty("lastdate");
    expect(config.pgu).not.toHaveProperty("navigation");
    expect(config.pgu).not.toHaveProperty("extraParams");
  });

  it("parses admin chat ids and fills defaults", () => {
    const config = loadConfig(makeEnv());
    expect(config.telegram.adminChatIds).toEqual(["1001", "2002"]);
    expect(config.telegram.apiBase).toBe("https://api.telegram.org");
    expect(config.reservationUrl).toBe("https://self.pgu.ac.ir/#!/Reservation");
    expect(config.lockMinutes).toBe(10);
  });

  it("tolerates missing optional telegram configuration", () => {
    const config = loadConfig(
      makeEnv({ TELEGRAM_BOT_TOKEN: undefined, ADMIN_CHAT_IDS: undefined }),
    );
    expect(config.telegram.token).toBe("");
    expect(config.telegram.adminChatIds).toEqual([]);
  });
});

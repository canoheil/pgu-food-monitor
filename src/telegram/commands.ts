import type { AppConfig } from "../config";
import { PguClient } from "../pgu/client";
import { Repository } from "../db/repository";
import type { TelegramNotifier } from "./notifications";
import { runMonitor, type MonitorResult } from "../monitor/runner";
import { toPersianDigits } from "../utils/persian";

export type CommandName = "start" | "status" | "check" | "pause" | "resume" | "help";

export interface CommandContext {
  db: D1Database;
  repo: Repository;
  config: AppConfig;
  client: PguClient;
  telegram: TelegramNotifier;
  now: Date;
}

export interface CommandResult {
  text: string;
}

const COMMANDS_LIST = [
  ["/start", "نمایش منوی مدیریت"],
  ["/status", "وضعیت مانیتور و آخرین بررسی"],
  ["/check", "اجرای دستی بررسی"],
  ["/pause", "توقف مانیتورینگ"],
  ["/resume", "ادامه مانیتورینگ"],
  ["/help", "راهنمای دستورات"],
] as const;

export function parseCommand(text: string): CommandName | null {
  const t = text.trim();
  if (!t.startsWith("/")) return null;
  const name = t.slice(1).split(/[\s@]/)[0]?.toLowerCase();
  const allowed: CommandName[] = ["start", "status", "check", "pause", "resume", "help"];
  return allowed.includes(name as CommandName) ? (name as CommandName) : null;
}

export async function runCommand(name: CommandName, ctx: CommandContext): Promise<CommandResult> {
  switch (name) {
    case "start":
      return cmdStart();
    case "help":
      return cmdHelp();
    case "status":
      return cmdStatus(ctx);
    case "pause":
      return cmdPause(ctx);
    case "resume":
      return cmdResume(ctx);
    case "check":
      return cmdCheck(ctx);
  }
}

function cmdStart(): CommandResult {
  return {
    text:
      "🤖 <b>مانیتور غذای دانشگاه خلیج فارس</b>\n\n" +
      "این ربات وضعیت انتشار برنامه غذایی و پنجره‌های رزرو را پایش می‌کند.\n\n" +
      cmdHelp().text,
  };
}

function cmdHelp(): CommandResult {
  const lines = COMMANDS_LIST.map(([c, d]) => `• <code>${c}</code> — ${d}`).join("\n");
  return { text: `📖 <b>دستورات موجود:</b>\n${lines}` };
}

async function cmdStatus(ctx: CommandContext): Promise<CommandResult> {
  const lastRun = await ctx.repo.getLastMonitorRun();
  const week = await ctx.repo.getLatestWeek();
  const pauseFlag = await ctx.repo.getFlag("monitor_enabled");

  const enabled = ctx.config.monitorEnabled;
  const paused = pauseFlag === "false";
  // "Live" means the client can make authenticated requests: either a static
  // session or account credentials for automated login are configured.
  const live =
    ctx.config.pgu.enabled &&
    (!!ctx.config.pgu.cookie || !!(ctx.config.pgu.login?.username && ctx.config.pgu.login?.password));

  const statusLine = [
    `🟢 مانیتور فعال: ${enabled ? "بله" : "خیر"}`,
    `⏸ متوقف‌شده: ${paused ? "بله" : "خیر"}`,
    `🔗 کلاینت زنده: ${live ? "آماده" : "غیرفعال"}`,
  ].join("\n");

  const runLine = lastRun
    ? [
        `• وضعیت: ${lastRun.status}${lastRun.error_code ? ` (${lastRun.error_code})` : ""}`,
        `• تکمیل: ${lastRun.completed_at ?? "—"}`,
        `• وعده‌ها بررسی‌شده: ${toPersianDigits(lastRun.meals_checked ?? 0)}`,
        `• تغییرات: ${toPersianDigits(lastRun.changes_detected ?? 0)}`,
      ].join("\n")
    : "• هنوز اجرایی ثبت نشده است.";

  const weekLine = week
    ? `📅 هفته هدف: ${toPersianDigits(week.week_key)}\n   (${toPersianDigits(week.start_date)} تا ${toPersianDigits(week.end_date)})\n   وضعیت انتشار: ${week.publication_status}`
    : "📅 هفته هدف: هنوز دریافت نشده است.";

  return {
    text: `📊 <b>وضعیت مانیتور</b>\n\n${statusLine}\n\n🧾 <b>آخرین اجرا:</b>\n${runLine}\n\n${weekLine}`,
  };
}

async function cmdPause(ctx: CommandContext): Promise<CommandResult> {
  await ctx.repo.setFlag("monitor_enabled", "false", ctx.now.toISOString());
  return { text: "⏸ مانیتورینگ متوقف شد. با <code>/resume</code> دوباره فعال کنید." };
}

async function cmdResume(ctx: CommandContext): Promise<CommandResult> {
  await ctx.repo.setFlag("monitor_enabled", "true", ctx.now.toISOString());
  return { text: "▶️ مانیتورینگ از سر گرفته شد." };
}

async function cmdCheck(ctx: CommandContext): Promise<CommandResult> {
  const result = await runMonitor({
    db: ctx.db,
    client: ctx.client,
    telegram: ctx.telegram,
    config: ctx.config,
    now: ctx.now,
    force: true,
  });
  return { text: summarizeCheck(result) };
}

function summarizeCheck(r: MonitorResult): string {
  if (r.skipped) {
    return `⏭ بررسی انجام نشد (وضعیت: ${r.status}${r.errorCode ? ` / ${r.errorCode}` : ""}).`;
  }
  if (r.status === "disabled" || r.status === "auth_missing" || r.status === "auth_error") {
    return `🔐 بررسی با محدودیت مواجه شد: ${r.status}${r.errorCode ? ` (${r.errorCode})` : ""}.\nکلاینت زنده هنوز فعال نیست یا احراز هویت نیازمند توجه است.`;
  }
  if (r.status !== "success") {
    return `⚠️ بررسی با خطا مواجه شد: ${r.status}${r.errorCode ? ` (${r.errorCode})` : ""}.`;
  }
  if (r.changesDetected > 0) {
    return `✅ بررسی انجام شد. ${toPersianDigits(r.mealsChecked)} وعده بررسی شد و ${toPersianDigits(r.changesDetected)} تغییر شناسایی و اطلاع‌رسانی گردید.`;
  }
  return `✅ بررسی انجام شد. ${toPersianDigits(r.mealsChecked)} وعده بررسی شد و تغییری شناسایی نشد.`;
}

/** Server-side authorization helpers for the Telegram admin interface. */

export function parseAdminChatIds(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Only explicitly configured admin chat ids may control the monitor. */
export function isAuthorizedUser(chatId: string, adminChatIds: string[]): boolean {
  return adminChatIds.includes(chatId);
}

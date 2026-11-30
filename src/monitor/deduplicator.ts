import type { Repository } from "../db/repository";
import type { NotificationEventRecord } from "./types";

/**
 * Drop events whose `event_key` has already been recorded as handled
 * (delivered or pending). Only events that have never been recorded, or that
 * previously FAILED delivery, are treated as new. This guarantees that retries
 * and Worker restarts never produce duplicate Telegram messages.
 */
export async function deduplicateEvents(
  repo: Repository,
  events: NotificationEventRecord[],
): Promise<NotificationEventRecord[]> {
  const result: NotificationEventRecord[] = [];
  for (const ev of events) {
    const existing = await repo.getNotificationEvent(ev.event_key);
    if (existing && existing.delivery_status !== "failed") {
      continue;
    }
    result.push(ev);
  }
  return result;
}

import type { NotificationCategory } from "../../app/store.js";

/** Stable local categories for notifications actually received by this client. */
export function notificationCategory(type: string): NotificationCategory {
  if (/^bet\.|^round\./.test(type)) return "bets";
  if (/^wallet\./.test(type)) return "wallet";
  if (/^vip\./.test(type)) return "vip";
  if (/^responsible-gaming/.test(type)) return "safety";
  return "system";
}

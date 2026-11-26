import { createSlice, type PayloadAction } from "@reduxjs/toolkit";

/**
 * In-app notifications and reminders (#3, #7).
 *
 * Built on the existing socket.io + Redux infrastructure — no new backend
 * contracts needed. The client listens for server-emitted notification events
 * (`notification:*`) that the realtime service already forwards. Each
 * notification is stored locally so a player can review them later from the
 * notification bell in the shell.
 *
 * Notification types:
 *  - bet.accepted    — your bet was accepted by the server
 *  - bet.cashed_out  — you cashed out; payout credited
 *  - bet.rejected    — your bet was refused (reason included)
 *  - round.crashed   — the round you bet on crashed at X×
 *  - wallet.update   — balance changed (deposit credited, withdrawal processed)
 *  - vip.claimed     — rakeback claimed successfully
 *  - responsible-gaming — a limit was changed or self-exclusion applied
 */
export type NotificationType =
  | "bet.accepted"
  | "bet.cashed_out"
  | "bet.rejected"
  | "round.crashed"
  | "wallet.update"
  | "vip.claimed"
  | "responsible-gaming"
  | "system";

export interface AppNotification {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  at: number;
  read: boolean;
  link?: string; // optional deep link, e.g. "/history", "/vip", "/support"
}

interface NotificationState {
  items: AppNotification[];
  unreadCount: number;
  /**
   * Local, per-session mute list. There is no profile/preferences endpoint, so
   * this is deliberately client-only and is never presented as synced across
   * devices.
   */
  mutedTypes: NotificationType[];
}

const MAX_NOTIFICATIONS = 200;

const initialState: NotificationState = {
  items: [],
  unreadCount: 0,
  mutedTypes: [],
};

function isMuted(state: NotificationState, type: NotificationType): boolean {
  return state.mutedTypes.includes(type);
}

const slice = createSlice({
  name: "notification",
  initialState,
  reducers: {
    /**
     * Add a new notification from a server event. Caps at MAX_NOTIFICATIONS so
     * the list cannot grow without bound. Bumps unreadCount.
     */
    added(state, action: PayloadAction<AppNotification>) {
      // Muted types are dropped at the boundary: they must not be stored and
      // later surface through a backfill or an unread count.
      if (isMuted(state, action.payload.type)) return;
      state.items.unshift(action.payload);
      if (state.items.length > MAX_NOTIFICATIONS) {
        state.items.pop();
      }
      if (!action.payload.read) {
        state.unreadCount += 1;
      }
    },
    /** Toggle a local mute for one notification type (never sent to a server). */
    typeToggled(state, action: PayloadAction<NotificationType>) {
      const index = state.mutedTypes.indexOf(action.payload);
      if (index >= 0) state.mutedTypes.splice(index, 1);
      else state.mutedTypes.push(action.payload);
    },
    /** Mark a single notification as read. Decrements unreadCount. */
    read(state, action: PayloadAction<{ id: string }>) {
      const existing = state.items.find((i) => i.id === action.payload.id);
      if (existing && !existing.read) {
        existing.read = true;
        state.unreadCount = Math.max(0, state.unreadCount - 1);
      }
    },
    /** Mark all notifications as read. Resets unreadCount. */
    readAll(state) {
      for (const item of state.items) {
        item.read = true;
      }
      state.unreadCount = 0;
    },
    /** Clear all notifications. */
    cleared(state) {
      state.items = [];
      state.unreadCount = 0;
    },
    /** Replace the entire list (used on backfill from connection:ready). */
    replaced(state, action: PayloadAction<AppNotification[]>) {
      state.items = action.payload.filter((i) => !isMuted(state, i.type)).slice(0, MAX_NOTIFICATIONS);
      state.unreadCount = state.items.filter((i) => !i.read).length;
    },
  },
});

export const { added, read, readAll, cleared, replaced, typeToggled } = slice.actions;
export const notificationReducer = slice.reducer;
export default slice.reducer;
export type { NotificationState };

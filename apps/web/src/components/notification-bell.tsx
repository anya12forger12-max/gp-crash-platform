import { useCallback } from "react";
import { useDispatch, useSelector } from "react-redux";
import { Badge } from "@gp/ui";
import { Bell } from "lucide-react";
import { notificationReadAll, type RootState } from "../app/store.js";

/**
 * Notification bell — lives in the app shell header. Shows unread count badge
 * and opens the notification panel.
 */
export function NotificationBell() {
  const dispatch = useDispatch();
  const unreadCount = useSelector((s: RootState) => s.notification.unreadCount);

  const markAllRead = useCallback(() => {
    dispatch(notificationReadAll());
  }, [dispatch]);

  return (
    <button
      type="button"
      aria-label="Notifications"
      aria-controls="notification-panel"
      aria-expanded="false"
      onClick={markAllRead}
      className="relative flex h-11 w-11 items-center justify-center rounded-[var(--radius-input)] text-[var(--text)] hover:bg-[var(--surface-2)]"
    >
      <Bell size={20} />
      {unreadCount > 0 ? (
        <Badge tone="danger" className="absolute -top-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full text-[var(--text-xs)] font-bold pointer-events-none">
          {unreadCount > 9 ? "9+" : unreadCount}
        </Badge>
      ) : null}
    </button>
  );
}

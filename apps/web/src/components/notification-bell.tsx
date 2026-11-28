import { useSelector } from "react-redux";
import { Badge } from "@gp/ui";
import { Bell } from "lucide-react";
import type { RootState } from "../app/store.js";

/**
 * Notification bell — lives in the app shell header. Opens the notification
 * panel; the panel itself marks everything read when it becomes visible.
 */
export function NotificationBell({
  onOpen,
  expanded = false,
}: {
  onOpen: () => void;
  expanded?: boolean;
}) {
  const unreadCount = useSelector((s: RootState) => s.notification.unreadCount);

  return (
    <button
      type="button"
      aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"}
      aria-controls="notification-panel"
      aria-expanded={expanded}
      onClick={onOpen}
      className="glass relative grid h-11 w-11 shrink-0 place-items-center rounded-[var(--radius-input)] text-[var(--text)] transition-colors hover:border-[var(--primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]"
    >
      <Bell size={20} />
      {unreadCount > 0 ? (
        <Badge
          tone="danger"
          className="pointer-events-none absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full px-0 text-[var(--text-xs)] font-bold"
        >
          {unreadCount > 9 ? "9+" : unreadCount}
        </Badge>
      ) : null}
    </button>
  );
}

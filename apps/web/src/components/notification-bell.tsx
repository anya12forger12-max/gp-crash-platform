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
      aria-label="Notifications"
      aria-controls="notification-panel"
      aria-expanded={expanded}
      onClick={onOpen}
      className="glass relative grid h-11 w-11 place-items-center rounded-[var(--radius-input)] text-[var(--text-muted)] transition-colors hover:bg-[var(--casino-gold)] border border-[var(--casino-gold-border)]"
    >
      <Bell size={20} className="text-[var(--casino-gold)]" />
      {unreadCount > 0 ? (
        <Badge
          className="pointer-events-none absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full px-0 text-[var(--casino-gold)] font-bold bg-[var(--casino-neon-red)]"
        >
          {unreadCount > 9 ? "9+" : unreadCount}
        </Badge>
      ) : null}
    </button>
  );
}

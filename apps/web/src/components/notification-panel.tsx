import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { Badge, Button, EmptyState, SectionTitle, useDialogFocus } from "@gp/ui";
import { X } from "lucide-react";
import { notificationReadAll, type AppNotification, type RootState } from "../app/store.js";

/**
 * Notification panel — slides in from the bell. Shows all notifications with
 * read/unread states and deep links to the relevant screen.
 */
export function NotificationPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const focusRef = useDialogFocus(open, onClose);
  const notifications = useSelector((s: RootState) => s.notification.items);
  const unreadCount = useSelector((s: RootState) => s.notification.unreadCount);

  const followLink = (link?: string) => {
    if (!link) return;
    // Notification links are internal paths; reject protocol-relative or
    // absolute URLs so a crafted notification cannot navigate off-app.
    if (!link.startsWith("/") || link.startsWith("//")) return;
    navigate(link);
  };

  useEffect(() => {
    if (!open) return;
    dispatch(notificationReadAll());
  }, [open, dispatch]);

  const typeIcon = (type: string) => {
    switch (type) {
      case "bet.accepted":
        return "✅";
      case "bet.cashed_out":
        return "💰";
      case "bet.rejected":
        return "❌";
      case "round.crashed":
        return "💥";
      case "wallet.update":
        return "🏦";
      case "vip.claimed":
        return "🎁";
      case "responsible-gaming":
        return "🛡️";
      default:
        return "📢";
    }
  };

  const formatTime = (at: number) => {
    const d = new Date(at);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  };

  return (
    <div
      ref={focusRef}
      tabIndex={-1}
      id="notification-panel"
      role="dialog"
      aria-modal="true"
      aria-label="Notifications"
      className={`
        fixed inset-0 z-50 ${open ? "flex" : "hidden"}
      `}
    >
      <button
        type="button"
        aria-label="Close notifications"
        tabIndex={-1}
        onClick={onClose}
        className="absolute inset-0 bg-black/60"
      />
      <div
        className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l border-[var(--border)] bg-[var(--surface)] shadow-xl"
        style={{ animation: "sheet-in var(--dur-sheet) var(--ease)" }}
      >
        <div className="safe-top flex items-center justify-between border-b border-[var(--border)] p-4">
          <SectionTitle>Notifications</SectionTitle>
          <button
            type="button"
            aria-label="Close panel"
            onClick={onClose}
            className="flex h-10 w-10 items-center justify-center rounded-[var(--radius-input)] text-[var(--text-muted)] hover:bg-[var(--surface-2)]"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {notifications.length === 0 ? (
            <EmptyState icon="📭" title="No notifications" message="Your activity will appear here." />
          ) : (
            <div className="flex flex-col gap-3">
              {notifications.map((n: AppNotification) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => {
                    dispatch({ type: "notification/read", payload: { id: n.id } });
                    followLink(n.link);
                    onClose();
                  }}
                  className={`
                    flex items-start gap-3 rounded-[var(--radius-input)] border p-3 text-left transition-colors
                    ${n.read ? "bg-[var(--surface-2)]" : "bg-[color-mix(in_srgb,var(--primary)_8%,transparent)] border-[var(--border)]"}
                  `}
                >
                  <span aria-hidden className="shrink-0 text-lg">{typeIcon(n.type)}</span>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start gap-1">
                      <span className="text-[var(--text-sm)] font-semibold text-[var(--text)]">
                        {n.title}
                      </span>
                      {!n.read ? (
                        <Badge tone="danger" className="ml-1">new</Badge>
                      ) : null}
                    </div>
                    <p className="mt-1 text-[var(--text-xs)] text-[var(--text-muted)] leading-relaxed">
                      {n.body}
                    </p>
                    <p className="mt-1 text-[var(--text-xs)] text-[var(--text-muted)]">
                      {formatTime(n.at)}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="safe-bottom border-t border-[var(--border)] p-3 bg-[var(--surface)]">
          <Button
            fullWidth
            onClick={() => {
              dispatch(notificationReadAll());
              onClose();
            }}
            disabled={unreadCount === 0}
          >
            Mark all as read
          </Button>
        </div>
      </div>
    </div>
  );
}

export type { AppNotification };

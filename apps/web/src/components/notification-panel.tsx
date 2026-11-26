import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { Badge, Button, EmptyState, SectionTitle, useDialogFocus } from "@gp/ui";
import { X } from "lucide-react";
import {
  notificationCleared,
  notificationReadAll,
  notificationTypeToggled,
  type AppNotification,
  type NotificationType,
  type RootState,
} from "../app/store.js";

const NOTIFICATION_TYPES: ReadonlyArray<{ value: NotificationType; label: string }> = [
  { value: "bet.accepted", label: "Bet accepted" },
  { value: "bet.cashed_out", label: "Cash-outs" },
  { value: "bet.rejected", label: "Bet rejected" },
  { value: "round.crashed", label: "Round crashes" },
  { value: "wallet.update", label: "Wallet updates" },
  { value: "vip.claimed", label: "VIP claims" },
  { value: "responsible-gaming", label: "Responsible gaming" },
  { value: "system", label: "System" },
];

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
  const mutedTypes = useSelector((s: RootState) => s.notification.mutedTypes);
  const [showPreferences, setShowPreferences] = useState(false);

  const followLink = (link?: string) => {
    if (!link) return;
    // Notification links are internal paths; reject protocol-relative or
    // absolute URLs so a crafted notification cannot navigate off-app.
    if (!link.startsWith("/") || link.startsWith("//")) return;
    navigate(link);
  };

  // Unread state is snapshotted while the panel is open; only the explicit
  // "Mark all as read" action (or tapping a notification) clears it.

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
        className="gp-backdrop absolute inset-0 bg-black/60"
      />
      <div
        className="gp-enter fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l border-[var(--border)] bg-[var(--surface)] shadow-xl"
      >
        <div className="safe-top flex items-center justify-between border-b border-[var(--border)] p-4">
          <SectionTitle>Notifications</SectionTitle>
          <button
            type="button"
            aria-label="Close panel"
            onClick={onClose}
            className="gp-pressable gp-focus-ring flex h-11 w-11 items-center justify-center rounded-[var(--radius-input)] text-[var(--text-muted)] hover:bg-[var(--surface-2)]"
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
                    gp-pressable gp-focus-ring flex min-h-11 items-start gap-3 rounded-[var(--radius-input)] border p-3 text-left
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

        <div className="border-t border-[var(--border)] p-3">
          <button
            type="button"
            aria-expanded={showPreferences}
            aria-controls="notification-preferences"
            onClick={() => setShowPreferences((v) => !v)}
            className="gp-focus-ring gp-pressable flex min-h-11 w-full items-center justify-between rounded-[var(--radius-input)] px-2 text-left text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-2)]"
          >
            Notification preferences
            <span aria-hidden>{showPreferences ? "−" : "+"}</span>
          </button>
          {showPreferences ? (
            <fieldset id="notification-preferences" className="mt-2 flex flex-col gap-1">
              <legend className="sr-only">Notification types to receive</legend>
              <p className="mb-1 text-[var(--text-xs)] text-[var(--text-muted)]">
                Local to this session. There is no server preference to sync.
              </p>
              {NOTIFICATION_TYPES.map(({ value, label }) => (
                <label
                  key={value}
                  className="flex min-h-11 items-center gap-3 rounded-[var(--radius-input)] px-2 text-sm hover:bg-[var(--surface-2)]"
                >
                  <input
                    type="checkbox"
                    checked={!mutedTypes.includes(value)}
                    onChange={() => dispatch(notificationTypeToggled(value))}
                    className="h-5 w-5 accent-[var(--primary)]"
                  />
                  <span>{label}</span>
                </label>
              ))}
            </fieldset>
          ) : null}
        </div>

        <div className="safe-bottom flex gap-2 border-t border-[var(--border)] p-3 bg-[var(--surface)]">
          <Button
            fullWidth
            variant="ghost"
            onClick={() => {
              dispatch(notificationReadAll());
              onClose();
            }}
            disabled={unreadCount === 0}
          >
            Mark all as read
          </Button>
          <Button
            fullWidth
            variant="danger"
            onClick={() => dispatch(notificationCleared())}
            disabled={notifications.length === 0}
          >
            Clear all
          </Button>
        </div>
      </div>
    </div>
  );
}

export type { AppNotification };

import { useDispatch, useSelector } from "react-redux";
import { useNavigate } from "react-router-dom";
import { Badge, Button, EmptyState } from "@gp/ui";
import { notificationReadAll, notificationRead, type AppNotification, type RootState } from "../app/store.js";

const TYPE_ICON: Record<string, string> = {
  "bet.accepted": "✅",
  "bet.cashed_out": "💰",
  "bet.rejected": "❌",
  "round.crashed": "💥",
  "wallet.update": "🏦",
  "vip.claimed": "🎁",
  "responsible-gaming": "🛡️",
};

function formatTime(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/**
 * The notification content, independent of how it is presented. The bell opens
 * this inside a fixed sheet; /notifications renders the same content as a normal
 * page. Keeping one implementation prevents the two views from drifting and
 * avoids the old full-page route rendering a modal with a no-op close button.
 */
export function NotificationList({ onNavigate }: { onNavigate?: () => void }) {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const notifications = useSelector((s: RootState) => s.notification.items);
  const unreadCount = useSelector((s: RootState) => s.notification.unreadCount);

  const open = (n: AppNotification) => {
    dispatch(notificationRead({ id: n.id }));
    onNavigate?.();
    if (!n.link) return;
    // Notification links are in-app routes. Resolve them against our own
    // origin and refuse off-site destinations: a notification whose link was
    // replaced with an external URL must not become an open redirect. A
    // client-side navigate also avoids re-running splash/version checks.
    let target: URL;
    try {
      target = new URL(n.link, globalThis.location?.origin ?? "http://localhost");
    } catch {
      return;
    }
    if (target.origin !== globalThis.location?.origin) return;
    navigate(`${target.pathname}${target.search}${target.hash}`);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {notifications.length === 0 ? (
          <EmptyState icon="📭" title="No notifications" message="Your activity will appear here." />
        ) : (
          <div className="flex flex-col gap-3">
            {notifications.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => open(n)}
                className={`flex min-h-[var(--tap-min)] items-start gap-3 rounded-[var(--radius-input)] border p-3 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)] ${
                  n.read
                    ? "bg-[var(--surface-2)]"
                    : "border-[var(--border)] bg-[color-mix(in_srgb,var(--primary)_8%,transparent)]"
                }`}
              >
                <span aria-hidden className="shrink-0 text-lg">{TYPE_ICON[n.type] ?? "📢"}</span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-start gap-1">
                    <span className="text-[var(--text-sm)] font-semibold text-[var(--text)]">{n.title}</span>
                    {!n.read ? <Badge tone="danger" className="ml-1">new</Badge> : null}
                  </span>
                  <span className="mt-1 block text-[var(--text-xs)] leading-relaxed text-[var(--text-muted)]">
                    {n.body}
                  </span>
                  <span className="mt-1 block text-[var(--text-xs)] text-[var(--text-muted)]">
                    {formatTime(n.at)}
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="safe-bottom border-t border-[var(--border)] bg-[var(--surface)] p-3">
        <Button fullWidth onClick={() => dispatch(notificationReadAll())} disabled={unreadCount === 0}>
          Mark all as read
        </Button>
      </div>
    </div>
  );
}

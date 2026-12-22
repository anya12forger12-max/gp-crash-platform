import { useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useNavigate } from "react-router-dom";
import { Badge, Button, EmptyState } from "@gp/ui";
import { Bell, CircleCheck, CircleX, Gift, Inbox, Rocket, ShieldCheck, Wallet } from "lucide-react";
import {
  categoryMuteToggled,
  notificationRead,
  notificationReadAll,
  NOTIFICATION_CATEGORIES,
  type AppNotification,
  type NotificationCategory,
  type RootState,
} from "../app/store.js";
import { isRegisteredRoute } from "../features/command/command-registry.js";
import { notificationCategory } from "../features/command/notification-category.js";

const TYPE_ICON: Record<string, typeof Bell> = {
  "bet.accepted": CircleCheck,
  "bet.cashed_out": Rocket,
  "bet.rejected": CircleX,
  "round.crashed": Rocket,
  "wallet.update": Wallet,
  "vip.claimed": Gift,
  "responsible-gaming": ShieldCheck,
};

function TypeIcon({ type }: { type: string }) {
  const Icon = TYPE_ICON[type] ?? Bell;
  return <Icon size={18} strokeWidth={1.8} aria-hidden />;
}

type Filter = "all" | "unread" | NotificationCategory;
const CATEGORY_LABEL: Record<NotificationCategory, string> = {
  bets: "Bets",
  wallet: "Wallet",
  vip: "VIP",
  safety: "Safety",
  system: "System",
};

/** Relative label plus the exact timestamp for assistive tech / hover. */
function formatTime(at: number): string {
  const diff = Math.max(0, Date.now() - at);
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (diff < 604_800_000) return `${Math.floor(diff / 86_400_000)}d ago`;
  return new Date(at).toLocaleDateString();
}

/**
 * The notification content, independent of how it is presented. The bell opens
 * this inside a fixed sheet; /notifications renders the same content as a page.
 */
export function NotificationList({ onNavigate }: { onNavigate?: () => void }) {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const notifications = useSelector((s: RootState) => s.notification.items);
  const muted = useSelector((s: RootState) => s.preferences.mutedCategories);
  const [filter, setFilter] = useState<Filter>("all");
  const [showPreferences, setShowPreferences] = useState(false);

  // Muting is a local view preference. It never stops delivery or changes the
  // stored notification: the item is still visible under "All" and in Safety.
  const visible = notifications.filter((n) => {
    if (muted.includes(notificationCategory(n.type)) && filter !== "safety") return false;
    if (filter === "all") return true;
    if (filter === "unread") return !n.read;
    return notificationCategory(n.type) === filter;
  });
  const unread = visible.filter((n) => !n.read).length;

  /** Links come from server events; only registered in-app routes are opened. */
  const open = (n: AppNotification) => {
    dispatch(notificationRead({ id: n.id }));
    onNavigate?.();
    if (!n.link) return;
    // Links arrive from server events. Resolve against our own origin, refuse
    // off-site destinations, and only navigate to a registered in-app route.
    let target: URL;
    try {
      target = new URL(n.link, globalThis.location?.origin ?? "http://localhost");
    } catch {
      return;
    }
    if (target.origin !== globalThis.location?.origin) return;
    const route = `${target.pathname}${target.search}${target.hash}`;
    // The registry owns pathnames; query/hash params stay client-local so a
    // deep link like /wallet?tab=history#top is still an in-app navigation.
    if (isRegisteredRoute(target.pathname) || isRegisteredRoute(route)) navigate(route);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Filter notifications">
          {(["all", "unread", ...NOTIFICATION_CATEGORIES] as Filter[]).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={filter === option}
              onClick={() => setFilter(option)}
              className={`min-h-9 rounded-full border px-3 text-[var(--text-xs)] font-bold transition-colors ${
                filter === option
                  ? "border-[var(--primary)] bg-[color-mix(in_srgb,var(--primary)_16%,transparent)] text-[var(--primary)]"
                  : "border-[var(--hairline)] text-[var(--text-muted)] hover:border-[var(--primary)]"
              }`}
            >
              {option === "all" ? "All" : option === "unread" ? `Unread (${unread})` : CATEGORY_LABEL[option]}
            </button>
          ))}
        </div>

        {visible.length === 0 ? (
          <EmptyState
            icon={<Inbox size={28} aria-hidden />}
            title={filter === "unread" ? "Nothing unread" : "No notifications here"}
            message="Notifications are created by real events from this session. Nothing is simulated."
          />
        ) : (
          <ul className="flex flex-col gap-2">
            {visible.map((n) => (
              <li key={n.id} style={{ animation: "fade-in 180ms ease-out" }}>
                <button
                  type="button"
                  onClick={() => open(n)}
                  className={`flex min-h-[var(--tap-min)] w-full items-start gap-3 rounded-[var(--radius-input)] border p-3 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)] ${
                    n.read
                      ? "border-[var(--hairline)] bg-[var(--surface-2)]"
                      : "border-[color-mix(in_srgb,var(--primary)_35%,transparent)] bg-[color-mix(in_srgb,var(--primary)_8%,transparent)]"
                  }`}
                >
                  <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[color-mix(in_srgb,var(--cyan)_10%,transparent)] text-[var(--cyan)]"><TypeIcon type={n.type} /></span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-start gap-2">
                      <span className="text-[var(--text-sm)] font-semibold text-[var(--text)]">{n.title}</span>
                      {!n.read ? <Badge tone="info">new</Badge> : null}
                    </span>
                    <span className="mt-1 block text-[var(--text-xs)] leading-relaxed text-[var(--text-muted)]">{n.body}</span>
                    <span className="mt-2 flex flex-wrap items-center gap-2 text-[10px] text-[var(--text-muted)]">
                      <Badge tone="neutral">{CATEGORY_LABEL[notificationCategory(n.type)]}</Badge>
                      <time dateTime={new Date(n.at).toISOString()} title={new Date(n.at).toLocaleString()}>
                        {formatTime(n.at)}
                      </time>
                      {n.read ? <span>Read</span> : <span>Unread</span>}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-4 border-t border-[var(--hairline)] pt-3">
          <button
            type="button"
            aria-expanded={showPreferences}
            onClick={() => setShowPreferences((open) => !open)}
            className="min-h-11 text-[var(--text-sm)] font-semibold text-[var(--primary)]"
          >
            Notification preferences
          </button>
          {showPreferences ? (
            <div className="mt-2 grid gap-2">
              {NOTIFICATION_CATEGORIES.map((category) => {
                const isSafety = category === "safety";
                const mutedHere = muted.includes(category);
                return (
                  <label
                    key={category}
                    className={`flex min-h-11 items-center justify-between gap-3 rounded-lg border border-[var(--hairline)] px-3 text-[var(--text-sm)] ${
                      isSafety ? "opacity-70" : ""
                    }`}
                  >
                    <span>
                      {CATEGORY_LABEL[category]}
                      {isSafety ? <span className="ml-2 text-[10px] text-[var(--text-muted)]">always shown</span> : null}
                    </span>
                    <input
                      type="checkbox"
                      checked={isSafety ? false : !mutedHere}
                      disabled={isSafety}
                      aria-label={`Show ${CATEGORY_LABEL[category]} notifications`}
                      onChange={() => dispatch(categoryMuteToggled(category))}
                      className="h-5 w-5 accent-[var(--primary)]"
                    />
                  </label>
                );
              })}
              <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
                Preferences are stored on this device. They hide categories in this view only; they do not block security notices or change server delivery.
              </p>
            </div>
          ) : null}
        </div>
      </div>

      <div className="safe-bottom border-t border-[var(--border)] bg-[var(--surface)] p-3">
        <Button fullWidth onClick={() => dispatch(notificationReadAll())} disabled={unread === 0}>
          Mark all as read
        </Button>
      </div>
    </div>
  );
}

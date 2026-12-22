import { useEffect, useState } from "react";
import { useGameStore } from "../lib/store";
import {
  enableNativePush,
  enableWebPush,
  isNativePlatform,
  syncReadState,
  updatePushPreferences,
  webPushSupported,
  getPushPrefs,
  setPushPrefs,
  type PushPreferences,
  type PushResult,
} from "../lib/push";

const PUSH_MESSAGES: Record<PushResult, string> = {
  enabled: "Push notifications enabled.",
  denied: "Permission denied - enable notifications in your browser or app settings.",
  unsupported: "This device does not support push notifications.",
  unconfigured: "Push is not configured on this server (missing VAPID key).",
  error: "Could not enable push notifications.",
};

export function NotificationCenter({ onClose }: { onClose: () => void }) {
  const notifications = useGameStore((s) => s.notifications);
  const unread = useGameStore((s) => s.notificationsUnread);
  const playerId = useGameStore((s) => s.playerId);
  const markRead = useGameStore((s) => s.markNotificationsRead);
  const [pushResult, setPushResult] = useState<PushResult | null>(null);
  const [prefs, setPrefsState] = useState<PushPreferences>(() => getPushPrefs());

  // Opening the center marks everything as read (locally and persisted).
  useEffect(() => {
    if (unread > 0) {
      markRead();
      if (playerId) void syncReadState(playerId);
    }
    // Runs once per open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const native = isNativePlatform();
  const canEnablePush = native || webPushSupported();

  const applyPrefs = (next: PushPreferences) => {
    setPushPrefs(next);
    setPrefsState(next);
    if (playerId) void updatePushPreferences(playerId, next);
  };

  const onEnablePush = async () => {
    setPushResult(native ? await enableNativePush(playerId) : await enableWebPush(playerId));
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Notifications" style={{ maxWidth: 520 }}>
        <div className="close-row">
          <h2>Notifications</h2>
          <button className="modal-close" onClick={onClose} aria-label="Close">×</button>
        </div>

        {canEnablePush && (
          <button className="action-btn bet" style={{ width: "100%", marginBottom: 12 }} onClick={onEnablePush}>
            ENABLE PUSH NOTIFICATIONS
          </button>
        )}
        {pushResult && (
          <p
            style={{
              fontSize: 12,
              color: pushResult === "enabled" ? "var(--win)" : "var(--crash)",
              margin: "0 0 12px",
            }}
          >
            {PUSH_MESSAGES[pushResult]}
          </p>
        )}

        <div style={{ marginBottom: 12 }}>
          <div style={{ fontSize: 14, color: "var(--text-muted)", marginBottom: 4 }}>
            Push categories
          </div>
          <label style={{ fontSize: 14, color: "var(--text)" }}>
            <input
              type="checkbox"
              checked={prefs.appUpdates}
              onChange={(e) => applyPrefs({ ...prefs, appUpdates: e.target.checked })}
            /> App updates
          </label>
          <label style={{ fontSize: 14, color: "var(--text)" }}>
            <input
              type="checkbox"
              checked={prefs.accountSecurity}
              onChange={(e) => applyPrefs({ ...prefs, accountSecurity: e.target.checked })}
            /> Account security alerts
          </label>
        </div>

        {notifications.length === 0 ? (
          <p style={{ color: "var(--text-muted)", fontSize: 13 }}>No notifications yet.</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: "55vh", overflowY: "auto" }}>
            {notifications.map((n) => (
              <div key={n.id} className="verify-result" style={{ opacity: n.read ? 0.75 : 1 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                  <b>{n.title}</b>
                  <span style={{ color: "var(--text-muted)", fontSize: 11, whiteSpace: "nowrap" }}>
                    {new Date(n.time).toLocaleTimeString()}
                  </span>
                </div>
                <div style={{ fontSize: 13 }}>{n.body}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

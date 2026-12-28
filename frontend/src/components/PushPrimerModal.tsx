import { useState } from "react";
import { getPushPrefs, setPushPrefs, type PushPreferences } from "../lib/push";

export function PushPrimerModal({
  onAllow,
  onDecline,
}: {
  onAllow: () => void;
  onDecline: () => void;
}) {
  const [prefs, setPrefs] = useState<PushPreferences>(() => getPushPrefs());

  const update = (next: PushPreferences) => {
    setPushPrefs(next);
    setPrefs(next);
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onDecline()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Enable push notifications">
        <div className="close-row">
          <h2>Notifications</h2>
          <button className="modal-close" onClick={onDecline} aria-label="Close">×</button>
        </div>
        <p style={{ fontSize: 14, lineHeight: 1.5, color: "var(--text-muted)" }}>
          Aviator can send only two kinds of notifications: <b>app updates</b> (new app versions)
          and <b>account security alerts</b> (account blocked/unblocked, self-exclusion, limit changes).
          There are no promotions or "come back and play" messages, and no passwords, codes or
          personal data are included.
        </p>
        <label style={{ fontSize: 14, color: "var(--text)", width: "auto", margin: "8px 0" }}>
          <input
            type="checkbox"
            checked={prefs.appUpdates}
            onChange={(e) => update({ ...prefs, appUpdates: e.target.checked })}
            style={{ width: "auto", marginRight: 8 }}
          /> App updates
        </label>
        <label style={{ fontSize: 14, color: "var(--text)", width: "auto", margin: "8px 0" }}>
          <input
            type="checkbox"
            checked={prefs.accountSecurity}
            onChange={(e) => update({ ...prefs, accountSecurity: e.target.checked })}
            style={{ width: "auto", marginRight: 8 }}
          /> Account security alerts
        </label>
        <p style={{ fontSize: 12, color: "var(--text-muted)" }}>
          You can change both switches later in the notifications settings.
        </p>
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button className="action-btn" onClick={onDecline}>Not now</button>
          <button className="action-btn" onClick={onAllow}>Allow</button>
        </div>
      </div>
    </div>
  );
}

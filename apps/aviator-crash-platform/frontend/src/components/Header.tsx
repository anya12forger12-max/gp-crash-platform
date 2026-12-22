import { useState } from "react";
import { useGameStore } from "../lib/store";
import { useT } from "../lib/use-t";
import { formatMoney } from "../lib/multiplier";
import { LOCALES, isLocale } from "../lib/i18n";
import { soundEnabled, setSoundEnabled } from "../lib/sound";
import { apiUrl } from "../lib/api";

export function Header({ onOpenRules, onOpenFairness, onOpenAdmin, onOpenNotifications }: { onOpenRules: () => void; onOpenFairness: () => void; onOpenAdmin: () => void; onOpenNotifications: () => void }) {
  const balance = useGameStore((s) => s.balance);
  const currency = useGameStore((s) => s.currency);
  const connected = useGameStore((s) => s.connected);
  const unreadNotifications = useGameStore((s) => s.notificationsUnread);
  const language = useGameStore((s) => s.language);
  const setLanguage = useGameStore((s) => s.setLanguage);
  const { t, locale } = useT();
  const [soundOn, setSoundOn] = useState(soundEnabled());

  const toggleSound = () => {
    const next = !soundOn;
    setSoundEnabled(next);
    setSoundOn(next);
  };

  return (
    <header className="header">
      <div className="header-brand">
        <span className="logo-dot" />
        AVIATOR
      </div>
      <div className="header-right">
        <span className="balance-chip" data-testid="balance">
          <span className="cur">{currency}</span>
          <span className="num">{formatMoney(balance, currency, locale)}</span>
        </span>
        <button
          className="icon-btn notif-btn"
          onClick={onOpenNotifications}
          title="Notifications"
          aria-label="Notifications"
        >
          🔔
          {unreadNotifications > 0 && (
            <span className="notif-badge">{unreadNotifications > 9 ? "9+" : unreadNotifications}</span>
          )}
        </button>
        <select
          className="icon-btn"
          value={language}
          onChange={(e) => isLocale(e.target.value) && setLanguage(e.target.value)}
          aria-label={t("header.language")}
          title={t("header.language")}
        >
          {Object.entries(LOCALES).map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
        <button
          className="icon-btn"
          onClick={toggleSound}
          aria-pressed={soundOn}
          aria-label={t("header.sound")}
          title={t("header.sound")}
        >
          {soundOn ? "🔊" : "🔇"}
        </button>
        <button className="icon-btn" onClick={onOpenFairness} title={t("header.fairness")} aria-label={t("header.fairness")}>
          {t("header.fairness")}
        </button>
        <button className="icon-btn" onClick={onOpenRules} title={t("header.rules")} aria-label={t("header.rules")}>
          {t("header.rules")}
        </button>
        <button className="icon-btn" onClick={onOpenAdmin} title={t("header.admin")} aria-label={t("header.admin")}>
          {t("header.admin")}
        </button>
        <a
          className="icon-btn"
          download="aviator-crash-platform-dist.tar.gz"
          href={apiUrl("/download")}
          title={t("header.download")}
          aria-label={t("header.download")}
        >
          ↓
        </a>
        <a
          className="icon-btn"
          download="aviator-game.apk"
          href={apiUrl("/download/apk")}
          title={t("header.download_apk")}
          aria-label={t("header.download_apk")}
        >
          APK
        </a>
        <span
          className="icon-btn"
          title={connected ? t("header.connected") : t("header.disconnected")}
          style={{ color: connected ? "var(--win)" : "var(--crash)" }}
        >
          ●
        </span>
      </div>
    </header>
  );
}

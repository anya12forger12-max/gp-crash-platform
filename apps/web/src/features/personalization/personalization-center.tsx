import { useState } from "react";
import { Link } from "react-router-dom";
import { usePersonalization } from "../../lib/personalization/personalization-engine.js";
import { Badge, Card, SectionTitle, useAsyncAction } from "@gp/ui";
import {
  Palette, Layout, Bell, Eye, EyeOff, RotateCcw,
  Gamepad2, Sparkles, Shield, Trophy, Users,
} from "lucide-react";

type TabId = "appearance" | "content" | "notifications" | "privacy";
type Preferences = ReturnType<typeof usePersonalization>["preferences"];

export function PersonalizationCenter() {
  const {
    preferences,
    widgets,
    updatePreference,
    resetPreferences,
    toggleWidget,
    resetWidgets,
  } = usePersonalization();

  const [activeTab, setActiveTab] = useState<TabId>("appearance");
  const resetAction = useAsyncAction();

  const confirmReset = () => {
    if (window.confirm("Reset all personalization choices stored in this browser?")) {
      void resetAction.run(() => resetPreferences());
    }
  };

  const confirmWidgetReset = () => {
    if (window.confirm("Reset the dashboard widget layout on this browser?")) {
      void resetAction.run(() => resetWidgets());
    }
  };

  const accentColors: ReadonlyArray<{ id: Preferences["accentColor"]; label: string; color: string }> = [
    { id: "cyan", label: "Cyan", color: "var(--cyan)" },
    { id: "purple", label: "Purple", color: "var(--purple)" },
    { id: "pink", label: "Pink", color: "var(--pink)" },
    { id: "gold", label: "Gold", color: "var(--gold)" },
  ];

  return (
    <div className="relative min-h-screen overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      <div className="pointer-events-none fixed inset-0" aria-hidden>
        <div className="absolute inset-0 bg-gradient-to-b from-[var(--bg)] via-[var(--bg-secondary)] to-[var(--bg)]" />
        <div className="absolute left-1/2 top-0 h-96 w-96 -translate-x-1/2 rounded-full bg-[var(--purple)] opacity-5 blur-[120px]" />
      </div>

      <header className="relative z-10 flex items-center justify-between border-b border-[var(--border)] bg-[var(--surface)] px-4 py-3">
        <div className="flex items-center gap-3">
          <Link to="/" className="flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm text-[var(--text-muted)] transition hover:text-[var(--text)]">
            ← Lobby
          </Link>
          <div className="h-4 w-px bg-[var(--border)]" />
          <h1 className="font-display text-lg font-extrabold tracking-tight text-[var(--text)]">
            PERSONALIZATION CENTER · LOCAL PREVIEW
          </h1>
        </div>
      </header>

      <main className="relative z-10 flex flex-col gap-6 px-4 py-8 sm:px-6">
        <div className="glass-depth flex flex-col gap-2 rounded-[var(--radius-card)] p-4 sm:flex-row sm:items-center sm:justify-between" {...resetAction.statusProps}>
          <Badge tone="info">Local only — not synced</Badge>
          <p className="text-xs text-[var(--text-muted)]">
            These choices stay in this browser. This preview makes no personalization service call; appearance and atmosphere controls apply here immediately.
          </p>
          {resetAction.status === "success" ? (
            <p role="status" className="text-xs font-bold text-[var(--success)]">Saved locally</p>
          ) : null}
          {resetAction.error ? (
            <p role="alert" className="text-xs font-bold text-[var(--danger)]">{resetAction.error}</p>
          ) : null}
        </div>

        {/* Tabs */}
        <div className="flex flex-wrap gap-2">
          {[
            { id: "appearance", label: "Appearance", icon: Palette },
            { id: "content", label: "Content", icon: Layout },
            { id: "notifications", label: "Notifications", icon: Bell },
            { id: "privacy", label: "Privacy", icon: Shield },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={`inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-full px-4 py-2 text-xs font-bold tracking-wider transition ${
                activeTab === tab.id
                  ? "bg-[color-mix(in_srgb,var(--purple)_15%,transparent)] text-[var(--purple)] border border-[color-mix(in_srgb,var(--purple)_30%,transparent)]"
                  : "border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]"
              }`}
            >
              <tab.icon size={12} />
              {tab.label}
            </button>
          ))}
        </div>

        {/* Appearance */}
        {activeTab === "appearance" && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card className="border-[var(--border)] bg-[var(--surface)] p-5">
              <SectionTitle eyebrow="Theme">Theme Intensity</SectionTitle>
              <div className="mt-4 flex gap-2">
                {(["low", "medium", "high"] as const).map((level) => (
                  <button
                    key={level}
                    onClick={() => updatePreference("themeIntensity", level)}
                    className={`min-h-[44px] flex-1 rounded-xl border px-3 py-2 text-xs font-bold uppercase transition ${
                      preferences.themeIntensity === level
                        ? "border-[color-mix(in_srgb,var(--purple)_50%,transparent)] bg-[color-mix(in_srgb,var(--purple)_10%,transparent)] text-[var(--purple)]"
                        : "border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]"
                    }`}
                  >
                    {level}
                  </button>
                ))}
              </div>
            </Card>

            <Card className="border-[var(--border)] bg-[var(--surface)] p-5">
              <SectionTitle eyebrow="Accent">Accent Color</SectionTitle>
              <div className="mt-4 flex gap-3">
                {accentColors.map((color) => (
                  <button
                    key={color.id}
                    onClick={() => updatePreference("accentColor", color.id as any)}
                    className={`flex min-h-[44px] flex-1 flex-col items-center gap-2 rounded-xl border p-3 transition ${
                      preferences.accentColor === color.id
                        ? "border-[var(--border)] bg-[var(--surface-2)]"
                        : "border-[var(--border)] hover:border-[var(--text-muted)]"
                    }`}
                  >
                    <div className="h-8 w-8 rounded-full" style={{ background: color.color }} />
                    <span className="text-xs text-[var(--text-muted)]">{color.label}</span>
                  </button>
                ))}
              </div>
            </Card>

            <Card className="border-[var(--border)] bg-[var(--surface)] p-5">
              <SectionTitle eyebrow="Animation">Animation Intensity</SectionTitle>
              <div className="mt-4 flex gap-2">
                {(["reduced", "standard", "full"] as const).map((level) => (
                  <button
                    key={level}
                    onClick={() => updatePreference("animationIntensity", level)}
                    className={`min-h-[44px] flex-1 rounded-xl border px-3 py-2 text-xs font-bold uppercase transition ${
                      preferences.animationIntensity === level
                        ? "border-[color-mix(in_srgb,var(--purple)_50%,transparent)] bg-[color-mix(in_srgb,var(--purple)_10%,transparent)] text-[var(--purple)]"
                        : "border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]"
                    }`}
                  >
                    {level}
                  </button>
                ))}
              </div>
            </Card>

            <Card className="border-[var(--border)] bg-[var(--surface)] p-5">
              <SectionTitle eyebrow="Background">Atmosphere</SectionTitle>
              <div className="mt-4 flex gap-2">
                {(["minimal", "standard", "immersive"] as const).map((level) => (
                  <button
                    key={level}
                    onClick={() => updatePreference("backgroundAtmosphere", level)}
                    className={`min-h-[44px] flex-1 rounded-xl border px-3 py-2 text-xs font-bold uppercase transition ${
                      preferences.backgroundAtmosphere === level
                        ? "border-[color-mix(in_srgb,var(--purple)_50%,transparent)] bg-[color-mix(in_srgb,var(--purple)_10%,transparent)] text-[var(--purple)]"
                        : "border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]"
                    }`}
                  >
                    {level}
                  </button>
                ))}
              </div>
            </Card>
          </div>
        )}

        {/* Content */}
        {activeTab === "content" && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card className="border-[var(--border)] bg-[var(--surface)] p-5">
              <SectionTitle eyebrow="Dashboard">Widget Layout</SectionTitle>
              <p className="mt-2 text-xs text-[var(--text-muted)]">
                Preview only — this does not change the live dashboard.
              </p>
              <div className="mt-4 flex flex-col gap-2">
                {widgets.map((widget) => (
                  <div key={widget.id} className="flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3">
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => toggleWidget(widget.id)}
                        aria-label={`${widget.visible ? "Hide" : "Show"} ${widget.title}`}
                        aria-pressed={widget.visible}
                        className={`grid h-11 w-11 shrink-0 place-items-center rounded-lg transition ${
                          widget.visible ? "bg-[color-mix(in_srgb,var(--purple)_20%,transparent)] text-[var(--purple)]" : "bg-[var(--surface-2)] text-[var(--text-muted)]"
                        }`}
                      >
                        {widget.visible ? <Eye size={12} /> : <EyeOff size={12} />}
                      </button>
                      <span className="text-sm text-[var(--text)]">{widget.title}</span>
                    </div>
                    <span className="text-xs text-[var(--text-muted)]">{widget.size}</span>
                  </div>
                ))}
              </div>
              <button onClick={confirmWidgetReset} className="mt-3 inline-flex min-h-[44px] items-center gap-2 text-xs text-[var(--text-muted)] transition hover:text-[var(--text)]">
                <RotateCcw size={12} /> Reset to Default Layout
              </button>
            </Card>

            <Card className="border-[var(--border)] bg-[var(--surface)] p-5">
              <SectionTitle eyebrow="Discovery">Recommendations</SectionTitle>
              <p className="mt-2 text-xs text-[var(--text-muted)]">
                Live, explainable suggestions are on the Discover screen; this preview only stores local choices.
              </p>
              <div className="mt-4 flex flex-col gap-3">
                <button
                  onClick={() => updatePreference("showRecommendations", !preferences.showRecommendations)}
                  className={`flex min-h-[44px] items-center justify-between rounded-xl border p-3 transition ${
                    preferences.showRecommendations ? "border-[color-mix(in_srgb,var(--purple)_30%,transparent)] bg-[color-mix(in_srgb,var(--purple)_5%,transparent)]" : "border-[var(--border)]"
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <Sparkles size={16} className="text-[var(--purple)]" />
                    <span className="text-sm text-[var(--text)]">Show Recommendations</span>
                  </div>
                  <span className={`text-xs font-bold ${preferences.showRecommendations ? "text-[var(--success)]" : "text-[var(--text-muted)]"}`}>
                    {preferences.showRecommendations ? "ON" : "OFF"}
                  </span>
                </button>
                <div className="rounded-xl border border-[var(--border)] p-3">
                  <p className="text-xs text-[var(--text-muted)]">Favorite Games: {preferences.favoriteGames.length}</p>
                  <p className="mt-1 text-xs text-[var(--text-muted)]">Favorite Categories: {preferences.favoriteCategories.length}</p>
                  <p className="mt-1 text-xs text-[var(--text-muted)]">Recently Played: {preferences.recentlyPlayed.length}</p>
                </div>
              </div>
            </Card>
          </div>
        )}

        {/* Notifications */}
        {activeTab === "notifications" && (
          <Card className="border-[var(--border)] bg-[var(--surface)] p-5">
            <SectionTitle eyebrow="Notifications">Notification Preferences</SectionTitle>
            <p className="mt-2 text-xs text-[var(--text-muted)]">
              Preview only — these toggles do not change notification delivery.
            </p>
            <div className="mt-4 flex flex-col gap-3">
              {[
                { id: "game", label: "Game Updates", icon: Gamepad2 },
                { id: "tournament", label: "Tournament Alerts", icon: Trophy },
                { id: "social", label: "Social Activity", icon: Users },
                { id: "security", label: "Security Alerts", icon: Shield },
              ].map((type) => (
                <button
                  key={type.id}
                  onClick={() => {
                    const current = preferences.notificationTypes;
                    const updated = current.includes(type.id)
                      ? current.filter((t) => t !== type.id)
                      : [...current, type.id];
                    updatePreference("notificationTypes", updated);
                  }}
                  className={`flex min-h-[44px] items-center justify-between rounded-xl border p-3 transition ${
                    preferences.notificationTypes.includes(type.id)
                      ? "border-[color-mix(in_srgb,var(--purple)_30%,transparent)] bg-[color-mix(in_srgb,var(--purple)_5%,transparent)]"
                      : "border-[var(--border)]"
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <type.icon size={16} className="text-[var(--purple)]" />
                    <span className="text-sm text-[var(--text)]">{type.label}</span>
                  </div>
                  <span className={`text-xs font-bold ${preferences.notificationTypes.includes(type.id) ? "text-[var(--success)]" : "text-[var(--text-muted)]"}`}>
                    {preferences.notificationTypes.includes(type.id) ? "ON" : "OFF"}
                  </span>
                </button>
              ))}
              <div className="mt-2">
                <label className="mb-1.5 block text-xs font-bold uppercase tracking-[0.15em] text-[var(--text-muted)]">Frequency</label>
                <div className="flex gap-2">
                  {(["realtime", "hourly", "daily"] as const).map((freq) => (
                    <button
                      key={freq}
                      onClick={() => updatePreference("notificationFrequency", freq)}
                      className={`min-h-[44px] flex-1 rounded-xl border px-3 py-2 text-xs font-bold uppercase transition ${
                        preferences.notificationFrequency === freq
                          ? "border-[color-mix(in_srgb,var(--purple)_50%,transparent)] bg-[color-mix(in_srgb,var(--purple)_10%,transparent)] text-[var(--purple)]"
                          : "border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]"
                      }`}
                    >
                      {freq}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </Card>
        )}

        {/* Privacy */}
        {activeTab === "privacy" && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card className="border-[var(--border)] bg-[var(--surface)] p-5">
              <SectionTitle eyebrow="Personalization">Control</SectionTitle>
              <div className="mt-4 flex flex-col gap-3">
                <button
                  onClick={() => updatePreference("personalizationEnabled", !preferences.personalizationEnabled)}
                  className={`flex min-h-[44px] items-center justify-between rounded-xl border p-3 transition ${
                    preferences.personalizationEnabled ? "border-[color-mix(in_srgb,var(--purple)_30%,transparent)] bg-[color-mix(in_srgb,var(--purple)_5%,transparent)]" : "border-[var(--border)]"
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <Sparkles size={16} className="text-[var(--purple)]" />
                    <span className="text-sm text-[var(--text)]">Personalization Enabled</span>
                  </div>
                  <span className={`text-xs font-bold ${preferences.personalizationEnabled ? "text-[var(--success)]" : "text-[var(--text-muted)]"}`}>
                    {preferences.personalizationEnabled ? "ON" : "OFF"}
                  </span>
                </button>
                <p className="text-xs text-[var(--text-muted)]">
                  In this preview, disabling personalization clears the local preview suggestions. All features stay available.
                </p>
              </div>
            </Card>

            <Card className="border-[var(--border)] bg-[var(--surface)] p-5">
              <SectionTitle eyebrow="Data">Management</SectionTitle>
              <div className="mt-4 flex flex-col gap-3">
                <button
                  onClick={confirmReset}
                  className="flex min-h-[44px] items-center gap-3 rounded-xl border border-[color-mix(in_srgb,var(--danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--danger)_5%,transparent)] p-3 text-sm text-[var(--danger)] transition hover:bg-[color-mix(in_srgb,var(--danger)_10%,transparent)]"
                >
                  <RotateCcw size={16} />
                  Reset All Preferences
                </button>
                <p className="text-xs text-[var(--text-muted)]">
                  This will reset all personalization settings to defaults. Your account data will not be affected.
                </p>
              </div>
            </Card>
          </div>
        )}

        {/* Reset All */}
        <div className="flex justify-center">
          <button
            onClick={confirmReset}
            className="inline-flex min-h-[44px] items-center gap-2 text-xs text-[var(--text-muted)] transition hover:text-[var(--text)]"
          >
            <RotateCcw size={12} />
            Reset All Personalization Settings
          </button>
        </div>
      </main>
    </div>
  );
}

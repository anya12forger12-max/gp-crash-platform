import { useEffect, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { Card, SectionTitle, Switch } from "@gp/ui";
import type { AppDispatch, RootState } from "../../app/store.js";
import { themeChanged } from "../../app/store.js";
import { Moon, Sun, Monitor, Plane, Sparkles, MousePointer2 } from "lucide-react";
import { useMotionPreferences } from "../../motion/index.js";

type Theme = "dark" | "light" | "system" | "aviator";

const OPTIONS: Array<{ id: Theme; label: string; icon: typeof Moon }> = [
  { id: "dark", label: "Dark", icon: Moon },
  { id: "light", label: "Light", icon: Sun },
  { id: "system", label: "System", icon: Monitor },
  { id: "aviator", label: "Aviator", icon: Plane },
];

/** Applies the theme to <html data-theme> and keeps the browser chrome in sync. */
export interface ThemeController {
  theme: Theme;
  resolved: "dark" | "light" | "aviator";
  set: (next: Theme) => void;
}

export function useTheme(): ThemeController {
  const dispatch = useDispatch<AppDispatch>();
  const theme = useSelector((s: RootState) => s.session.theme);
  const [resolved, setResolved] = useState<"dark" | "light" | "aviator">("dark");

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const apply = () => {
      const next = theme === "system" ? (media.matches ? "light" : "dark") : theme;
      setResolved(next);
      document.documentElement.dataset.theme = next;
      // keep the Android status bar / browser chrome matching the theme, so a
      // light theme doesn't leave a dark strip at the top of the WebView
      const meta = document.querySelector('meta[name="theme-color"]');
      meta?.setAttribute("content", next === "light" ? "#F3F6FC" : "#07090D");
    };
    apply();
    if (theme !== "system") return;
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);

  return {
    theme,
    resolved,
    set: (next: Theme) => dispatch(themeChanged(next)),
  };
}

/** Colour coding reference — the semantic palette, shown in Settings. */
export function ThemeSettings() {
  const { theme, resolved, set } = useTheme();
  return (
    <Card className="flex flex-col gap-3 p-3">
      <SectionTitle>Appearance</SectionTitle>
      <div className="grid grid-cols-3 gap-2">
        {OPTIONS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => set(id)}
            aria-pressed={theme === id}
            className="flex min-h-[var(--tap-min)] flex-col items-center justify-center gap-1 rounded-[var(--radius-input)] border text-[var(--text-sm)] font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]"
            style={{
              borderColor: theme === id ? "var(--primary)" : "var(--border)",
              background: theme === id ? "color-mix(in srgb, var(--primary) 16%, var(--surface-2))" : "var(--surface-2)",
              color: theme === id ? "var(--text)" : "var(--text-muted)",
            }}
          >
            <Icon size={18} />
            {label}
          </button>
        ))}
      </div>
      <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
        Currently showing the <span className="font-semibold text-[var(--text)]">{resolved}</span> theme
        {theme === "system" ? " (follows your device)" : ""}.
      </p>
    </Card>
  );
}

/**
 * Motion preferences are local to this device: the OS reduced-motion setting
 * always wins, and the halo cursor is only offered on a desktop pointer.
 */
export function MotionSettings() {
  const { ambient, cursor, reduced, systemReduced, finePointer, quality, setAmbient, setCursor } = useMotionPreferences();
  const cursorAvailable = finePointer && !systemReduced && quality === "full";
  return (
    <Card className="flex flex-col gap-3 p-3">
      <SectionTitle>Motion</SectionTitle>
      <div className="flex min-h-[var(--tap-min)] items-center justify-between gap-3">
        <span className="flex items-center gap-2 text-[var(--text-sm)] text-[var(--text-muted)]">
          <Sparkles size={16} /> Ambient depth &amp; scroll storytelling
          {systemReduced ? <span className="text-[var(--text-xs)]">(disabled by your device)</span> : null}
        </span>
        <Switch value={ambient} onChange={setAmbient} label="Ambient motion" />
      </div>
      <div className="flex min-h-[var(--tap-min)] items-center justify-between gap-3">
        <span className="flex items-center gap-2 text-[var(--text-sm)] text-[var(--text-muted)]">
          <MousePointer2 size={16} /> Halo cursor
          {!cursorAvailable ? <span className="text-[var(--text-xs)]">(desktop only)</span> : null}
        </span>
        <Switch
          value={cursor}
          onChange={setCursor}
          label="Halo cursor"
          disabled={!cursorAvailable}
        />
      </div>
      <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
        {reduced
          ? "Motion is paused. Essential controls, results and money values remain unchanged."
          : `Rendering quality: ${quality}. Pointer effects stay off on touch devices.`}
      </p>
    </Card>
  );
}

/** Multiplier range legend, colour-coded exactly like the canvas. */
export function MultiplierLegend() {
  return (
    <Card className="flex flex-col gap-2 p-3">
      <SectionTitle>Multiplier colours</SectionTitle>
      <div className="flex flex-wrap items-center gap-2">
        {[
          { label: "Under 2×", color: "var(--mult-low)", sample: 1.42 },
          { label: "2–10×", color: "var(--mult-mid)", sample: 4.8 },
          { label: "10× and up", color: "var(--mult-high)", sample: 24.6 },
        ].map((r) => (
          <span
            key={r.label}
            className="inline-flex items-center gap-2 rounded-[var(--radius-chip)] border border-[var(--border)] bg-[var(--surface-2)] px-3 py-1.5"
          >
            <span aria-hidden className="h-2.5 w-2.5 rounded-full" style={{ background: r.color }} />
            <span className="tabular-nums text-[var(--text-sm)] font-bold" style={{ color: r.color }}>
              {r.sample.toFixed(2)}×
            </span>
            <span className="text-[var(--text-xs)] text-[var(--text-muted)]">{r.label}</span>
          </span>
        ))}
      </div>
    </Card>
  );
}

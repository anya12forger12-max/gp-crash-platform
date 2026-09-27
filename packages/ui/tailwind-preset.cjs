/** Tailwind preset wired to the 06_FRONTEND.md design tokens. */
/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: ["class", '[data-theme="dark"]'],
  theme: {
    extend: {
      colors: {
        bg: "var(--bg)",
        surface: "var(--surface)",
        surface2: "var(--surface-2)",
        line: "var(--border)",
        ink: "var(--text)",
        muted: "var(--text-muted)",
        primary: "var(--primary)",
        success: "var(--success)",
        warning: "var(--warning)",
        danger: "var(--danger)",
        info: "var(--info)",
        multLow: "var(--mult-low)",
        multMid: "var(--mult-mid)",
        multHigh: "var(--mult-high)",
      },
      borderRadius: {
        input: "var(--radius-input)",
        card: "var(--radius-card)",
        chip: "var(--radius-chip)",
      },
      fontSize: {
        xs: "var(--text-xs)",
        sm: "var(--text-sm)",
        base: "var(--text-base)",
        lg: "var(--text-lg)",
        xl: "var(--text-xl)",
        "2xl": "var(--text-2xl)",
        multiplier: "var(--text-multiplier)",
      },
      spacing: { 1: "4px", 2: "8px", 3: "12px", 4: "16px", 6: "24px", 8: "32px" },
      minHeight: { tap: "var(--tap-min)" },
      transitionDuration: { press: "var(--dur-press)", sheet: "var(--dur-sheet)" },
      transitionTimingFunction: { out: "var(--ease)" },
    },
  },
};

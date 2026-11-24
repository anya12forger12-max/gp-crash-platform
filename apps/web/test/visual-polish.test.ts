import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Static guards for the shared motion layer.
 *
 * The web app used `animation: sheet-in ...` in three places while no
 * `@keyframes sheet-in` existed anywhere, so the sheet/drawer animations were
 * silently absent. These checks keep the keyframes and the spec's reduced-motion
 * promise from drifting apart again, and pin the palette values that the visual
 * polish must build on rather than replace.
 */
const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

const tokens = read("../../../packages/ui/src/tokens.css");
const styles = read("../src/styles.css");

describe("shared visual polish", () => {
  it("defines every keyframe referenced by an inline animation", () => {
    const animatedSources = [
      "../../../packages/ui/src/interactive.tsx",
      "../../../packages/ui/src/primitives.tsx",
      "../src/components/app-shell.tsx",
      "../src/components/notification-panel.tsx",
    ];
    const names = new Set<string>();
    for (const source of animatedSources) {
      for (const match of read(source).matchAll(/animation:\s*"([a-z-]+)/g)) {
        names.add(match[1]!);
      }
    }
    expect(names.size).toBeGreaterThan(0);
    for (const name of names) {
      expect(tokens, `${name} is referenced but never defined`).toContain(`@keyframes ${name}`);
    }
  });

  it("keeps the documented palette and type scale unchanged", () => {
    const specTokens: Array<[string, string]> = [
      ["--bg", "#0b0e14"],
      ["--surface", "#141923"],
      ["--surface-2", "#1c2330"],
      ["--border", "#262f3f"],
      ["--text", "#e8ecf2"],
      ["--text-muted", "#8a94a6"],
      ["--primary", "#e5383b"],
      ["--success", "#22c55e"],
      ["--warning", "#f59e0b"],
      ["--danger", "#ef4444"],
      ["--info", "#3b82f6"],
      ["--mult-low", "#3b82f6"],
      ["--mult-mid", "#a855f7"],
      ["--mult-high", "#ec4899"],
      ["--text-multiplier", "56px"],
      ["--radius-card", "12px"],
      ["--dur-press", "150ms"],
      ["--dur-sheet", "250ms"],
    ];
    for (const [token, value] of specTokens) {
      expect(tokens, `${token} must stay at its spec value`).toContain(`${token}: ${value};`);
    }
  });

  it("still honours reduced motion for decorative effects", () => {
    expect(styles).toContain("@media (prefers-reduced-motion: reduce)");
    expect(styles).toContain("animation-duration: 0.01ms !important");
    // the shared effects live in tokens.css because the admin console uses them too
    expect(tokens).toContain("@media (prefers-reduced-motion: reduce)");
    expect(tokens).toContain(".gp-lift:hover");
  });
});

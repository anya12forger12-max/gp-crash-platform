/**
 * Prompt 4 — pure UI helpers.
 *
 * These functions are deliberately separate from the screen: the phase names,
 * colour bands and reduced-motion decision are presentation rules, not game
 * rules. The server stays authoritative for every multiplier and outcome; none
 * of this code computes money or decides when a round ends.
 */

export type UiPhase =
  | "WAITING"
  | "BETTING"
  | "FLYING"
  | "CRASHED"
  | "SETTLING"
  | "RECONNECTING";

export interface PhaseInput {
  status?: "waiting" | "running" | "crashed" | null;
  roundId?: string | null;
  connected?: boolean;
}

/**
 * Map the canonical stored status onto the reference five-phase view.
 *
 * The web store has no `settled` value — that phase exists for one audit step on
 * the server — so `SETTLING` is part of the vocabulary but is only reachable
 * from the v1 adapter, never fabricated here. A disconnected socket takes
 * precedence so the UI never presents a stale phase as live.
 */
export function uiPhase(input: PhaseInput): UiPhase {
  if (input.connected === false) return "RECONNECTING";
  switch (input.status) {
    case "running": return "FLYING";
    case "crashed": return "CRASHED";
    case "waiting": return input.roundId ? "BETTING" : "WAITING";
    default: return "WAITING";
  }
}

export type MultiplierBand = "low" | "mid" | "high";

/** Same bands as `Multiplier` in @gp/ui: <2x, 2–10x, >=10x. */
export function multiplierBand(value: number): MultiplierBand {
  if (!Number.isFinite(value) || value < 2) return "low";
  if (value < 10) return "mid";
  return "high";
}

export function bandToken(band: MultiplierBand): string {
  switch (band) {
    case "low": return "var(--mult-low)";
    case "mid": return "var(--mult-mid)";
    case "high": return "var(--mult-high)";
  }
}

/**
 * Read a CSS hex token as the numeric colour PixiJS needs.
 *
 * Pixi cannot consume `var(...)` or `color-mix(...)`, so the canvas asks the
 * document for the resolved value. Anything that is not a plain hex colour
 * falls back rather than turning the whole stage black in an unusual theme.
 */
export function cssColorVar(name: string, fallback: number): number {
  if (typeof document === "undefined") return fallback;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const hex = raw.replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(hex)) {
    return Number.parseInt(
      hex.split("").map((c) => c + c).join(""),
      16,
    );
  }
  if (/^[0-9a-f]{6}$/i.test(hex)) return Number.parseInt(hex, 16);
  return fallback;
}

/**
 * Cache the first answer but keep it subscribed: the OS preference can change
 * while the app is open, and the crash canvas/history strip must follow it
 * without a reload just like the rest of the UI.
 */
let reducedMotion: boolean | null = null;
let motionQuery: MediaQueryList | null = null;
let motionListener: (() => void) | null = null;
export function prefersReducedMotion(): boolean {
  if (reducedMotion !== null) return reducedMotion;
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    reducedMotion = false;
    return reducedMotion;
  }
  motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  motionListener = () => {
    reducedMotion = motionQuery?.matches ?? false;
  };
  motionQuery.addEventListener?.("change", motionListener);
  reducedMotion = motionQuery.matches;
  return reducedMotion;
}

/** Reset for tests that simulate a changed OS preference. */
export function clearReducedMotionCache(): void {
  if (motionQuery && motionListener) motionQuery.removeEventListener?.("change", motionListener);
  motionQuery = null;
  motionListener = null;
  reducedMotion = null;
}

/**
 * `C` is the documented cash-out shortcut. Never steal a keystroke that belongs
 * to a text field — that would turn a chat message into a bet action.
 */
export function isCashoutShortcut(event: { key: string; target?: EventTarget | null }): boolean {
  if (event.key.toLowerCase() !== "c" || event.key.length !== 1) return false;
  const target = event.target as HTMLElement | null;
  if (!target) return true;
  const tag = target.tagName?.toLowerCase();
  return tag !== "input" && tag !== "textarea" && tag !== "select" && target.isContentEditable !== true;
}

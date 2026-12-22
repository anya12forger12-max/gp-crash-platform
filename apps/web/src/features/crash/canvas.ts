import { Application, Container, Graphics, Text, TextStyle } from "pixi.js";
import { cssColorVar, multiplierBand, prefersReducedMotion } from "./prompt4.js";

/**
 * Crash canvas renderer — 06_FRONTEND.md Part 3.
 *
 * The client is a *mirror* only: it draws the curve from the server's start time
 * and the shared multiplier formula, snapped to each round:tick, and never shows
 * a value above the crash point after round:crash. It does not decide outcomes.
 *
 * Layers (bottom→top): background gradient + grid → axes → filled area under the
 * curve → curve line with glow → plane at the tip → multiplier text.
 * Graphics/Text are created once and reused; the ticker allocates nothing.
 */

export type RoundPhase = "waiting" | "running" | "crashed";

export interface CrashViewState {
  phase: RoundPhase;
  /** multiplier to display (server-authoritative value) */
  multiplier: number;
  crashPoint: number | null;
  /** seconds until the next round starts */
  nextRoundIn?: number;
  seedHash?: string;
  /** seconds elapsed in the running round, for the x axis */
  elapsed: number;
}

const COLORS = {
  bgTop: 0x0b0e14,
  bgBottom: 0x141923,
  grid: 0xffffff,
  gridAlpha: 0.06,
  axis: 0xffffff,
  axisAlpha: 0.18,
  curve: 0xe5383b,
  area: 0xe5383b,
  plane: 0xf8fafc,
  text: 0xe8ecf2,
  danger: 0xef4444,
  success: 0x22c55e,
  multLow: 0x4aa3ff,
  multMid: 0xa76bff,
  multHigh: 0xff5fb0,
} as const;

type Palette = { -readonly [K in keyof typeof COLORS]: number };

let themeKey = "";
let paletteCache: Palette = { ...COLORS };

/**
 * Prompt 4 §4/§6 — read the active theme once per theme change, not per frame.
 *
 * PixiJS needs numeric colours while the design tokens are CSS variables. Doing
 * the lookup once avoids a forced style recalculation on every animation frame,
 * which is the difference between a smooth flight and a dropped-frame one on a
 * cheap phone.
 */
function palette(): Palette {
  const key = typeof document === "undefined" ? "none" : (document.documentElement.dataset.theme ?? "dark");
  if (key === themeKey) return paletteCache;
  themeKey = key;
  paletteCache = {
    ...COLORS,
    curve: cssColorVar("--primary", COLORS.curve),
    area: cssColorVar("--primary", COLORS.area),
    plane: cssColorVar("--text", COLORS.plane),
    text: cssColorVar("--text", COLORS.text),
    danger: cssColorVar("--danger", COLORS.danger),
    success: cssColorVar("--success", COLORS.success),
    multLow: cssColorVar("--mult-low", COLORS.multLow),
    multMid: cssColorVar("--mult-mid", COLORS.multMid),
    multHigh: cssColorVar("--mult-high", COLORS.multHigh),
  };
  return paletteCache;
}

function multiplierColor(value: number, colors: Palette): number {
  switch (multiplierBand(value)) {
    case "low": return colors.multLow;
    case "mid": return colors.multMid;
    case "high": return colors.multHigh;
  }
}

export class CrashRenderer {
  private app: Application | null = null;
  private root = new Container();
  private bg = new Graphics();
  private grid = new Graphics();
  private area = new Graphics();
  private curve = new Graphics();
  private plane = new Container();
  private planeBody = new Graphics();
  private label = new Text({
    text: "1.00×",
    style: new TextStyle({
      fontFamily: "Inter, system-ui, sans-serif",
      fontSize: 56,
      fontWeight: "800",
      fill: COLORS.text,
    }),
  });
  private status = new Text({
    text: "",
    style: new TextStyle({ fontFamily: "Inter, system-ui, sans-serif", fontSize: 15, fill: 0x9aa4b2 }),
  });
  private crashFlash = 0;
  private flyAway = 0;
  private cashoutLabels: Array<{ text: Text; born: number; x: number; y: number }> = [];
  private onVisibility: (() => void) | null = null;

  async mount(canvas: HTMLCanvasElement): Promise<void> {
    const app = new Application();
    await app.init({
      canvas,
      antialias: true,
      // cap at 2 so high-DPI phones don't render 3x the pixels for no gain
      resolution: Math.min(globalThis.devicePixelRatio || 1, 2),
      autoDensity: true,
      backgroundAlpha: 0,
      resizeTo: canvas.parentElement ?? undefined,
    });
    this.app = app;

    // reusable plane: fuselage + wing, so there is no sprite asset to load
    this.planeBody
      .moveTo(-14, 0)
      .lineTo(6, -5)
      .lineTo(20, 0)
      .lineTo(6, 5)
      .closePath()
      .fill({ color: palette().plane })
      .moveTo(2, 0)
      .lineTo(-8, -9)
      .lineTo(-2, 0)
      .lineTo(-8, 9)
      .closePath()
      .fill({ color: palette().plane, alpha: 0.75 });
    this.plane.addChild(this.planeBody);

    this.label.anchor.set(0.5);
    this.status.anchor.set(0.5, 0);

    this.root.addChild(this.bg, this.grid, this.area, this.curve, this.plane, this.label, this.status);
    app.stage.addChild(this.root);

    // Prompt 4 §6/§16: stop drawing while the tab is hidden. The screen resyncs
    // from the next snapshot when it becomes visible again.
    if (typeof document !== "undefined") {
      this.onVisibility = () => {
        if (!this.app) return;
        if (document.hidden) this.app.ticker.stop();
        else this.app.ticker.start();
      };
      document.addEventListener("visibilitychange", this.onVisibility);
    }
  }

  /** Subscribe to the ticker. Call once; the callback runs per frame. */
  onFrame(fn: () => void): () => void {
    if (!this.app) return () => {};
    this.app.ticker.add(fn);
    return () => this.app?.ticker.remove(fn);
  }

  draw(state: CrashViewState): void {
    const app = this.app;
    if (!app) return;
    const w = app.renderer.width / app.renderer.resolution;
    const h = app.renderer.height / app.renderer.resolution;
    if (w <= 0 || h <= 0) return;

    const colors = palette();
    const reduced = prefersReducedMotion();

    const padL = 34;
    const padR = 16;
    const padT = 14;
    const padB = 22;
    const plotW = Math.max(1, w - padL - padR);
    const plotH = Math.max(1, h - padT - padB);

    // ---- background gradient ----
    this.bg.clear();
    // Reduced motion keeps the gradient but drops to four bands — no moving
    // decoration is added on top of it in that mode.
    const steps = reduced ? 4 : 8;
    for (let i = 0; i < steps; i++) {
      const t = i / (steps - 1);
      const c = mix(colors.bgTop, colors.bgBottom, t);
      this.bg.rect(0, (h / steps) * i, w, h / steps + 1).fill({ color: c, alpha: 0.85 });
    }

    // ---- auto-scaling axes ----
    const maxMult = niceCeil(Math.max(state.crashPoint ?? 2, state.multiplier * 1.15, 2));
    const maxT = Math.max(6, state.elapsed * 1.15, 6);
    const x = (t: number) => padL + (t / maxT) * plotW;
    const y = (m: number) => padT + plotH - (m / maxMult) * plotH;

    this.grid.clear();
    const xStep = niceStep(maxT / 4);
    for (let t = 0; t <= maxT; t += xStep) {
      this.grid.moveTo(x(t), padT).lineTo(x(t), padT + plotH);
    }
    for (let m = 0; m <= maxMult; m += niceStep(maxMult / 3)) {
      this.grid.moveTo(padL, y(m)).lineTo(padL + plotW, y(m));
    }
    this.grid.stroke({ width: 1, color: colors.grid, alpha: colors.gridAlpha });

    // ---- curve + filled area ----
    // The curve is exponential (crash games grow fast), sampled from the
    // multiplier the server has already reported, so the client never invents a
    // value: it draws the server's number against elapsed time.
    const samples: Array<[number, number]> = [];
    if (state.phase === "waiting") {
      samples.push([0, 1]);
    } else {
      const t = Math.max(0.05, state.elapsed);
      const n = 28;
      for (let i = 0; i <= n; i++) {
        const ti = (t * i) / n;
        // invert m = e^(k t) for the sampled multiplier so the shape is smooth
        const mi = Math.pow(state.multiplier, i / n);
        samples.push([ti, mi]);
      }
    }

    const crashed = state.phase === "crashed";
    const strokeColor = crashed ? colors.danger : colors.curve;

    this.area.clear();
    this.curve.clear();
    if (samples.length > 1) {
      this.area.moveTo(x(samples[0]![0]), y(0));
      for (const [t, m] of samples) this.area.lineTo(x(t), y(m));
      this.area.lineTo(x(samples[samples.length - 1]![0]), y(0));
      this.area.closePath();
      this.area.fill({ color: strokeColor, alpha: crashed ? 0.16 : 0.22 });

      if (!reduced) {
        for (const [t, m] of samples) this.curve.moveTo(x(t), y(m));
        // glow pass under the crisp line; skipped for reduced-motion users
        this.curve.stroke({ width: 9, color: strokeColor, alpha: 0.16, cap: "round", join: "round" });
      }
      for (const [t, m] of samples) this.curve.moveTo(x(t), y(m));
      this.curve.stroke({ width: 4, color: strokeColor, cap: "round", join: "round" });

      const [tipT, tipM] = samples[samples.length - 1]!;
      if (this.flyAway === 0) {
        this.plane.visible = true;
        this.plane.x = x(tipT);
        this.plane.y = y(tipM);
        // rotate to the curve tangent so the plane always points along the climb
        const prev = samples[Math.max(0, samples.length - 4)]!;
        const angle = Math.atan2(y(prev[1]) - y(tipM), x(tipT) - x(prev[0]));
        this.plane.rotation = -angle;
      }
    }

    // ---- crash burst + fly-off ----
    if (crashed && this.crashFlash < 1) this.crashFlash = Math.min(1, this.crashFlash + 0.08);
    if (crashed) this.flyAway = Math.min(1, this.flyAway + 0.05);
    if (this.flyAway > 0 && this.flyAway < 1) {
      this.plane.x += 14 * this.flyAway;
      this.plane.y -= 9 * this.flyAway;
      this.plane.alpha = 1 - this.flyAway;
    }
    if (crashed) {
      const [tipT, tipM] = samples[samples.length - 1] ?? [0, 1];
      this.plane.x = x(tipT) + 14 * this.flyAway;
      this.plane.y = y(tipM) - 9 * this.flyAway;
    }
    if (!crashed) {
      this.crashFlash = 0;
      this.flyAway = 0;
      this.plane.alpha = 1;
    }

    // ---- centre multiplier ----
    this.label.x = padL + plotW / 2;
    this.label.y = padT + plotH * 0.42;
    if (crashed) {
      this.label.text = `💥 ${state.multiplier.toFixed(2)}×`;
      this.label.style.fill = colors.danger;
    } else if (state.phase === "waiting") {
      this.label.text = state.nextRoundIn !== undefined ? `${Math.max(0, state.nextRoundIn).toFixed(1)}s` : "—";
      this.label.style.fill = colors.text;
    } else {
      this.label.text = `${state.multiplier.toFixed(2)}×`;
      // Prompt 4 §4: the hero number carries the multiplier band colour.
      this.label.style.fill = multiplierColor(state.multiplier, colors);
    }

    // ---- status line + draining countdown bar ----
    this.status.x = padL + plotW / 2;
    this.status.y = padT + plotH + 4;
    if (state.phase === "waiting") {
      this.status.text = "Next round";
      const remain = Math.max(0, Math.min(1, (state.nextRoundIn ?? 0) / 5));
      const barW = plotW * remain;
      this.area.clear();
      this.area.rect(padL, padT + plotH + 12, barW, 4).fill({ color: colors.curve, alpha: 0.9 });
    } else if (crashed) {
      this.status.text = "Flew away!";
      this.status.style.fill = colors.danger;
    } else {
      this.status.text = state.seedHash ? `seed ${state.seedHash.slice(0, 10)}…` : "In flight";
      this.status.style.fill = colors.text;
    }
  }

  /** Floating "+<payout> @ 1.85x" that rises from the curve at the cash-out point. */
  cashout(payout: string, multiplier: number, atElapsed: number, maxElapsed: number): void {
    const app = this.app;
    if (!app) return;
    const w = app.renderer.width / app.renderer.resolution;
    const h = app.renderer.height / app.renderer.resolution;
    const label = new Text({
      text: `+${payout} @ ${multiplier.toFixed(2)}×`,
      style: new TextStyle({ fontFamily: "Inter, system-ui, sans-serif", fontSize: 16, fontWeight: "700", fill: palette().success }),
    });
    label.anchor.set(0.5);
    label.x = 34 + (atElapsed / Math.max(0.1, maxElapsed)) * (w - 50);
    label.y = h * 0.5;
    app.stage.addChild(label);
    this.cashoutLabels.push({ text: label, born: performance.now(), x: label.x, y: label.y });
  }

  /** Advance floating labels; call from the ticker. */
  tickEffects(now: number): void {
    for (let i = this.cashoutLabels.length - 1; i >= 0; i--) {
      const l = this.cashoutLabels[i]!;
      const age = now - l.born;
      l.text.y = l.y - age * 0.06;
      l.text.alpha = Math.max(0, 1 - age / 1400);
      if (age > 1400) {
        l.text.destroy();
        this.cashoutLabels.splice(i, 1);
      }
    }
  }

  destroy(): void {
    if (this.onVisibility && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisibility);
    }
    this.onVisibility = null;
    this.app?.destroy(true, { children: true });
    this.app = null;
  }
}

function mix(a: number, b: number, t: number): number {
  const ar = (a >> 16) & 0xff;
  const ag = (a >> 8) & 0xff;
  const ab = a & 0xff;
  const br = (b >> 16) & 0xff;
  const bg = (b >> 8) & 0xff;
  const bb = b & 0xff;
  return (
    ((ar + (br - ar) * t) << 16) | (((ag + (bg - ag) * t) | 0) << 8) | ((ab + (bb - ab) * t) | 0)
  );
}

function niceCeil(v: number): number {
  return Math.max(2, Math.ceil(v));
}

function niceStep(raw: number): number {
  if (raw <= 0) return 1;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return step * mag;
}

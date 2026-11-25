import { Application, Container, Graphics, Text, TextStyle } from "pixi.js";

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
  status: 0x9aa4b2,
  danger: 0xef4444,
  success: 0x22c55e,
} as const;

type Palette = { [K in keyof typeof COLORS]: number };

export class CrashRenderer {
  private app: Application | null = null;
  private palette: Palette = { ...COLORS };
  private themeObserver: MutationObserver | null = null;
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
      fill: this.palette.text,
    }),
  });
  private status = new Text({
    text: "",
    style: new TextStyle({
      fontFamily: "Inter, system-ui, sans-serif",
      fontSize: 15,
      fill: this.palette.status,
    }),
  });
  private crashFlash = 0;
  private flyAway = 0;
  private cashoutLabels: Array<{ text: Text; born: number; x: number; y: number }> = [];

  /**
   * The canvas cannot consume CSS colours directly, so mirror the semantic
   * tokens into Pixi numbers. Gameplay values (the multiplier and the crash
   * point) are untouched; only chrome follows the selected theme.
   */
  private readPalette(): void {
    const style = getComputedStyle(document.documentElement);
    const read = (name: string, fallback: number) =>
      parseCssColor(style.getPropertyValue(name)) ?? fallback;
    this.palette = {
      bgTop: read("--bg", COLORS.bgTop),
      bgBottom: read("--surface", COLORS.bgBottom),
      grid: read("--text", COLORS.grid),
      gridAlpha: COLORS.gridAlpha,
      axis: read("--text", COLORS.axis),
      axisAlpha: COLORS.axisAlpha,
      curve: read("--primary", COLORS.curve),
      area: read("--primary", COLORS.area),
      plane: read("--on-primary", COLORS.plane),
      text: read("--text", COLORS.text),
      status: read("--text-muted", COLORS.status),
      danger: read("--danger", COLORS.danger),
      success: read("--success", COLORS.success),
    };
  }

  async mount(canvas: HTMLCanvasElement): Promise<void> {
    this.readPalette();
    // The theme can be changed from Settings without remounting the canvas.
    if (typeof MutationObserver !== "undefined") {
      this.themeObserver = new MutationObserver(() => this.readPalette());
      this.themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
    }
    // Pixi's shader compiler can throw an uncaught error on software WebGL
    // renderers (notably SwiftShader in headless browsers). The round data is
    // server-driven, so skipping only the animation keeps the game playable.
    if (!hasHardwareWebGL()) throw new Error("Hardware WebGL is unavailable");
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
      .fill({ color: this.palette.plane })
      .moveTo(2, 0)
      .lineTo(-8, -9)
      .lineTo(-2, 0)
      .lineTo(-8, 9)
      .closePath()
      .fill({ color: this.palette.plane, alpha: 0.75 });
    this.plane.addChild(this.planeBody);

    this.label.anchor.set(0.5);
    this.status.anchor.set(0.5, 0);

    this.root.addChild(this.bg, this.grid, this.area, this.curve, this.plane, this.label, this.status);
    app.stage.addChild(this.root);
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

    const padL = 34;
    const padR = 16;
    const padT = 14;
    const padB = 22;
    const plotW = Math.max(1, w - padL - padR);
    const plotH = Math.max(1, h - padT - padB);

    // ---- background gradient ----
    this.bg.clear();
    const steps = 8;
    for (let i = 0; i < steps; i++) {
      const t = i / (steps - 1);
      const c = mix(this.palette.bgTop, this.palette.bgBottom, t);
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
    this.grid.stroke({ width: 1, color: this.palette.grid, alpha: this.palette.gridAlpha });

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
    const strokeColor = crashed ? this.palette.danger : this.palette.curve;

    this.area.clear();
    this.curve.clear();
    if (samples.length > 1) {
      this.area.moveTo(x(samples[0]![0]), y(0));
      for (const [t, m] of samples) this.area.lineTo(x(t), y(m));
      this.area.lineTo(x(samples[samples.length - 1]![0]), y(0));
      this.area.closePath();
      this.area.fill({ color: strokeColor, alpha: crashed ? 0.16 : 0.22 });

      for (const [t, m] of samples) this.curve.moveTo(x(t), y(m));
      // glow pass under the crisp line
      this.curve.stroke({ width: 9, color: strokeColor, alpha: 0.16, cap: "round", join: "round" });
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
      this.label.style.fill = this.palette.danger;
    } else if (state.phase === "waiting") {
      this.label.text = state.nextRoundIn !== undefined ? `${Math.max(0, state.nextRoundIn).toFixed(1)}s` : "—";
      this.label.style.fill = this.palette.text;
    } else {
      this.label.text = `${state.multiplier.toFixed(2)}×`;
      this.label.style.fill = this.palette.text;
    }

    // ---- status line + draining countdown bar ----
    this.status.x = padL + plotW / 2;
    this.status.y = padT + plotH + 4;
    if (state.phase === "waiting") {
      this.status.text = "Next round";
      this.status.style.fill = this.palette.status;
      const remain = Math.max(0, Math.min(1, (state.nextRoundIn ?? 0) / 5));
      const barW = plotW * remain;
      this.area.clear();
      this.area.rect(padL, padT + plotH + 12, barW, 4).fill({ color: this.palette.curve, alpha: 0.9 });
    } else if (crashed) {
      this.status.text = "Flew away!";
      this.status.style.fill = this.palette.danger;
    } else {
      this.status.text = state.seedHash ? `seed ${state.seedHash.slice(0, 10)}…` : "In flight";
      this.status.style.fill = this.palette.text;
    }
  }

  /** Floating "+₹payout @ 1.85x" that rises from the curve at the cash-out point. */
  cashout(payout: string, multiplier: number, atElapsed: number, maxElapsed: number): void {
    const app = this.app;
    if (!app) return;
    const w = app.renderer.width / app.renderer.resolution;
    const h = app.renderer.height / app.renderer.resolution;
    const label = new Text({
      text: `+${payout} @ ${multiplier.toFixed(2)}×`,
      style: new TextStyle({ fontFamily: "Inter, system-ui, sans-serif", fontSize: 16, fontWeight: "700", fill: this.palette.success }),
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
    this.themeObserver?.disconnect();
    this.themeObserver = null;
    this.app?.destroy(true, { children: true });
    this.app = null;
  }
}

/** Pixi v8 needs a real WebGL2 renderer; software drivers can throw while compiling shaders. */
function hasHardwareWebGL(): boolean {
  const probe = document.createElement("canvas");
  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = probe.getContext("webgl2");
  } catch {
    return false;
  }
  if (!gl) return false;
  const debug = gl.getExtension("WEBGL_debug_renderer_info");
  const renderer = String(gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) ?? "");
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return !/swiftshader|llvmpipe|softpipe|software rasterizer|mesa offscreen/i.test(renderer);
}

/** Pixi needs numeric colours; support the hex tokens and rgb()/rgba() aliases. */
function parseCssColor(value: string): number | null {
  const v = value.trim();
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(v);
  if (hex) {
    const digits = hex[1]!;
    const full =
      digits.length === 3
        ? digits
            .split("")
            .map((c) => c + c)
            .join("")
        : digits;
    return parseInt(full, 16);
  }
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(v);
  if (rgb) {
    return (Number(rgb[1]) << 16) | (Number(rgb[2]) << 8) | Number(rgb[3]);
  }
  return null;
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

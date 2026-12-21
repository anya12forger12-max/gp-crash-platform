import { useEffect, useRef } from "react";
import { useGameStore } from "../lib/store";
import { multiplierAt, multBand } from "../lib/multiplier";
import { translate } from "../lib/i18n";

/* ========================================================================
   GameCanvas (Frontend Design Specification §6).

   Draws the plane, the rising curve, the grid and the hero multiplier.
   The multiplier is interpolated from the server-synced clock using the
   same pure formula as the server; the server stays authoritative.
   ======================================================================== */

const BAND_COLORS = {
  low: "#4aa3ff",
  mid: "#a76bff",
  high: "#ff5fb0",
};

interface Star {
  x: number;
  y: number;
  r: number;
  speed: number;
}

export function GameCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const starsRef = useRef<Star[]>([]);
  const rafRef = useRef<number>(0);
  // Cached layout size: reading getBoundingClientRect() every frame forces a
  // synchronous layout and shows up as jank on slower machines.
  const sizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    // Background stars for a sense of motion.
    const initStars = () => {
      const { w, h } = sizeRef.current;
      starsRef.current = Array.from({ length: reducedMotion ? 10 : 40 }, () => ({
        x: Math.random() * w,
        y: Math.random() * h,
        r: Math.random() * 1.6 + 0.3,
        speed: Math.random() * 12 + 4,
      }));
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      sizeRef.current = { w: rect.width, h: rect.height };
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      initStars();
    };
    resize();
    window.addEventListener("resize", resize);

    let last = performance.now();

    const draw = (now: number) => {
      rafRef.current = requestAnimationFrame(draw);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;

      const s = useGameStore.getState();
      const W = sizeRef.current.w;
      const H = sizeRef.current.h;
      if (W === 0 || H === 0) return;

      ctx.clearRect(0, 0, W, H);

      // ---- background stars ----
      ctx.save();
      for (const star of starsRef.current) {
        star.x -= star.speed * dt;
        if (star.x < 0) star.x = W;
        ctx.globalAlpha = 0.25;
        ctx.fillStyle = "#8b94a7";
        ctx.beginPath();
        ctx.arc(star.x, star.y, star.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // ---- current multiplier ----
      let mult = 1;
      if (s.state === "FLYING" && s.flightStart > 0) {
        mult = multiplierAt(s.serverNow() - s.flightStart);
      } else if (s.state === "CRASHED" && s.crashMult) {
        mult = Number(s.crashMult);
      } else if (s.lastTick) {
        mult = Number(s.lastTick.mult);
      }

      const band = multBand(mult);
      const color = s.state === "CRASHED" ? "#e0334a" : BAND_COLORS[band];

      // ---- grid axes ----
      ctx.save();
      ctx.strokeStyle = "rgba(139,148,167,0.12)";
      ctx.lineWidth = 1;
      for (let gy = 1; gy <= 4; gy++) {
        const y = H - (H * 0.82 * gy) / 4;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
        ctx.stroke();
        ctx.fillStyle = "rgba(139,148,167,0.45)";
        ctx.font = "11px ui-monospace, Menlo, monospace";
        ctx.fillText(`${Number(gy === 4 ? mult : 1 + (mult - 1) * gy / 4).toFixed(2)}x`, 8, y - 4);
      }
      ctx.restore();

      // ---- curve ----
      if (mult > 1 || s.state === "CRASHED") {
        const maxScale = Math.max(2, mult * 1.15);
        const padX = W * 0.04;
        const baseY = H * 0.92;

        const pointAt = (m: number, frac: number) => {
          const x = padX + (W - padX * 2) * frac;
          const y = baseY - (baseY - H * 0.18) * ((m - 1) / (maxScale - 1));
          return { x, y };
        };

        // Sample the multiplier curve up to now.
        const samples = 60;
        const elapsed = s.state === "FLYING" && s.flightStart > 0 ? s.serverNow() - s.flightStart : 0;
        const flightElapsedForCrash = s.state === "CRASHED" ? Math.log(Math.max(mult, 1)) / 0.00006 : elapsed;
        const span = Math.max(1000, flightElapsedForCrash * 1.1);

        ctx.save();
        ctx.beginPath();
        let first = true;
        const pts: Array<{ x: number; y: number }> = [];
        for (let i = 0; i <= samples; i++) {
          const frac = i / samples;
          const t = span * frac;
          const m = s.state === "CRASHED" && i === samples ? mult : multiplierAt(t);
          const p = pointAt(m, frac);
          pts.push(p);
          if (first) {
            ctx.moveTo(p.x, p.y);
            first = false;
          } else {
            ctx.lineTo(p.x, p.y);
          }
        }

        // Filled area under the line.
        const grad = ctx.createLinearGradient(0, 0, 0, baseY);
        grad.addColorStop(0, color + "44");
        grad.addColorStop(1, color + "00");
        ctx.lineTo(padX + (W - padX * 2), baseY);
        ctx.lineTo(padX, baseY);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();

        // Bright stroke on top with a cheap two-pass glow (shadowBlur is very
        // slow in software rendering and this runs every frame).
        ctx.beginPath();
        pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.strokeStyle = color + "33";
        ctx.lineWidth = 10;
        ctx.lineJoin = "round";
        ctx.stroke();

        ctx.beginPath();
        pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.strokeStyle = color;
        ctx.lineWidth = 3;
        ctx.lineJoin = "round";
        ctx.stroke();
        ctx.restore();

        // ---- plane at the curve end ----
        const end = pts[pts.length - 1];
        const prev = pts[pts.length - 6] ?? pts[0];
        const angle = Math.atan2(end.y - prev.y, end.x - prev.x);

        ctx.save();
        ctx.translate(end.x, end.y);
        ctx.rotate(angle);
        drawPlane(ctx, color, s.state === "CRASHED");
        ctx.restore();
      }

      // ---- hero multiplier text ----
      ctx.save();
      ctx.textAlign = "center";
      ctx.fillStyle = color;
      ctx.font = `800 ${Math.min(84, Math.max(42, W * 0.08))}px ui-monospace, Menlo, monospace`;
      const label = s.state === "CRASHED" ? `${Number(s.crashMult ?? 1).toFixed(2)}x` : `${mult.toFixed(2)}x`;
      ctx.fillText(label, W / 2, H * 0.42);
      ctx.fillStyle = "rgba(139,148,167,0.9)";
      ctx.font = "600 14px system-ui, sans-serif";
      const sub =
        s.state === "BETTING" ? translate(s.language, "canvas.placeBets") :
        s.state === "FLYING" ? translate(s.language, "canvas.flying") :
        s.state === "CRASHED" ? translate(s.language, "canvas.flewAway") : translate(s.language, "canvas.waiting");
      ctx.fillText(sub, W / 2, H * 0.42 + 34);
      ctx.restore();
    };

    rafRef.current = requestAnimationFrame(draw);

    // Stop the ticker while the tab is hidden (Frontend Design §6).
    const onVisibility = () => {
      if (document.hidden) {
        cancelAnimationFrame(rafRef.current);
      } else {
        last = performance.now();
        rafRef.current = requestAnimationFrame(draw);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelAnimationFrame(rafRef.current);
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return <canvas ref={canvasRef} className="game-canvas" aria-hidden="true" />;
}

function drawPlane(ctx: CanvasRenderingContext2D, color: string, crashed: boolean): void {
  ctx.save();
  ctx.fillStyle = color;

  // Simple vector plane: fuselage, wing, tail.
  ctx.beginPath();
  ctx.moveTo(-22, 0);
  ctx.lineTo(6, -4);
  ctx.lineTo(14, -2);
  ctx.lineTo(18, 0);
  ctx.lineTo(14, 2);
  ctx.lineTo(6, 4);
  ctx.lineTo(-22, 0);
  ctx.closePath();
  ctx.fill();

  // Wing.
  ctx.beginPath();
  ctx.moveTo(-2, -1);
  ctx.lineTo(-14, -13);
  ctx.lineTo(-8, -13);
  ctx.lineTo(4, -1);
  ctx.closePath();
  ctx.fill();

  // Tail.
  ctx.beginPath();
  ctx.moveTo(-16, -1);
  ctx.lineTo(-22, -9);
  ctx.lineTo(-17, -9);
  ctx.lineTo(-11, -1);
  ctx.closePath();
  ctx.fill();

  if (crashed) {
    ctx.fillStyle = "#e0334a";
    ctx.beginPath();
    ctx.arc(20, 5, 3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

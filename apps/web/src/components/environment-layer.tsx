import { useEffect, useRef, type CSSProperties } from "react";
import type { SceneIdentity } from "../lib/environment/environments.js";
import type { EnvironmentQuality } from "../lib/environment/use-environment.js";
import { ART, ArtImage } from "./visual-system.js";

/**
 * Deterministic light positions. No Math.random() at render time: the scene
 * must be stable across re-renders, snapshots and route changes.
 */
const PARTICLES = [
  { x: 6, y: 18, size: 2, delay: 0, duration: 17, dx: 14 },
  { x: 17, y: 72, size: 3, delay: 3, duration: 22, dx: -10 },
  { x: 27, y: 34, size: 2, delay: 7, duration: 19, dx: 18 },
  { x: 38, y: 88, size: 2, delay: 1, duration: 25, dx: -16 },
  { x: 47, y: 12, size: 3, delay: 5, duration: 21, dx: 12 },
  { x: 56, y: 61, size: 2, delay: 9, duration: 18, dx: -12 },
  { x: 64, y: 29, size: 2, delay: 2, duration: 24, dx: 16 },
  { x: 73, y: 79, size: 3, delay: 6, duration: 20, dx: -14 },
  { x: 81, y: 43, size: 2, delay: 4, duration: 23, dx: 10 },
  { x: 89, y: 66, size: 2, delay: 8, duration: 16, dx: -18 },
  { x: 94, y: 21, size: 3, delay: 11, duration: 26, dx: 12 },
  { x: 12, y: 51, size: 2, delay: 13, duration: 20, dx: -8 },
  { x: 68, y: 94, size: 2, delay: 10, duration: 27, dx: 14 },
  { x: 34, y: 57, size: 2, delay: 14, duration: 19, dx: -11 },
] as const;

/**
 * The only full-screen visual layer in the app. It is fixed, never focusable,
 * never interactive, and owns its own rAF only while visible and uncovered.
 */
export function EnvironmentLayer({
  identity,
  quality,
  paused,
  visible,
}: {
  identity: SceneIdentity;
  quality: EnvironmentQuality;
  paused: boolean;
  visible: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reset = () => {
      el.style.setProperty("--env-shift-x", "0px");
      el.style.setProperty("--env-shift-y", "0px");
      el.style.setProperty("--env-scroll", "0px");
    };
    if (quality !== "high" || paused || !visible) {
      reset();
      return;
    }

    const target = { x: 0, y: 0, scroll: 0 };
    const current = { x: 0, y: 0, scroll: 0 };
    let frame = 0;

    const tick = () => {
      current.x += (target.x - current.x) * 0.08;
      current.y += (target.y - current.y) * 0.08;
      current.scroll += (target.scroll - current.scroll) * 0.12;
      el.style.setProperty("--env-shift-x", `${current.x.toFixed(2)}px`);
      el.style.setProperty("--env-shift-y", `${current.y.toFixed(2)}px`);
      el.style.setProperty("--env-scroll", `${current.scroll.toFixed(2)}px`);
      const moving = Math.abs(target.x - current.x) > 0.01
        || Math.abs(target.y - current.y) > 0.01
        || Math.abs(target.scroll - current.scroll) > 0.05;
      frame = moving ? window.requestAnimationFrame(tick) : 0;
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(tick);
    };
    const onPointer = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      target.x = (event.clientX / Math.max(window.innerWidth, 1) - 0.5) * -12;
      target.y = (event.clientY / Math.max(window.innerHeight, 1) - 0.5) * -8;
      schedule();
    };
    const onScroll = () => {
      target.scroll = Math.min(window.scrollY, 600) * 0.03;
      schedule();
    };

    window.addEventListener("pointermove", onPointer, { passive: true });
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("scroll", onScroll);
      reset();
    };
  }, [identity, quality, paused, visible]);

  const particles = quality === "low" ? PARTICLES.slice(0, 6) : PARTICLES;
  const showParticles = quality !== "off" && identity.particle !== "none";

  return (
    <div ref={ref} aria-hidden className="env-layer" data-scene={identity.id} data-particle={identity.particle}>
      <div className="env-layer__art">
        <ArtImage artwork={ART[identity.artKey]} eager={identity.id === "skyline"} />
      </div>
      <div className="env-layer__wash" />
      <div className="env-layer__grid" />
      <div className="env-layer__haze" />
      <div className="env-layer__light env-layer__light--a" />
      <div className="env-layer__light env-layer__light--b" />
      <div className="env-layer__streaks" />
      <div className="env-layer__reticle" />
      <div className="env-layer__particles">
        {showParticles
          ? particles.map((p) => (
              <span
                key={`${p.x}-${p.y}`}
                className="env-layer__particle"
                style={{
                  "--px": `${p.x}%`,
                  "--py": `${p.y}%`,
                  "--ps": `${p.size}px`,
                  "--pd": `${p.delay}s`,
                  "--pt": `${p.duration}s`,
                  "--pdx": `${p.dx}px`,
                } as CSSProperties}
              />
            ))
          : null}
      </div>
      <div className="env-layer__vignette" />
    </div>
  );
}

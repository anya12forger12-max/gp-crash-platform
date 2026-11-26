import { useCallback, useEffect, useState } from "react";
import { matchMediaOrNull, useReducedMotion } from "@gp/ui";

const BOOT_KEY = "neo-boot-seen-v1";
const BOOT_DURATION = 2600;

function alreadySeen(): boolean {
  try {
    return globalThis.localStorage?.getItem(BOOT_KEY) === "1";
  } catch {
    return false;
  }
}

function constrainedDevice(): boolean {
  if (matchMediaOrNull("(pointer: coarse)")?.matches) return true;
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData) return true;
  return (navigator.hardwareConcurrency ?? 8) <= 2;
}

/**
 * Optional first-entry sequence. It sits above the live application but never
 * captures pointer events except on Skip, and it removes itself on a timer even
 * if the browser stalls the CSS animations.
 */
export function BootSequence() {
  const reducedMotion = useReducedMotion();
  const [active, setActive] = useState(false);

  const finish = useCallback(() => {
    try {
      globalThis.localStorage?.setItem(BOOT_KEY, "1");
    } catch {
      // storage is optional: the sequence still ends, it may simply run again
    }
    document.documentElement.dataset.neoBooted = "1";
    setActive(false);
  }, []);

  useEffect(() => {
    if (reducedMotion || alreadySeen() || constrainedDevice()) return;
    setActive(true);
  }, [reducedMotion]);

  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(finish, BOOT_DURATION);
    return () => window.clearTimeout(timer);
  }, [active, finish]);

  if (!active) return null;

  return (
    <div className="neo-boot pointer-events-none fixed inset-0 z-[9997] overflow-hidden" role="presentation">
      <div aria-hidden className="neo-boot-signal">
        <span />
        <span />
        <span />
      </div>

      <div aria-hidden className="neo-boot-identity">
        <div className="neo-boot-frame">
          <span className="neo-boot-plane">✦</span>
          <p className="font-display text-[var(--text-3xl)] font-extrabold tracking-[-0.04em]">
            NEO<span className="text-[var(--accent)]">·</span>2077
          </p>
          <p className="neo-boot-caption">CASINO OPERATING ENVIRONMENT</p>
        </div>
      </div>

      <div aria-hidden className="neo-boot-city">
        <span /><span /><span /><span /><span /><span /><span /><span />
      </div>
      <div aria-hidden className="neo-boot-casino" />

      <button
        type="button"
        onClick={finish}
        className="neo-boot-skip pointer-events-auto absolute bottom-6 right-6 min-h-11 rounded-[var(--radius-chip)] border border-[var(--hairline)] bg-[var(--surface)]/80 px-4 text-[var(--text-xs)] font-bold uppercase tracking-[0.16em] text-[var(--text-muted)] backdrop-blur-sm transition-colors hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--info)]"
      >
        Skip intro
      </button>
    </div>
  );
}

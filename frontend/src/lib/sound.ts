/* ========================================================================
   Sound design (Frontend Design Specification §14).

   Short synthesized cues for bet, cash-out, crash and round start. No audio
   assets are shipped: tones are generated with Web Audio. Sound is off until
   the player opts in (browser autoplay rules) and the choice is remembered.
   ======================================================================== */

const STORAGE_KEY = "aviator.sound";

let ctx: AudioContext | null = null;
let enabled = false;

try {
  enabled = localStorage.getItem(STORAGE_KEY) === "1";
} catch {
  enabled = false;
}

function ensureContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!ctx) {
    const Ctor = window.AudioContext ?? (window as any).webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
  }
  if (ctx.state === "suspended") {
    void ctx.resume();
  }
  return ctx;
}

/** Browsers only allow audio after a gesture; resume on the first one. */
if (typeof window !== "undefined") {
  const unlock = () => {
    if (enabled) ensureContext();
    window.removeEventListener("pointerdown", unlock);
    window.removeEventListener("keydown", unlock);
  };
  window.addEventListener("pointerdown", unlock, { passive: true });
  window.addEventListener("keydown", unlock);
}

export function soundEnabled(): boolean {
  return enabled;
}

export function setSoundEnabled(on: boolean): void {
  enabled = on;
  try {
    localStorage.setItem(STORAGE_KEY, on ? "1" : "0");
  } catch {
    /* private mode: keep the in-memory choice */
  }
  if (on) ensureContext();
}

function tone(opts: {
  freq: number;
  duration: number;
  type?: OscillatorType;
  gain?: number;
  delay?: number;
  slideTo?: number;
}): void {
  if (!enabled) return;
  const audio = ensureContext();
  if (!audio) return;

  const t0 = audio.currentTime + (opts.delay ?? 0);
  const osc = audio.createOscillator();
  const amp = audio.createGain();

  osc.type = opts.type ?? "sine";
  osc.frequency.setValueAtTime(opts.freq, t0);
  if (opts.slideTo !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, opts.slideTo), t0 + opts.duration);
  }

  const peak = opts.gain ?? 0.05;
  amp.gain.setValueAtTime(0.0001, t0);
  amp.gain.exponentialRampToValueAtTime(peak, t0 + 0.01);
  amp.gain.exponentialRampToValueAtTime(0.0001, t0 + opts.duration);

  osc.connect(amp).connect(audio.destination);
  osc.start(t0);
  osc.stop(t0 + opts.duration + 0.02);
}

export const sounds = {
  /** Bet placed: short rising blip. */
  bet(): void {
    tone({ freq: 520, duration: 0.08, type: "triangle", gain: 0.04 });
    tone({ freq: 780, duration: 0.08, type: "triangle", gain: 0.03, delay: 0.06 });
  },
  /** Cash-out: bright two-note reward. */
  cashout(): void {
    tone({ freq: 660, duration: 0.1, type: "sine", gain: 0.05 });
    tone({ freq: 990, duration: 0.14, type: "sine", gain: 0.05, delay: 0.09 });
  },
  /** Crash: descending saw. */
  crash(): void {
    tone({ freq: 320, duration: 0.35, type: "sawtooth", gain: 0.04, slideTo: 60 });
  },
  /** Round start: soft double tick. */
  start(): void {
    tone({ freq: 440, duration: 0.07, type: "square", gain: 0.025 });
    tone({ freq: 440, duration: 0.07, type: "square", gain: 0.025, delay: 0.12 });
  },
};

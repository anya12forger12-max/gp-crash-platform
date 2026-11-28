import type { EnvironmentId } from "../app/environments.js";

/**
 * Transition audio bridge.
 *
 * Sound stays muted by default: nothing is created, loaded or played until the
 * player explicitly enables it. A later centralized audio system (Phase 40) can
 * register itself with `registerTransitionAudio`; until then this tiny WebAudio
 * cue player is enough to give navigation optional feedback without shipping
 * audio assets or interrupting the player.
 */
export type TransitionCue =
  | "navigate"
  | "game-launch"
  | "vip"
  | "tournament"
  | "nexus"
  | "auth"
  | "open"
  | "close"
  | "success"
  | "error";

export interface TransitionAudioEngine {
  play(cue: TransitionCue): void;
  setEnvironment?(environment: EnvironmentId): void;
}

const SETTINGS_KEY = "neo-audio-enabled";
const CUE_FREQUENCY: Record<TransitionCue, number> = {
  navigate: 520,
  "game-launch": 660,
  vip: 440,
  tournament: 580,
  nexus: 720,
  auth: 480,
  open: 600,
  close: 380,
  success: 780,
  error: 220,
};

const ENVIRONMENT_GAIN: Record<EnvironmentId, number> = {
  dashboard: 0.7,
  game: 0.65,
  vip: 0.5,
  tournament: 0.75,
  nexus: 0.45,
  social: 0.6,
  studio: 0.55,
  wallet: 0.55,
  auth: 0.5,
  public: 0.5,
};

function readEnabled(): boolean {
  try {
    return globalThis.localStorage?.getItem(SETTINGS_KEY) === "true";
  } catch {
    return false;
  }
}

let registered: TransitionAudioEngine | null = null;

/** Called by a future audio system; passing null restores the local fallback. */
export function registerTransitionAudio(engine: TransitionAudioEngine | null): void {
  registered = engine;
}

class TransitionAudioController {
  private enabled = readEnabled();
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private lastPlayed = new Map<TransitionCue, number>();

  get isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(value: boolean): void {
    this.enabled = value;
    try {
      globalThis.localStorage?.setItem(SETTINGS_KEY, String(value));
    } catch {
      // private mode / disabled storage must never make audio throw
    }
  }

  setEnvironment(environment: EnvironmentId): void {
    if (!this.enabled) return;
    if (registered?.setEnvironment) {
      registered.setEnvironment(environment);
      return;
    }
    const context = this.context;
    const master = this.master;
    if (!context || !master) return;
    const now = context.currentTime;
    master.gain.cancelScheduledValues(now);
    master.gain.setValueAtTime(master.gain.value, now);
    master.gain.linearRampToValueAtTime(ENVIRONMENT_GAIN[environment], now + 0.35);
  }

  play(cue: TransitionCue): void {
    if (!this.enabled) return;
    if (registered) {
      registered.play(cue);
      return;
    }
    const AudioContextCtor =
      globalThis.AudioContext ??
      (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextCtor) return;

    try {
      this.context ??= new AudioContextCtor();
      const context = this.context;
      if (context.state === "suspended") void context.resume().catch(() => undefined);
      const now = context.currentTime;
      // Rapid clicks and a route change firing at the same time must not layer
      // the same cue twice.
      if (now - (this.lastPlayed.get(cue) ?? -1) < 0.12) return;
      this.lastPlayed.set(cue, now);

      this.master ??= context.createGain();
      this.master.gain.value = 0.6;
      const oscillator = context.createOscillator();
      const envelope = context.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = CUE_FREQUENCY[cue];
      envelope.gain.setValueAtTime(0.0001, now);
      envelope.gain.exponentialRampToValueAtTime(0.035, now + 0.02);
      envelope.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
      oscillator.connect(envelope);
      envelope.connect(this.master);
      this.master.connect(context.destination);
      oscillator.start(now);
      oscillator.stop(now + 0.18);
    } catch {
      // Audio is decorative; a blocked or unavailable device never breaks a route.
    }
  }
}

export const transitionAudio = new TransitionAudioController();

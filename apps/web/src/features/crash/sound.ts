/**
 * Prompt 4 §14 — short, locally generated sound cues.
 *
 * No audio assets are shipped: the tones are synthesised with Web Audio so the
 * original design does not reuse anyone's artwork or sounds. Sound is OFF by
 * default and the choice is persisted. An `AudioContext` is only created after
 * a cue is actually played, which happens after a user gesture, so browser
 * autoplay rules are respected.
 */

const SOUND_KEY = "gp.sound";

export type SoundCue = "bet" | "cashout" | "crash" | "round";

export function soundEnabled(): boolean {
  try {
    return globalThis.localStorage?.getItem(SOUND_KEY) === "1";
  } catch {
    return false;
  }
}

export function setSoundEnabled(enabled: boolean): void {
  try {
    globalThis.localStorage?.setItem(SOUND_KEY, enabled ? "1" : "0");
  } catch {
    // private mode: the setting is best-effort and never blocks play
  }
}

const TONES: Record<SoundCue, number> = {
  bet: 420,
  cashout: 740,
  crash: 180,
  round: 540,
};

let context: AudioContext | null = null;

/** A no-op when disabled, unavailable, or in a non-browser test environment. */
export function playCue(cue: SoundCue): void {
  if (!soundEnabled()) return;
  const scope = globalThis as typeof globalThis & {
    webkitAudioContext?: new () => AudioContext;
  };
  const Ctor = scope.AudioContext ?? scope.webkitAudioContext;
  if (!Ctor) return;
  try {
    context ??= new Ctor();
    if (context.state === "suspended") void context.resume();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const start = context.currentTime;
    oscillator.type = cue === "crash" ? "sawtooth" : "sine";
    oscillator.frequency.setValueAtTime(TONES[cue], start);
    if (cue === "cashout") oscillator.frequency.exponentialRampToValueAtTime(TONES[cue] * 1.3, start + 0.12);
    if (cue === "crash") oscillator.frequency.exponentialRampToValueAtTime(TONES[cue] * 0.6, start + 0.18);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.08, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.2);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(start);
    oscillator.stop(start + 0.21);
  } catch {
    // audio is decorative; a failure must never interrupt a money action
  }
}

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Volume2, VolumeX } from "lucide-react";

type Cue = "navigate" | "tap";

interface CinematicSoundApi {
  enabled: boolean;
  toggle: () => void;
  playCue: (cue: Cue) => void;
}

const CinematicSoundContext = createContext<CinematicSoundApi>({
  enabled: false,
  toggle: () => undefined,
  playCue: () => undefined,
});

type AudioWindow = Window & { webkitAudioContext?: typeof AudioContext };

/**
 * Optional ambience generated in the browser: there are no audio files to
 * download and nothing can autoload. The AudioContext is only created after an
 * explicit user gesture, so muted-by-default is a property of the code, not a
 * UI promise.
 */
export function CinematicSoundProvider({ children }: { children: ReactNode }) {
  const [enabled, setEnabled] = useState(false);
  const contextRef = useRef<AudioContext | null>(null);
  const masterRef = useRef<GainNode | null>(null);
  const ambientRef = useRef<Array<{ stop: () => void }> | null>(null);

  const ensureContext = useCallback(() => {
    if (typeof window === "undefined") return null;
    const Ctor = window.AudioContext ?? (window as AudioWindow).webkitAudioContext;
    if (!Ctor) return null;
    if (!contextRef.current) {
      const context = new Ctor();
      const master = context.createGain();
      master.gain.value = 0;
      master.connect(context.destination);
      contextRef.current = context;
      masterRef.current = master;
    }
    void contextRef.current.resume();
    return contextRef.current;
  }, []);

  const stopAmbient = useCallback(() => {
    for (const node of ambientRef.current ?? []) {
      try {
        node.stop();
      } catch {
        // A source that already ended is not an error for the UI.
      }
    }
    ambientRef.current = null;
  }, []);

  const startAmbient = useCallback((context: AudioContext, master: GainNode) => {
    if (ambientRef.current) return;

    const bus = context.createGain();
    bus.gain.value = 1;
    bus.connect(master);

    const seconds = 2;
    const buffer = context.createBuffer(1, context.sampleRate * seconds, context.sampleRate);
    const channel = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < channel.length; i += 1) {
      // Brown-ish noise reads as distant city rain/crowd rather than static.
      last = (last + (Math.random() * 2 - 1) * 0.02) * 0.996;
      channel[i] = last;
    }
    const noise = context.createBufferSource();
    noise.buffer = buffer;
    noise.loop = true;
    const lowpass = context.createBiquadFilter();
    lowpass.type = "lowpass";
    lowpass.frequency.value = 420;
    const noiseGain = context.createGain();
    noiseGain.gain.value = 0.9;
    noise.connect(lowpass).connect(noiseGain).connect(bus);

    const drone = context.createOscillator();
    drone.type = "sine";
    drone.frequency.value = 55;
    const droneGain = context.createGain();
    droneGain.gain.value = 0.035;
    drone.connect(droneGain).connect(bus);

    const shimmer = context.createOscillator();
    shimmer.type = "triangle";
    shimmer.frequency.value = 164.81;
    const shimmerGain = context.createGain();
    shimmerGain.gain.value = 0.006;
    shimmer.connect(shimmerGain).connect(bus);

    noise.start();
    drone.start();
    shimmer.start();
    ambientRef.current = [noise, drone, shimmer];
  }, []);

  const toggle = useCallback(() => {
    setEnabled((current) => {
      const next = !current;
      const context = ensureContext();
      const master = masterRef.current;
      if (next && context && master) {
        master.gain.setTargetAtTime(0.55, context.currentTime, 0.25);
        startAmbient(context, master);
      } else if (!next && context && master) {
        master.gain.setTargetAtTime(0, context.currentTime, 0.12);
        stopAmbient();
      }
      return next;
    });
  }, [ensureContext, startAmbient, stopAmbient]);

  const playCue = useCallback(
    (cue: Cue) => {
      if (!enabled) return;
      const context = ensureContext();
      const master = masterRef.current;
      if (!context || !master) return;

      const now = context.currentTime;
      const oscillator = context.createOscillator();
      const envelope = context.createGain();
      oscillator.type = cue === "navigate" ? "sine" : "triangle";
      oscillator.frequency.setValueAtTime(cue === "navigate" ? 520 : 760, now);
      oscillator.frequency.exponentialRampToValueAtTime(cue === "navigate" ? 680 : 920, now + 0.09);
      envelope.gain.setValueAtTime(0.0001, now);
      envelope.gain.exponentialRampToValueAtTime(cue === "navigate" ? 0.04 : 0.022, now + 0.012);
      envelope.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);
      oscillator.connect(envelope).connect(master);
      oscillator.start(now);
      oscillator.stop(now + 0.21);
    },
    [enabled, ensureContext],
  );

  useEffect(() => {
    return () => {
      stopAmbient();
      void contextRef.current?.close();
    };
  }, [stopAmbient]);

  const value = useMemo(() => ({ enabled, toggle, playCue }), [enabled, toggle, playCue]);
  return <CinematicSoundContext.Provider value={value}>{children}</CinematicSoundContext.Provider>;
}

export function useCinematicSound(): CinematicSoundApi {
  return useContext(CinematicSoundContext);
}

export function SoundscapeControl({ compact = false }: { compact?: boolean }) {
  const { enabled, toggle } = useCinematicSound();
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={enabled ? "Mute atmosphere" : "Enable atmosphere"}
      aria-pressed={enabled}
      className={`cine-sound-control ${compact ? "cine-sound-control--compact" : ""}`}
    >
      {enabled ? <Volume2 size={15} aria-hidden /> : <VolumeX size={15} aria-hidden />}
      {compact ? null : <span>{enabled ? "Sound on" : "Sound off"}</span>}
    </button>
  );
}

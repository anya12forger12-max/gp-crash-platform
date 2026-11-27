import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useReducedMotion } from "framer-motion";
import { staticVariants, type Variants } from "./tokens.js";

export type MotionQuality = "full" | "lite";

export interface MotionPreferences {
  /** OS preference plus the app's ambient switch, resolved for this render. */
  reduced: boolean;
  /** Raw OS preference (`prefers-reduced-motion`), independent of user toggles. */
  systemReduced: boolean;
  /** Ambient/parallax/scroll storytelling. On by default. */
  ambient: boolean;
  /** Optional halo cursor. Off by default and desktop-pointer only. */
  cursor: boolean;
  /** True for a mouse/trackpad, false for touch or hybrid-primary devices. */
  finePointer: boolean;
  /** Lower-quality fallback for weak devices. */
  quality: MotionQuality;
  setAmbient: (value: boolean) => void;
  setCursor: (value: boolean) => void;
}

const STORAGE_KEY = "gp.motion.v1";

interface StoredSettings {
  ambient?: boolean;
  cursor?: boolean;
}

function readStored(): StoredSettings {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as StoredSettings;
    return {
      ambient: typeof parsed.ambient === "boolean" ? parsed.ambient : undefined,
      cursor: typeof parsed.cursor === "boolean" ? parsed.cursor : undefined,
    };
  } catch {
    // Storage can be blocked in a WebView private mode; motion must still work.
    return {};
  }
}

function detectFinePointer(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(pointer: fine)").matches && (navigator.maxTouchPoints ?? 0) === 0;
}

function detectQuality(): MotionQuality {
  if (typeof navigator === "undefined") return "full";
  const cores = navigator.hardwareConcurrency ?? 8;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  return cores <= 2 || memory <= 2 ? "lite" : "full";
}

const noop = () => undefined;

const fallback: MotionPreferences = {
  reduced: false,
  systemReduced: false,
  ambient: true,
  cursor: false,
  finePointer: false,
  quality: "full",
  setAmbient: noop,
  setCursor: noop,
};

const MotionPreferencesContext = createContext<MotionPreferences>(fallback);

export function MotionProvider({ children }: { children: ReactNode }) {
  const systemReduced = useReducedMotion() === true;
  const initial = useMemo(readStored, []);
  const [ambient, setAmbient] = useState(initial.ambient ?? true);
  const [cursor, setCursor] = useState(initial.cursor ?? false);
  const [finePointer, setFinePointer] = useState(detectFinePointer);
  const [quality, setQuality] = useState<MotionQuality>(detectQuality);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ambient, cursor }));
    } catch {
      // Non-fatal: the toggles remain valid for this session.
    }
  }, [ambient, cursor]);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const pointer = window.matchMedia("(pointer: fine)");
    const update = () => setFinePointer(pointer.matches && (navigator.maxTouchPoints ?? 0) === 0);
    update();
    pointer.addEventListener("change", update);
    return () => pointer.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    // Low-memory WebViews get a reduced feature set without changing the OS
    // setting. Seeing a media change here is rare, but the listener is cheap.
    const onResize = () => setQuality(detectQuality());
    window.addEventListener("resize", onResize, { passive: true });
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const value = useMemo<MotionPreferences>(
    () => ({
      reduced: systemReduced || !ambient,
      systemReduced,
      ambient,
      cursor: cursor && finePointer && !systemReduced,
      finePointer,
      quality,
      setAmbient,
      setCursor,
    }),
    [systemReduced, ambient, cursor, finePointer, quality],
  );

  return <MotionPreferencesContext.Provider value={value}>{children}</MotionPreferencesContext.Provider>;
}

export function useMotionPreferences(): MotionPreferences {
  return useContext(MotionPreferencesContext);
}

/** Resolve a variant set to a no-motion equivalent when appropriate. */
export function useMotionVariants(variants: Variants): Variants {
  const { reduced } = useMotionPreferences();
  return useMemo(() => (reduced ? staticVariants(variants) : variants), [reduced, variants]);
}

/** Gate for continuous/spatial effects (parallax, tilt, halo cursor). */
export function useSpatialMotion(): boolean {
  const { reduced, finePointer, quality } = useMotionPreferences();
  return !reduced && finePointer && quality === "full";
}

export { MotionPreferencesContext };

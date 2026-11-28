import { useEffect, useMemo, useState } from "react";
import { usePersonalization } from "../personalization/personalization-engine.js";
import { useReducedMotion } from "../reduced-motion.js";
import { sceneForPath, type SceneIdentity } from "./environments.js";

export type EnvironmentQuality = "off" | "low" | "high";

export interface EnvironmentState {
  identity: SceneIdentity;
  quality: EnvironmentQuality;
  paused: boolean;
  visible: boolean;
}

const ENV_DATA_KEYS = [
  "envScene",
  "envArt",
  "envQuality",
  "envAtmosphere",
  "envContrast",
  "envFont",
  "envDensity",
  "envAccent",
  "envPaused",
  "envVisible",
] as const;

const ENV_STYLE_KEYS = [
  "--env-accent",
  "--env-accent-2",
  "--env-user-accent",
  "--env-art-opacity",
  "--env-fog-opacity",
  "--env-grid-opacity",
  "--env-particle-opacity",
  "--env-parallax",
  "--env-speed",
  "--env-atmosphere-scale",
] as const;

/** Conservative capability check; never reads GPU or fingerprint data. */
function detectLowPower(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  const device = navigator as Navigator & { deviceMemory?: number };
  const cores = typeof device.hardwareConcurrency === "number" ? device.hardwareConcurrency : 8;
  const memory = typeof device.deviceMemory === "number" ? device.deviceMemory : 8;
  const coarsePhone = window.matchMedia?.("(max-width: 700px)").matches
    && window.matchMedia?.("(pointer: coarse)").matches;
  return cores <= 4 || memory <= 4 || Boolean(coarsePhone);
}

/**
 * Applies the single environment contract to the document root.
 *
 * All values come from the player's own saved choices, the OS motion setting
 * and cheap device capability hints. Nothing here starts a render loop; the
 * backdrop layer owns the only rAF work and pauses it when hidden or covered.
 */
export function useEnvironment(path: string, paused = false): EnvironmentState {
  const identity = useMemo(() => sceneForPath(path), [path]);
  const { preferences } = usePersonalization();
  const {
    themeIntensity,
    backgroundAtmosphere,
    animationIntensity,
    highContrast,
    fontSize,
    dashboardDensity,
    accentColor,
    reducedMotion,
  } = preferences;
  const systemReduced = useReducedMotion();
  const [lowPower, setLowPower] = useState(detectLowPower);
  const [visible, setVisible] = useState(() =>
    typeof document === "undefined" || document.visibilityState !== "hidden");

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const narrow = window.matchMedia("(max-width: 700px)");
    const coarse = window.matchMedia("(pointer: coarse)");
    const update = () => setLowPower(detectLowPower());
    update();
    narrow.addEventListener?.("change", update);
    coarse.addEventListener?.("change", update);
    return () => {
      narrow.removeEventListener?.("change", update);
      coarse.removeEventListener?.("change", update);
    };
  }, []);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const update = () => setVisible(document.visibilityState !== "hidden");
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);

  const quality: EnvironmentQuality =
    systemReduced || reducedMotion || animationIntensity === "reduced"
      ? "off"
      : lowPower && animationIntensity !== "full" && themeIntensity !== "high"
        ? "low"
        : "high";

  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const atmosphereScale = backgroundAtmosphere === "minimal"
      ? 0.45
      : backgroundAtmosphere === "immersive"
        ? 1.3
        : 1;
    const intensityScale = themeIntensity === "low" ? 0.55 : themeIntensity === "high" ? 1.2 : 1;

    root.dataset.envScene = identity.id;
    root.dataset.envArt = identity.artKey;
    root.dataset.envQuality = quality;
    root.dataset.envAtmosphere = backgroundAtmosphere;
    root.dataset.envContrast = highContrast ? "high" : "normal";
    root.dataset.envFont = fontSize;
    root.dataset.envDensity = dashboardDensity;
    root.dataset.envAccent = accentColor;
    root.dataset.envPaused = paused ? "true" : "false";
    root.dataset.envVisible = visible ? "true" : "false";

    root.style.setProperty("--env-accent", `var(${identity.accent})`);
    root.style.setProperty("--env-accent-2", `var(${identity.secondary})`);
    root.style.setProperty("--env-user-accent", `var(--${accentColor})`);
    root.style.setProperty("--env-art-opacity", String(identity.artOpacity));
    root.style.setProperty("--env-fog-opacity", String(identity.fogOpacity));
    root.style.setProperty("--env-grid-opacity", String(identity.gridOpacity));
    root.style.setProperty("--env-particle-opacity", String(identity.particleOpacity));
    root.style.setProperty("--env-parallax", quality === "high" ? `${identity.parallax}px` : "0px");
    root.style.setProperty("--env-speed", `${identity.speedSeconds}s`);
    root.style.setProperty("--env-atmosphere-scale", String(atmosphereScale * intensityScale));

    return () => {
      ENV_DATA_KEYS.forEach((key) => { delete root.dataset[key]; });
      ENV_STYLE_KEYS.forEach((key) => { root.style.removeProperty(key); });
    };
  }, [
    identity,
    quality,
    paused,
    visible,
    themeIntensity,
    backgroundAtmosphere,
    animationIntensity,
    highContrast,
    fontSize,
    dashboardDensity,
    accentColor,
  ]);

  return { identity, quality, paused, visible };
}

import {
  CinematicScene,
  type CinematicSceneKey,
  type VideoSources,
} from "../cinematic/index.js";

export interface EnvironmentBackgroundProps {
  scene: CinematicSceneKey;
  className?: string;
  /** Calm for content screens, vivid for hero moments. */
  intensity?: "calm" | "vivid";
  sources?: VideoSources;
  poster?: string;
}

/**
 * Fixed environmental plate behind a screen. The vector scene always paints;
 * optional licensed footage is layered only when it can actually play.
 */
export function EnvironmentBackground({
  scene,
  className = "",
  intensity = "calm",
  sources,
  poster,
}: EnvironmentBackgroundProps) {
  return (
    <div className={`env-layer env-layer--${intensity} ${className}`.trim()} aria-hidden="true">
      <CinematicScene
        scene={scene}
        sources={sources}
        poster={poster}
        decorative
        className="env-layer__scene"
      />
      <div className="env-layer__depth" />
      <div className="env-layer__veil" />
    </div>
  );
}

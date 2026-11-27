import type { ReactNode } from "react";
import {
  CinematicScene,
  type CinematicSceneKey,
  type VideoSources,
} from "../cinematic/index.js";

export interface CinematicPreviewProps {
  scene: CinematicSceneKey;
  sources?: VideoSources;
  poster?: string;
  className?: string;
  children?: ReactNode;
}

/** Artwork surface that comes alive on hover or keyboard focus. */
export function CinematicPreview({
  scene,
  sources,
  poster,
  className = "",
  children,
}: CinematicPreviewProps) {
  return (
    <div className={`spatial-preview ${className}`.trim()}>
      <div className="spatial-preview__art">
        <CinematicScene scene={scene} sources={sources} poster={poster} decorative />
      </div>
      <div className="spatial-preview__glass" aria-hidden="true" />
      {children ? <div className="spatial-preview__content">{children}</div> : null}
    </div>
  );
}

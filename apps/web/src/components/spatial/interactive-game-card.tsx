import { Link } from "react-router-dom";
import { ArrowUpRight, type LucideIcon } from "lucide-react";
import {
  sceneForGame,
  type CinematicSceneKey,
  type VideoSources,
} from "../cinematic/index.js";
import { CinematicPreview } from "./cinematic-preview.js";
import { NeonIndicator } from "./neon-indicator.js";
import { SpatialCard } from "./spatial-card.js";

export interface InteractiveGameCardProps {
  code: string;
  title: string;
  description?: string;
  meta?: string;
  scene?: CinematicSceneKey;
  icon?: LucideIcon;
  to?: string;
  status?: "live" | "soon";
  badge?: string;
  sources?: VideoSources;
  poster?: string;
  className?: string;
  /** Optional opt-in sound cue; never starts audio by itself. */
  onPlay?: () => void;
}

/**
 * Discovery tile with a real scene and a single premium action. Unreleased
 * games stay visibly unavailable instead of linking into a dead route.
 */
export function InteractiveGameCard({
  code,
  title,
  description,
  meta,
  scene,
  icon: Icon,
  to,
  status = "live",
  badge,
  sources,
  poster,
  className = "",
  onPlay,
}: InteractiveGameCardProps) {
  const live = status === "live";
  const destination = to ?? (code === "crash" ? "/crash" : `/games/${code}`);
  const art = scene ?? sceneForGame(code);

  return (
    <SpatialCard
      depth={live ? 6 : 0}
      glow={live}
      className={`game-card holo-panel holo-panel--cyan holo-panel--raised ${live ? "" : "game-card--soon"} ${className}`.trim()}
    >
      <CinematicPreview scene={art} sources={sources} poster={poster} className="game-card__preview">
        <div className="game-card__content">
          <div className="game-card__top">
            {Icon ? (
              <span className="game-card__icon" aria-hidden="true">
                <Icon size={22} />
              </span>
            ) : null}
            {badge ? <span className="game-card__badge">{badge}</span> : null}
            <NeonIndicator active={live} tone={live ? "cyan" : "gold"} />
          </div>
          <div className="game-card__copy">
            <h3 className="game-card__title">{title}</h3>
            {description ? <p className="game-card__description">{description}</p> : null}
            {meta ? <p className="game-card__meta">{meta}</p> : null}
          </div>
          {live ? (
            <Link
              to={destination}
              className="game-card__cta"
              aria-label={`Play ${title}`}
              onClick={onPlay}
            >
              <span>Play now</span>
              <ArrowUpRight size={16} aria-hidden="true" />
            </Link>
          ) : (
            <button type="button" className="game-card__cta" disabled>
              COMING SOON
            </button>
          )}
        </div>
      </CinematicPreview>
    </SpatialCard>
  );
}

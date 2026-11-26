import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Pause, Play, RotateCcw, Volume2, VolumeX } from "lucide-react";
import {
  SceneArt,
  SCENE_LABELS,
  sceneForGame,
  type CinematicSceneKey,
} from "./scene-art.js";

export type VideoSources = { webm?: string; mp4?: string };

export interface CinematicSceneProps {
  scene: CinematicSceneKey;
  /** Optional licensed footage. When absent, the original animated plate is the shipped experience. */
  sources?: VideoSources;
  poster?: string;
  className?: string;
  /** Show play/pause, mute and replay. Only meaningful when footage exists. */
  controls?: boolean;
  /** Backgrounds are hidden from assistive tech unless they carry controls. */
  decorative?: boolean;
}

/**
 * A cinematic plate that is honest about its media:
 *  - the original SVG scene is always painted, so a slow/failed/missing video
 *    can never leave an empty or broken player behind;
 *  - footage is optional, lazy, muted by default and never autoplays with sound;
 *  - playback pauses off-screen and when the tab is hidden;
 *  - motion and audio preferences are respected.
 */
export function CinematicScene({
  scene,
  sources,
  poster,
  className = "",
  controls = false,
  decorative = true,
}: CinematicSceneProps) {
  const reduce = useReducedMotion();
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [inView, setInView] = useState(true);
  const [tabVisible, setTabVisible] = useState(true);
  const [userPaused, setUserPaused] = useState(false);
  const [muted, setMuted] = useState(true);
  const [videoReady, setVideoReady] = useState(false);
  const [playing, setPlaying] = useState(false);

  const hasVideo = Boolean(sources?.webm || sources?.mp4);
  const isDecorative = decorative && !controls;

  useEffect(() => {
    setUserPaused(false);
    setVideoReady(false);
    setPlaying(false);
  }, [scene]);

  // Only observe when there is actually something to play.
  useEffect(() => {
    if (!hasVideo || typeof IntersectionObserver === "undefined" || !containerRef.current) return;
    const observer = new IntersectionObserver(
      (entries) => setInView(entries[0]?.isIntersecting ?? true),
      { threshold: 0.05 },
    );
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [hasVideo]);

  useEffect(() => {
    if (!hasVideo || typeof document === "undefined") return;
    const sync = () => setTabVisible(!document.hidden);
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => document.removeEventListener("visibilitychange", sync);
  }, [hasVideo]);

  // Muted is a hard default; a user gesture is required to hear anything.
  const shouldPlay = hasVideo && !reduce && inView && tabVisible && !userPaused;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !hasVideo) return;
    video.muted = muted;
    if (shouldPlay) {
      const attempt = video.play();
      if (attempt && typeof attempt.catch === "function") {
        attempt.catch(() => setPlaying(false));
      }
    } else {
      video.pause();
    }
  }, [hasVideo, muted, shouldPlay]);

  const togglePlayback = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      setUserPaused(false);
      const attempt = video.play();
      if (attempt && typeof attempt.catch === "function") attempt.catch(() => setPlaying(false));
    } else {
      setUserPaused(true);
      video.pause();
    }
  }, []);

  const toggleMute = useCallback(() => setMuted((current) => !current), []);

  const replay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = 0;
    setUserPaused(false);
    const attempt = video.play();
    if (attempt && typeof attempt.catch === "function") attempt.catch(() => setPlaying(false));
  }, []);

  return (
    <div
      ref={containerRef}
      className={`cine-scene ${className}`}
      aria-hidden={isDecorative ? true : undefined}
      role={isDecorative ? undefined : "img"}
      aria-label={isDecorative ? undefined : SCENE_LABELS[scene]}
      data-scene={scene}
    >
      <SceneArt scene={scene} className="cine-scene__art" />
      {hasVideo ? (
        <video
          ref={videoRef}
          className={`cine-scene__video ${videoReady ? "is-ready" : ""}`}
          aria-label={SCENE_LABELS[scene]}
          muted={muted}
          loop
          playsInline
          preload={inView ? "metadata" : "none"}
          poster={poster}
          onCanPlay={() => setVideoReady(true)}
          onLoadedData={() => setVideoReady(true)}
          onError={() => setVideoReady(false)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
        >
          {sources?.webm ? <source src={sources.webm} type="video/webm" /> : null}
          {sources?.mp4 ? <source src={sources.mp4} type="video/mp4" /> : null}
        </video>
      ) : null}
      {controls && hasVideo ? (
        <div className="cine-controls" role="group" aria-label="Scene playback controls">
          <button
            type="button"
            onClick={togglePlayback}
            aria-label={playing ? "Pause scene" : "Play scene"}
            aria-pressed={playing}
          >
            {playing ? <Pause size={15} aria-hidden /> : <Play size={15} aria-hidden />}
          </button>
          <button
            type="button"
            onClick={replay}
            aria-label="Replay scene"
          >
            <RotateCcw size={15} aria-hidden />
          </button>
          <button
            type="button"
            onClick={toggleMute}
            aria-label={muted ? "Unmute scene" : "Mute scene"}
            aria-pressed={!muted}
          >
            {muted ? <VolumeX size={15} aria-hidden /> : <Volume2 size={15} aria-hidden />}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Fixed atmospheric layer behind authenticated screens. Never intercepts input. */
export function CinematicBackdrop({ scene, className = "" }: { scene: CinematicSceneKey; className?: string }) {
  return (
    <div className={`cine-backdrop ${className}`} aria-hidden="true">
      <CinematicScene scene={scene} decorative className="cine-backdrop__scene" />
      <div className="cine-backdrop__veil" />
    </div>
  );
}

/** Scroll reveal used by cinematic sections; inert for reduced-motion users. */
export function Reveal({
  children,
  delay = 0,
  className = "",
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      className={`cine-reveal ${className}`}
      initial={reduce ? false : { opacity: 0, y: 24 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "-48px" }}
      transition={{ duration: 0.55, delay, ease: [0.16, 1, 0.3, 1] }}
    >
      {children}
    </motion.div>
  );
}

/** Auth routes map to their own scene; everything else falls back to the floor. */
export function sceneForPath(pathname: string): CinematicSceneKey {
  const path = pathname.toLowerCase();
  if (path.includes("/crash")) return "crash";
  if (path.includes("/slot")) return "slots";
  if (path.includes("/roulette")) return "roulette";
  if (path.includes("/blackjack")) return "blackjack";
  if (path.includes("/poker")) return "poker";
  if (path.includes("/baccarat")) return "baccarat";
  if (path.includes("/wheel") || path.includes("/lucky")) return "wheel";
  if (path.includes("/vip")) return "vip";
  if (path.includes("/referral") || path.includes("/leaderboard") || path.includes("/promotion")) return "rewards";
  return "lobby";
}

export { sceneForGame };

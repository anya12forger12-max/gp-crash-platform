/**
 * NEO-2077 visual system.
 *
 * One language for every screen: quiet surfaces, generous space, real artwork,
 * and a single lit edge per section. Components here are presentation-only —
 * all data and actions remain owned by the screens that use them.
 */
import { useEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type PointerEvent, type ReactNode } from "react";
import { AlertTriangle, Inbox, LoaderCircle, Sparkles, Star } from "lucide-react";
import { useReducedMotion } from "../lib/reduced-motion.js";
import { sceneForGame } from "../lib/environment/environments.js";

export type Artwork = {
  src: string;
  small?: string;
  mobile?: string;
  alt: string;
  position?: string;
};

const art = (name: string, alt: string, position?: string): Artwork => ({
  src: `/art/${name}.webp`,
  // Scene art uses -960 variants; the five game scenes use -sm variants.
  small: `/art/${name}-${name.startsWith("art-") ? "sm" : "960"}.webp`,
  mobile: name === "hero-vegas-night" ? `/art/${name}-mobile.webp` : undefined,
  alt,
  position,
});

/** Original NEO-2077 artwork. Every scene has its own image; none are reused. */
export const ART = {
  hero: art("hero-vegas-night", "Futuristic Las Vegas skyline at night"),
  casino: art("casino-interior", "Luxury casino floor with holographic tables", "center 58%"),
  vip: art("vip-lounge", "Private VIP lounge above the neon city", "center 45%"),
  crash: art("art-crash", "A luminous craft climbing above a neon city"),
  roulette: art("art-roulette", "A glowing roulette wheel in a luxury casino"),
  blackjack: art("art-blackjack", "Blackjack cards and chips on a felt table"),
  poker: art("art-poker", "A fanned poker hand beneath violet lights"),
  slot: art("art-slot", "A futuristic slot machine with luminous reels"),
};

export function gameArt(code: string): Artwork {
  const key = code.toLowerCase().replace(/s$/, "") === "slot" ? "slot" : code.toLowerCase();
  return ART[key as keyof typeof ART] ?? ART.casino;
}

/** Responsive, lazily decoded artwork with an intrinsic box to prevent shift. */
export function ArtImage({
  artwork,
  className = "",
  eager = false,
}: {
  artwork: Artwork;
  className?: string;
  eager?: boolean;
}) {
  return (
    <picture className={`block h-full w-full ${className}`}>
      {artwork.mobile ? <source media="(max-width: 640px)" srcSet={artwork.mobile} /> : null}
      {artwork.small ? <source media="(max-width: 1100px)" srcSet={artwork.small} /> : null}
      <img
        src={artwork.src}
        alt={artwork.alt}
        loading={eager ? "eager" : "lazy"}
        decoding="async"
        className="art-img"
        style={{ objectPosition: artwork.position ?? "center" }}
      />
    </picture>
  );
}

/** Non-interactive atmospheric layer for cards, heroes and page backgrounds. */
export function SceneBackdrop({
  artwork,
  scrim = "bottom",
  opacity = 1,
}: {
  artwork: Artwork;
  scrim?: "bottom" | "left" | "strong" | "none";
  opacity?: number;
}) {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden" style={{ opacity }}>
      <ArtImage artwork={artwork} />
      {scrim !== "none" ? (
        <div className={`art-scrim ${scrim === "left" ? "art-scrim-left" : scrim === "strong" ? "art-scrim-strong" : ""}`} />
      ) : null}
      <div className="absolute inset-0 bg-[color-mix(in_srgb,var(--bg)_18%,transparent)]" />
    </div>
  );
}

/**
 * Reveal-on-enter wrapper. The same opacity/translate transition is now driven
 * by an IntersectionObserver and one CSS rule instead of shipping a motion
 * engine on every route. Reduced motion is handled in CSS and by the hook.
 */
export function Reveal({
  children,
  delay = 0,
  className = "",
  y = 14,
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
  y?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const reduce = useReducedMotion();

  useEffect(() => {
    const el = ref.current;
    if (!el || reduce || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry?.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { threshold: 0.01, rootMargin: "0px 0px -5% 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [reduce]);

  return (
    <div
      ref={ref}
      className={`reveal${visible ? " reveal-visible" : ""} ${className}`}
      style={{ "--reveal-delay": `${delay}s`, "--reveal-y": `${y}px` } as CSSProperties}
    >
      {children}
    </div>
  );
}

/** Shared page shell: consistent rhythm and entrance on every authenticated page. */
export function PageFrame({
  children,
  className = "",
  ...rest
}: HTMLAttributes<HTMLDivElement> & { children: ReactNode }) {
  return (
    <div className={`page-enter mx-auto flex w-full max-w-6xl flex-col gap-6 p-3 sm:gap-8 sm:p-5 lg:p-7 ${className}`} {...rest}>
      {children}
    </div>
  );
}

/** Page-level title block used by every full screen. */
export function PageIntro({
  eyebrow,
  title,
  description,
  actions,
  icon,
  artwork,
}: {
  eyebrow: string;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  icon?: ReactNode;
  artwork?: Artwork;
}) {
  return (
    <Reveal>
      <header className="relative overflow-hidden rounded-[var(--radius-xl)] border border-[var(--hairline)] bg-[var(--grad-surface)] p-5 shadow-md sm:p-7">
        {artwork ? <SceneBackdrop artwork={artwork} scrim="left" /> : null}
        <div className="relative flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0 max-w-2xl">
            <p className="eyebrow flex items-center gap-2">
              <span aria-hidden className="h-px w-6 bg-[var(--cyan)]" />
              {eyebrow}
            </p>
            <h1 className="display-title mt-3 text-[var(--text-3xl)] text-[var(--text)] sm:text-[var(--text-4xl)]">
              {title}
            </h1>
            {description ? (
              <p className="mt-3 max-w-xl text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)] sm:text-[var(--text-base)]">
                {description}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {icon ? (
              <span aria-hidden className="grid h-12 w-12 place-items-center rounded-2xl border border-[var(--hairline)] bg-[var(--glass)] text-[var(--cyan)] shadow-sm">
                {icon}
              </span>
            ) : null}
            {actions}
          </div>
        </div>
      </header>
    </Reveal>
  );
}

/** Section heading with a deliberate eybrow line and an optional action. */
export function SectionHeading({
  eyebrow,
  title,
  action,
  className = "",
}: {
  eyebrow?: string;
  title: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`mb-4 flex flex-wrap items-end justify-between gap-3 ${className}`}>
      <div className="min-w-0">
        {eyebrow ? <p className="eyebrow mb-2">{eyebrow}</p> : null}
        <h2 className="display-title text-[var(--text-xl)] text-[var(--text)] sm:text-[var(--text-2xl)]">{title}</h2>
      </div>
      {action}
    </div>
  );
}

type Tone = "cyan" | "purple" | "pink" | "gold" | "green";
const TONE: Record<Tone, string> = {
  cyan: "text-[var(--cyan)] bg-[color-mix(in_srgb,var(--cyan)_12%,transparent)]",
  purple: "text-[var(--purple)] bg-[color-mix(in_srgb,var(--purple)_12%,transparent)]",
  pink: "text-[var(--pink)] bg-[color-mix(in_srgb,var(--pink)_12%,transparent)]",
  gold: "text-[var(--gold)] bg-[color-mix(in_srgb,var(--gold)_14%,transparent)]",
  green: "text-[var(--success)] bg-[color-mix(in_srgb,var(--success)_12%,transparent)]",
};

/** Consistently styled surface. Use instead of ad-hoc card styling. */
export function Surface({
  children,
  className = "",
  interactive = false,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { children: ReactNode; interactive?: boolean }) {
  return (
    <div
      className={`surface-card ${interactive ? "hover-lift" : ""} ${className}`}
      {...rest}
    >
      {children}
    </div>
  );
}

export function StatTile({
  label,
  value,
  hint,
  icon,
  tone = "cyan",
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  tone?: Tone;
}) {
  return (
    <Surface className="p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <p className="text-[var(--text-xs)] font-semibold uppercase tracking-[0.14em] text-[var(--text-muted)]">{label}</p>
        {icon ? (
          <span aria-hidden className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${TONE[tone]}`}>
            {icon}
          </span>
        ) : null}
      </div>
      <div className="mt-3 font-display text-[var(--text-2xl)] font-bold leading-none text-[var(--text)] tabular-nums">
        {value}
      </div>
      {hint ? <p className="mt-2 text-[var(--text-xs)] text-[var(--text-muted)]">{hint}</p> : null}
    </Surface>
  );
}

/** A quiet, reusable list row for settings, profile and transaction details. */
export function DetailRow({
  label,
  value,
  icon,
}: {
  label: ReactNode;
  value: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="flex min-h-[52px] items-center gap-3 border-b border-[var(--hairline)] py-2.5 last:border-b-0">
      {icon ? <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[var(--surface-2)] text-[var(--text-muted)]">{icon}</span> : null}
      <span className="min-w-0 flex-1 truncate text-[var(--text-sm)] text-[var(--text-muted)]">{label}</span>
      <span className="max-w-[55%] truncate text-right text-[var(--text-sm)] font-semibold text-[var(--text)]">{value}</span>
    </div>
  );
}

/** Honest loading / empty / error panels — never fill gaps with invented data. */
export function StatePanel({
  kind,
  title,
  message,
  onRetry,
}: {
  kind: "loading" | "empty" | "error";
  title: string;
  message?: string;
  onRetry?: () => void;
}) {
  const Icon = kind === "loading" ? LoaderCircle : kind === "error" ? AlertTriangle : Inbox;
  return (
    <Surface className="flex min-h-44 flex-col items-center justify-center gap-3 p-6 text-center">
      <span
        aria-hidden
        className={`grid h-12 w-12 place-items-center rounded-2xl ${kind === "error" ? "bg-[color-mix(in_srgb,var(--danger)_14%,transparent)] text-[var(--danger)]" : "bg-[color-mix(in_srgb,var(--cyan)_12%,transparent)] text-[var(--cyan)]"}`}
      >
        <Icon size={22} className={kind === "loading" ? "animate-spin" : ""} />
      </span>
      <p className="font-display text-[var(--text-base)] font-bold">{title}</p>
      {message ? <p className="max-w-sm text-[var(--text-sm)] text-[var(--text-muted)]">{message}</p> : null}
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="min-h-11 rounded-[var(--radius-input)] border border-[var(--hairline)] bg-[var(--surface-2)] px-4 text-[var(--text-sm)] font-bold transition-colors hover:border-[var(--cyan)]"
        >
          Retry
        </button>
      ) : null}
    </Surface>
  );
}

/** Explicit demo-credit labelling, required on every balance surface. */
export function DemoCreditNote({ className = "" }: { className?: string }) {
  return (
    <p className={`inline-flex items-center gap-1.5 text-[var(--text-xs)] text-[var(--text-muted)] ${className}`}>
      <Sparkles size={12} aria-hidden /> Demo credits only · simulated activity, not real money
    </p>
  );
}

/**
 * Art-forward game card. Artwork is unique per game, input is never a URL, and
 * the room accent comes from the same environment map as the room backdrop.
 * Favorites are the player's persisted Redux choice — never inferred.
 */
export function GameTile({
  code,
  name,
  enabled,
  onClick,
  featured = false,
  favorite = false,
  onFavoriteToggle,
  busy = false,
}: {
  code: string;
  name: string;
  enabled: boolean;
  onClick: () => void;
  featured?: boolean;
  favorite?: boolean;
  onFavoriteToggle?: () => void;
  busy?: boolean;
}) {
  const artwork = gameArt(code);
  const scene = sceneForGame(code);
  const reduce = useReducedMotion();
  const tileRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
  }, []);

  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    if (reduce || busy || event.pointerType === "touch") return;
    const { clientX, clientY } = event;
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      const el = tileRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const px = (clientX - rect.left) / rect.width;
      const py = (clientY - rect.top) / rect.height;
      el.style.setProperty("--spot-x", `${(px * 100).toFixed(1)}%`);
      el.style.setProperty("--spot-y", `${(py * 100).toFixed(1)}%`);
      el.style.setProperty("--tilt-y", `${((px - 0.5) * 5).toFixed(2)}deg`);
      el.style.setProperty("--tilt-x", `${((0.5 - py) * 4).toFixed(2)}deg`);
    });
  };

  const clearMotion = () => {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    const el = tileRef.current;
    if (!el) return;
    el.style.setProperty("--tilt-x", "0deg");
    el.style.setProperty("--tilt-y", "0deg");
    el.removeAttribute("data-pressed");
  };

  const onDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") tileRef.current?.setAttribute("data-touch", "true");
    tileRef.current?.setAttribute("data-pressed", "true");
  };

  return (
    <div
      ref={tileRef}
      className={`game-tile ${featured ? "min-h-[260px]" : "min-h-[196px]"}`}
      style={{ "--card-accent": `var(${scene.accent})` } as CSSProperties}
      aria-busy={busy || undefined}
      data-scene={scene.id}
      onPointerMove={onMove}
      onPointerDown={onDown}
      onPointerUp={clearMotion}
      onPointerCancel={clearMotion}
      onPointerLeave={clearMotion}
    >
      <button
        type="button"
        className="game-tile__play"
        onClick={onClick}
        disabled={!enabled || busy}
        aria-label={`Play ${name}`}
      >
        <div aria-hidden className="absolute inset-0">
          <ArtImage artwork={artwork} />
          <div className="absolute inset-0 bg-gradient-to-t from-[var(--bg)] via-[color-mix(in_srgb,var(--bg)_48%,transparent)] to-transparent" />
        </div>
        <div className="relative flex h-full flex-col justify-end p-4">
          <span className="game-tile__meta mb-2 w-fit rounded-full border border-[color-mix(in_srgb,var(--text)_24%,transparent)] bg-[color-mix(in_srgb,var(--bg)_64%,transparent)] px-2.5 py-1 backdrop-blur-sm">
            <span aria-hidden className="game-tile__meta-dot" />
            {busy ? "Opening" : enabled ? "Available" : "Coming soon"}
          </span>
          <div className="flex items-end justify-between gap-2">
            <span className={`font-display font-bold text-[var(--text)] ${featured ? "text-[var(--text-2xl)]" : "text-[var(--text-lg)]"}`}>
              {name}
            </span>
            {enabled ? (
              <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[color-mix(in_srgb,var(--card-accent)_90%,transparent)] text-[var(--bg)] shadow-[0_0_20px_color-mix(in_srgb,var(--card-accent)_45%,transparent)]">
                {busy ? <LoaderCircle size={17} className="animate-spin" /> : "→"}
              </span>
            ) : null}
          </div>
          <span className="game-tile__cta mt-2" aria-hidden>
            {scene.label} <span>↗</span>
          </span>
        </div>
      </button>
      {onFavoriteToggle ? (
        <button
          type="button"
          className="game-tile__fav"
          onClick={onFavoriteToggle}
          aria-pressed={favorite}
          aria-label={`${favorite ? "Remove" : "Add"} ${name} ${favorite ? "from" : "to"} favorites`}
          disabled={busy}
        >
          <Star size={17} fill={favorite ? "currentColor" : "none"} aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

/** Thin luminous divider used between major sections. */
export function LightDivider() {
  return <div aria-hidden className="h-px w-full bg-gradient-to-r from-transparent via-[var(--hairline)] to-transparent" />;
}

import { forwardRef } from "react";
import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { useTilt } from "./interactions.js";
import { Icon, type IconName } from "./icons.js";
import { Button } from "./button.js";

/* ---------- surfaces ---------- */

export type CardVariant =
  | "standard"
  | "glass"
  | "holographic"
  | "elevated"
  | "cinematic"
  | "game"
  | "vip"
  | "tournament"
  | "stats"
  | "notification"
  | "profile"
  | "promotional"
  | "widget";

export type CardAccent = "cyan" | "blue" | "purple" | "pink" | "gold";

const CARD_VARIANTS: Record<CardVariant, string> = {
  standard: "",
  glass: "",
  holographic: "ds-card--holographic",
  elevated: "ds-card--elevated",
  cinematic: "ds-card--cinematic",
  game: "ds-card--game",
  vip: "ds-card--vip",
  tournament: "ds-card--tournament",
  stats: "ds-card--stats",
  notification: "ds-card--notification",
  profile: "ds-card--profile",
  promotional: "ds-card--promotional",
  widget: "ds-card--widget",
};

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  variant?: CardVariant;
  accent?: CardAccent;
  interactive?: boolean;
  children?: ReactNode;
}

export const Card = forwardRef<HTMLDivElement, CardProps>(function Card(
  { className = "", variant = "standard", accent, interactive = false, children, style, role, tabIndex, onKeyDown, ...rest },
  forwardedRef,
) {
  const tiltRef = useTilt(7, interactive);
  const ref = (node: HTMLDivElement | null) => {
    tiltRef.current = node;
    if (typeof forwardedRef === "function") forwardedRef(node);
    else if (forwardedRef) forwardedRef.current = node;
  };
  const accentStyle = accent
    ? ({ "--ds-card-accent": `var(--brand-${accent})`, ...style } as CSSProperties)
    : style;
  return (
    <div
      ref={ref}
      data-interactive={interactive ? "card" : undefined}
      className={[
        "panel ds-card ds-focusable",
        CARD_VARIANTS[variant],
        variant === "glass" ? "glass" : "",
        interactive ? "ds-card--interactive ds-sweep" : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      style={accentStyle}
      {...rest}
      role={interactive ? role ?? "button" : role}
      tabIndex={interactive ? tabIndex ?? 0 : tabIndex}
      onKeyDown={
        interactive
          ? (event) => {
              onKeyDown?.(event);
              if (!event.defaultPrevented && (event.key === "Enter" || event.key === " ")) {
                event.preventDefault();
                event.currentTarget.click();
              }
            }
          : onKeyDown
      }
    >
      {interactive ? <span aria-hidden className="ds-sweep" /> : null}
      {children}
    </div>
  );
});

export function CardHeader({ className = "", children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={`ds-card__header ${className}`.trim()} {...rest}>{children}</div>;
}
export function CardBody({ className = "", children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={`ds-card__body ${className}`.trim()} {...rest}>{children}</div>;
}
export function CardFooter({ className = "", children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={`ds-card__footer ${className}`.trim()} {...rest}>{children}</div>;
}
export function CardMedia({ className = "", children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={`ds-card__media ${className}`.trim()} {...rest}>{children}</div>;
}

export function SectionTitle({
  children,
  action,
  eyebrow,
}: {
  children: ReactNode;
  action?: ReactNode;
  eyebrow?: string;
}) {
  return (
    <div className="mb-3 flex items-end justify-between gap-3">
      <div className="min-w-0">
        {eyebrow ? <p className="ds-meta mb-1" style={{ color: "var(--accent)" }}>{eyebrow}</p> : null}
        <h2 className="ds-heading flex items-center gap-2 text-[var(--text-strong)]">
          <span aria-hidden className="h-4 w-1 rounded-full bg-brand" />
          {children}
        </h2>
      </div>
      {action}
    </div>
  );
}

/* ---------- badges & chips ---------- */

export type BadgeTone = "neutral" | "success" | "warning" | "danger" | "info" | "live";

const BADGE_TONES: Record<BadgeTone, string> = {
  neutral: "bg-[color-mix(in_srgb,var(--text)_8%,transparent)] text-[var(--text-muted)] border-[var(--hairline)]",
  success:
    "bg-[color-mix(in_srgb,var(--success)_16%,transparent)] text-[var(--success)] border-[color-mix(in_srgb,var(--success)_28%,transparent)]",
  warning:
    "bg-[color-mix(in_srgb,var(--warning)_16%,transparent)] text-[var(--warning)] border-[color-mix(in_srgb,var(--warning)_28%,transparent)]",
  danger:
    "bg-[color-mix(in_srgb,var(--danger)_16%,transparent)] text-[var(--danger)] border-[color-mix(in_srgb,var(--danger)_28%,transparent)]",
  info: "bg-[color-mix(in_srgb,var(--info)_16%,transparent)] text-[var(--info)] border-[color-mix(in_srgb,var(--info)_28%,transparent)]",
  live: "bg-[color-mix(in_srgb,var(--danger)_18%,transparent)] text-[var(--danger)] border-[color-mix(in_srgb,var(--danger)_32%,transparent)]",
};

export function Badge({
  tone = "neutral",
  pulse = false,
  className = "",
  children,
}: {
  tone?: BadgeTone;
  pulse?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-[var(--radius-chip)] border px-2.5 py-1 text-[var(--text-xs)] font-bold backdrop-blur-sm ${BADGE_TONES[tone]} ${className}`}
    >
      {tone === "live" ? (
        <span className="relative flex h-2 w-2">
          <span
            className={`absolute inline-flex h-full w-full rounded-full bg-[var(--danger)] ${
              pulse && !prefersReducedMotionSync() ? "animate-ping" : ""
            }`}
          />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-[var(--danger)]" />
        </span>
      ) : null}
      {children}
    </span>
  );
}

function prefersReducedMotionSync(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

export function Chip({
  active = false,
  className = "",
  children,
  ...rest
}: HTMLAttributes<HTMLButtonElement> & { active?: boolean; children?: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      data-interactive="chip"
      className={[
        "ds-button ds-button--sm ds-focusable min-h-11 shrink-0 rounded-[var(--radius-chip)]",
        active
          ? "ds-button--primary"
          : "ds-button--secondary text-[var(--text-muted)]",
        className,
      ].join(" ")}
      {...rest}
    >
      {children}
    </button>
  );
}

/* ---------- states ---------- */

export function Skeleton({
  className = "",
  width,
  height,
  circle = false,
}: {
  className?: string;
  width?: number | string;
  height?: number | string;
  circle?: boolean;
}) {
  return (
    <div
      aria-hidden
      className={`ds-skeleton ${circle ? "rounded-full" : ""} ${className}`.trim()}
      style={{ width, height }}
    />
  );
}

export function SkeletonText({ lines = 3, className = "" }: { lines?: number; className?: string }) {
  return (
    <div className={`flex flex-col gap-2 ${className}`.trim()} aria-hidden>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} height={12} width={i === lines - 1 ? "62%" : "100%"} />
      ))}
    </div>
  );
}

export function DashboardSkeleton({ cards = 3 }: { cards?: number }) {
  return (
    <div className="flex flex-col gap-[var(--space-4)]" role="status" aria-label="Loading dashboard">
      <div className="grid gap-[var(--space-3)] sm:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: cards }, (_, i) => (
          <Card key={i} variant="widget"><Skeleton height={18} width="60%" /><SkeletonText lines={2} /></Card>
        ))}
      </div>
      <Card variant="stats"><Skeleton height={140} /></Card>
    </div>
  );
}

export function ImagePlaceholder({ label = "Loading image", className = "" }: { label?: string; className?: string }) {
  return (
    <div role="status" aria-label={label} className={`ds-skeleton grid place-items-center ${className}`.trim()}>
      <Icon name="spark" size={24} />
    </div>
  );
}

export function StateArt({ name = "spark", tone = "default" }: { name?: IconName; tone?: "default" | "error" }) {
  return (
    <div className={`ds-state__art ${tone === "error" ? "text-[var(--danger)]" : ""}`.trim()}>
      <Icon name={name} size={28} />
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  message,
  action,
}: {
  icon?: ReactNode;
  title: string;
  message?: string;
  action?: ReactNode;
}) {
  return (
    <div className="ds-state animate-fade-up">
      {icon === undefined ? <StateArt name="spark" /> : typeof icon === "string" ? <span aria-hidden className="text-3xl">{icon}</span> : icon}
      <p className="ds-state__title">{title}</p>
      {message ? <p className="ds-state__body">{message}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="ds-state ds-state--error animate-fade-up">
      <StateArt name="alert" tone="error" />
      <p className="ds-state__body">{message}</p>
      {onRetry ? (
        <Button variant="secondary" size="sm" onClick={onRetry} leftIcon="refresh">Retry</Button>
      ) : null}
    </div>
  );
}

export function LoadingState({ label = "Loading", detail }: { label?: string; detail?: string }) {
  return (
    <div role="status" aria-live="polite" className="ds-state">
      <StateArt name="bolt" />
      <p className="ds-state__title">{label}</p>
      {detail ? <p className="ds-state__body">{detail}</p> : null}
    </div>
  );
}

export function ConnectionState({
  online,
  reconnecting = false,
  onRetry,
}: {
  online: boolean;
  reconnecting?: boolean;
  onRetry?: () => void;
}) {
  if (online) return null;
  return (
    <div role="status" className="flex flex-col items-center gap-2 px-4 py-3 text-center">
      <div className="flex items-center gap-2 text-[var(--text-sm)] font-bold text-[var(--warning)]">
        <Icon name="offline" size={18} />
        {reconnecting ? "Reconnecting…" : "You are offline"}
      </div>
      <p className="ds-state__body">Actions are paused until the connection is restored.</p>
      {onRetry ? <Button variant="secondary" size="sm" onClick={onRetry} leftIcon="refresh">Try again</Button> : null}
    </div>
  );
}

export function OfflineBanner({ online }: { online: boolean }) {
  if (online) return null;
  return (
    <div
      role="status"
      className="flex items-center justify-center gap-2 bg-warning px-3 py-1.5 text-[var(--text-xs)] font-bold text-[var(--on-warning)]"
    >
      <Icon name="offline" size={14} /> You&apos;re offline — actions are paused until you reconnect
    </div>
  );
}

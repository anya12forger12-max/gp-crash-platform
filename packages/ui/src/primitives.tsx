import { forwardRef } from "react";
import type { HTMLAttributes, ReactNode } from "react";
import { useTilt } from "./interactions.js";

/* ---------- surfaces ---------- */

export function Card({
  className = "",
  interactive = false,
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { interactive?: boolean; children?: ReactNode }) {
  const tiltRef = useTilt(7, interactive);
  const ref = (node: HTMLDivElement | null) => {
    tiltRef.current = node;
  };
  return (
    <div
      ref={ref}
      data-interactive={interactive ? "card" : undefined}
      className={`panel relative overflow-hidden rounded-[var(--radius-card)] transition-[transform,box-shadow,border-color] duration-press ease-out ${interactive ? "neo-interactive-card cursor-pointer hover:shadow-md" : ""} ${className}`}
      {...rest}
    >
      {interactive ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-press neo-card-glare"
          style={{
            background:
              "radial-gradient(circle at var(--glare-x, 50%) var(--glare-y, 50%), color-mix(in srgb, white 18%, transparent), transparent 42%)",
          }}
        />
      ) : null}
      {children}
    </div>
  );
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
        {eyebrow ? (
          <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--accent)]">{eyebrow}</p>
        ) : null}
        <h2 className="flex items-center gap-2 font-display text-[var(--text-lg)] font-bold tracking-tight text-[var(--text)]">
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
              pulse ? "animate-ping" : ""
            }`}
          />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-[var(--danger)]" />
        </span>
      ) : null}
      {children}
    </span>
  );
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
        "min-h-11 shrink-0 rounded-[var(--radius-chip)] border px-3 text-[var(--text-sm)] font-semibold",
        "transition-all duration-press ease-out active:scale-[0.97]",
        active
          ? "border-transparent bg-brand text-white shadow-glow"
          : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:border-[color-mix(in_srgb,var(--primary)_45%,transparent)] hover:text-[var(--text)]",
        className,
      ].join(" ")}
      {...rest}
    >
      {children}
    </button>
  );
}

/* ---------- states ---------- */

export function Skeleton({ className = "" }: { className?: string }) {
  return <div aria-hidden className={`skeleton-shimmer rounded-[var(--radius-input)] ${className}`} />;
}

export function EmptyState({
  icon = "🎲",
  title,
  message,
  action,
}: {
  icon?: string;
  title: string;
  message?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center animate-fade-up">
      <div aria-hidden className="grid h-16 w-16 place-items-center rounded-2xl bg-[var(--grad-glass)] text-3xl shadow-md ring-1 ring-[var(--hairline)]">
        {icon}
      </div>
      <p className="mt-1 font-display text-[var(--text-base)] font-bold text-[var(--text)]">{title}</p>
      {message ? <p className="max-w-xs text-[var(--text-sm)] text-[var(--text-muted)]">{message}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-3 px-6 py-10 text-center animate-fade-up">
      <div aria-hidden className="grid h-16 w-16 place-items-center rounded-2xl bg-[color-mix(in_srgb,var(--danger)_14%,transparent)] text-3xl ring-1 ring-[color-mix(in_srgb,var(--danger)_30%,transparent)]">
        ⚠️
      </div>
      <p className="max-w-sm text-[var(--text-sm)] text-[var(--text-muted)]">{message}</p>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="min-h-11 rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-4 text-[var(--text-sm)] font-bold text-[var(--text)] transition-colors hover:border-[var(--primary)]"
        >
          Retry
        </button>
      ) : null}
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
      <span aria-hidden>📡</span> You&apos;re offline — actions are paused until you reconnect
    </div>
  );
}

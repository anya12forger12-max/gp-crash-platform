import type { HTMLAttributes, ReactNode } from "react";

/* ---------- surfaces ---------- */

export function Card({
  className = "",
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { children?: ReactNode }) {
  return (
    <div
      className={`panel relative overflow-hidden rounded-[var(--radius-card)] ${className}`}
      {...rest}
    >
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
  icon = (
    <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-7 w-7">
      <rect x="3" y="3" width="18" height="18" rx="4" />
      <circle cx="8.5" cy="8.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="15.5" cy="15.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="15.5" cy="8.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="8.5" cy="15.5" r="1" fill="currentColor" stroke="none" />
    </svg>
  ),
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
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center animate-fade-up">
      <div aria-hidden className="grid h-16 w-16 place-items-center rounded-2xl bg-[var(--grad-glass)] text-[var(--cyan)] shadow-md ring-1 ring-[var(--hairline)]">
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
      <div aria-hidden className="grid h-16 w-16 place-items-center rounded-2xl bg-[color-mix(in_srgb,var(--danger)_14%,transparent)] text-[var(--danger)] ring-1 ring-[color-mix(in_srgb,var(--danger)_30%,transparent)]">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-8 w-8">
          <path d="M12 3 2.8 19.5h18.4L12 3Z" strokeLinejoin="round" />
          <path d="M12 9v5" strokeLinecap="round" />
          <circle cx="12" cy="17" r="1" fill="currentColor" stroke="none" />
        </svg>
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
      <svg
        aria-hidden
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-4 w-4"
      >
        <path d="M2 8.8a16 16 0 0 1 20 0" />
        <path d="M5 12.3a11 11 0 0 1 14 0" />
        <path d="M8.5 15.8a6 6 0 0 1 7 0" />
        <path d="m2 2 20 20" />
        <path d="M12 19h.01" />
      </svg>
      You&apos;re offline — actions are paused until you reconnect
    </div>
  );
}

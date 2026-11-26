import { forwardRef, type HTMLAttributes, type ReactNode } from "react";

/* ---------- surfaces ---------- */

/** Ref-forwarding so pointer-enhancement hooks can attach to a shared surface. */
export const Card = forwardRef<
  HTMLDivElement,
  HTMLAttributes<HTMLDivElement> & { children?: ReactNode }
>(function Card({ className = "", children, ...rest }, ref) {
  return (
    <div
      ref={ref}
      className={[
        "rounded-[var(--radius-card)] border bg-[var(--surface)]",
        className,
      ].join(" ")}
      style={{
        // --cp-cyan only exists in the cyberpunk theme; using it here made the
        // border invalid and the shadow disappear in dark/light/aviator.
        borderColor: "var(--border)",
        boxShadow: "var(--shadow-panel)",
      }}
      {...rest}
    >
      {children}
    </div>
  );
});

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-3 flex items-center justify-between">
      <h2 className="text-[var(--text-lg)] font-bold text-[var(--text)]">{children}</h2>
      {action}
    </div>
  );
}

/* ---------- badges & chips ---------- */

export type BadgeTone = "neutral" | "success" | "warning" | "danger" | "info" | "live";

const BADGE_TONES: Record<BadgeTone, string> = {
  neutral: "bg-[var(--surface-2)] text-[var(--text-muted)]",
  success: "bg-[color-mix(in_srgb,var(--success)_18%,transparent)] text-[var(--success)]",
  warning: "bg-[color-mix(in_srgb,var(--warning)_18%,transparent)] text-[var(--warning)]",
  danger: "bg-[color-mix(in_srgb,var(--danger)_18%,transparent)] text-[var(--danger)]",
  info: "bg-[color-mix(in_srgb,var(--info)_18%,transparent)] text-[var(--info)]",
  live: "bg-[color-mix(in_srgb,var(--danger)_18%,transparent)] text-[var(--danger)]",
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
      className={`inline-flex items-center gap-1.5 rounded-[var(--radius-chip)] px-2.5 py-1 text-[var(--text-xs)] font-semibold ${BADGE_TONES[tone]} ${className}`}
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
        "gp-pressable gp-focus-ring gp-selectable",
        "min-h-11 shrink-0 rounded-[var(--radius-chip)] border px-3 text-[var(--text-sm)] font-semibold",
        active
          ? "border-transparent bg-[var(--primary)] text-white"
          : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)]",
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
  return <div aria-hidden className={`animate-pulse rounded-[var(--radius-input)] bg-[var(--surface-2)] ${className}`} />;
}

/** Layout-matched skeleton rows for lists and detail panels. */
export function SkeletonRows({
  count = 3,
  rowClassName = "h-12 w-full",
  className = "",
}: {
  count?: number;
  rowClassName?: string;
  className?: string;
}) {
  return (
    <div aria-hidden className={`flex flex-col gap-2 ${className}`}>
      {Array.from({ length: count }, (_, i) => (
        <Skeleton key={i} className={rowClassName} />
      ))}
    </div>
  );
}

/** Theme-aware inline feedback, replacing hard-coded hex alerts in screens. */
export function InlineMessage({
  tone = "info",
  className = "",
  role,
  children,
  ...rest
}: HTMLAttributes<HTMLParagraphElement> & {
  tone?: "error" | "success" | "warning" | "info";
}) {
  const tones = {
    error: "text-[var(--danger)]",
    success: "text-[var(--success)]",
    warning: "text-[var(--warning)]",
    info: "text-[var(--info)]",
  } as const;
  return (
    <p
      role={role ?? (tone === "error" ? "alert" : "status")}
      className={`gp-notice text-[var(--text-sm)] font-semibold ${tones[tone]} ${className}`}
      {...rest}
    >
      {children}
    </p>
  );
}

/** One label/value line used by history, payments and profile details. */
export function DetailRow({
  label,
  value,
  className = "",
}: {
  label: ReactNode;
  value: ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex items-center justify-between gap-3 ${className}`}>
      <span className="text-[var(--text-sm)] text-[var(--text-muted)]">{label}</span>
      <span className="text-right text-[var(--text-sm)] font-semibold text-[var(--text)]">{value}</span>
    </div>
  );
}

/** Layout-shaped loading state; never a full-page spinner. */
export function LoadingState({ label = "Loading…", rows = 3 }: { label?: string; rows?: number }) {
  return (
    <div role="status" aria-label={label} className="gp-enter flex flex-col gap-2 p-3">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className={i === 0 ? "h-8 w-2/3" : "h-12 w-full"} />
      ))}
    </div>
  );
}

/**
 * One gate for the loading / error / empty states every data view needs.
 * Content renders only when none of those states applies, so screens cannot
 * accidentally show a stale list behind an error.
 */
export function AsyncState({
  loading = false,
  error = null,
  empty = false,
  onRetry,
  label,
  emptyTitle = "Nothing here yet",
  emptyMessage,
  emptyIcon,
  emptyAction,
  rows,
  children,
}: {
  loading?: boolean;
  error?: string | null;
  empty?: boolean;
  onRetry?: () => void;
  label?: string;
  emptyTitle?: string;
  emptyMessage?: string;
  emptyIcon?: string;
  emptyAction?: ReactNode;
  rows?: number;
  children: ReactNode;
}) {
  if (loading) return <LoadingState label={label} rows={rows} />;
  if (error) return <ErrorState message={error} onRetry={onRetry} />;
  if (empty) {
    return <EmptyState icon={emptyIcon} title={emptyTitle} message={emptyMessage} action={emptyAction} />;
  }
  return <>{children}</>;
}

/** Positive feedback uses the same entrance and aria-live channel as toasts. */
export function SuccessState({
  title,
  message,
  action,
  icon = "✓",
}: {
  title: string;
  message?: string;
  action?: ReactNode;
  icon?: string;
}) {
  return (
    <div role="status" className="gp-enter flex flex-col items-center gap-2 px-6 py-10 text-center">
      <div aria-hidden className="text-4xl text-[var(--success)]">{icon}</div>
      <p className="text-[var(--text-base)] font-semibold text-[var(--text)]">{title}</p>
      {message ? <p className="max-w-xs text-[var(--text-sm)] text-[var(--text-muted)]">{message}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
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
    <div role="status" className="gp-enter flex flex-col items-center gap-2 px-6 py-10 text-center">
      <div aria-hidden className="text-4xl">
        {icon}
      </div>
      <p className="text-[var(--text-base)] font-semibold text-[var(--text)]">{title}</p>
      {message ? <p className="max-w-xs text-[var(--text-sm)] text-[var(--text-muted)]">{message}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="gp-enter flex flex-col items-center gap-3 px-6 py-10 text-center">
      <div aria-hidden className="text-4xl">
        ⚠️
      </div>
      <p className="text-[var(--text-sm)] text-[var(--text)]">{message}</p>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="gp-pressable gp-focus-ring min-h-11 rounded-[var(--radius-input)] border border-[var(--border)] px-4 text-[var(--text-sm)] font-semibold text-[var(--text)]"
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
      className="flex items-center justify-center gap-2 bg-[var(--warning)] px-3 py-1.5 text-[var(--text-xs)] font-bold text-[#2a1a00]"
    >
      <span aria-hidden>📡</span> You&apos;re offline — actions are paused until you reconnect
    </div>
  );
}

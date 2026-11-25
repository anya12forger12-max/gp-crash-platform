import type { HTMLAttributes, ReactNode } from "react";

/* ---------- surfaces ---------- */

export function Card({
  className = "",
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { children?: ReactNode }) {
  return (
    <div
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
}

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
        "min-h-11 shrink-0 rounded-[var(--radius-chip)] border px-3 text-[var(--text-sm)] font-semibold",
        "transition-[color,background-color,border-color,transform,filter] duration-[var(--dur-press)] ease-[var(--ease)]",
        "hover:brightness-110 active:scale-[0.97]",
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
  return <div className={`animate-pulse rounded-[var(--radius-input)] bg-[var(--surface-2)] ${className}`} />;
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
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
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
    <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
      <div aria-hidden className="text-4xl">
        ⚠️
      </div>
      <p className="text-[var(--text-sm)] text-[var(--text-muted)]">{message}</p>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="min-h-11 rounded-[var(--radius-input)] border border-[var(--border)] px-4 text-[var(--text-sm)] font-semibold text-[var(--text)]"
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

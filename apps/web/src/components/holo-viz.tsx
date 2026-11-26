import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useReducedMotion } from "../lib/reduced-motion.js";

/**
 * Holographic presentation primitives for the command center.
 *
 * All values passed to these components come from the server or from the
 * player's own recorded activity. Nothing here fabricates a series, a balance
 * or a win -- an empty array renders an honest empty state.
 */

export function HoloPanel({
  children,
  className = "",
  accent = "var(--primary)",
  scan = false,
}: {
  children: ReactNode;
  className?: string;
  accent?: string;
  scan?: boolean;
}) {
  return (
    <section
      className={`holo-panel relative overflow-hidden rounded-[var(--radius-card)] border border-[var(--hairline)] bg-[var(--glass)] p-4 shadow-md ${className}`}
      style={{ "--holo-accent": accent } as CSSProperties}
    >
      {scan ? <span className="holo-scan" aria-hidden /> : null}
      {children}
    </section>
  );
}

export function HoloHeading({
  eyebrow,
  title,
  action,
}: {
  eyebrow: string;
  title: string;
  action?: ReactNode;
}) {
  return (
    <div className="mb-3 flex items-start justify-between gap-2">
      <div>
        <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-[var(--holo-accent,var(--primary))]">{eyebrow}</p>
        <h2 className="font-display text-[var(--text-base)] font-bold text-[var(--text)]">{title}</h2>
      </div>
      {action}
    </div>
  );
}

/** Animated, accessible counter. The final value is always the exact input. */
export function AnimatedNumber({
  value,
  suffix,
  className = "",
  label,
}: {
  value: string | number;
  suffix?: string;
  className?: string;
  label?: string;
}) {
  const reduced = useReducedMotion();
  const target = Number(value);
  const valid = Number.isFinite(target);
  const [shown, setShown] = useState(reduced || !valid ? target : 0);
  const frame = useRef<number | null>(null);

  useEffect(() => {
    if (reduced || !valid) {
      setShown(target);
      return;
    }
    const start = performance.now();
    const from = 0;
    const duration = 700;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setShown(from + (target - from) * eased);
      if (t < 1) frame.current = requestAnimationFrame(tick);
      else setShown(target);
    };
    frame.current = requestAnimationFrame(tick);
    return () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    };
  }, [target, reduced, valid]);

  const text = valid
    ? new Intl.NumberFormat(undefined, { maximumFractionDigits: 8 }).format(shown)
    : "—";

  return (
    <span className={`tabular-nums ${className}`} aria-label={label}>
      {text}
      {suffix ? <span className="ml-1 text-[0.6em] opacity-70">{suffix}</span> : null}
    </span>
  );
}

/** Thin neon progress bar used for VIP and reward progress. */
export function HoloProgress({
  percent,
  label,
  note,
}: {
  percent: number;
  label: string;
  note?: string;
}) {
  const clamped = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2 text-[var(--text-xs)]">
        <span className="text-[var(--text-muted)]">{label}</span>
        <span className="font-bold tabular-nums text-[var(--holo-accent,var(--primary))]">{clamped.toFixed(0)}%</span>
      </div>
      <div
        className="h-2 overflow-hidden rounded-full bg-[var(--surface-2)]"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(clamped)}
      >
        <div
          className="h-full rounded-full bg-brand shadow-glow transition-[width] duration-500"
          style={{ width: `${clamped}%` }}
        />
      </div>
      {note ? <p className="mt-1.5 text-[var(--text-xs)] text-[var(--text-muted)]">{note}</p> : null}
    </div>
  );
}

export interface HoloBarDatum {
  label: string;
  value: number;
}

/** Minimal bar chart built from values the caller already has. */
export function HoloBars({
  data,
  label,
  emptyMessage = "No recorded activity yet.",
}: {
  data: HoloBarDatum[];
  label: string;
  emptyMessage?: string;
}) {
  const max = Math.max(0, ...data.map((d) => d.value));
  if (data.length === 0 || max === 0) {
    return <p className="py-4 text-center text-[var(--text-sm)] text-[var(--text-muted)]">{emptyMessage}</p>;
  }
  return (
    <div className="flex h-28 items-end gap-2" role="img" aria-label={label}>
      {data.map((d) => (
        <div key={d.label} className="flex min-w-0 flex-1 flex-col items-center gap-1">
          <span className="text-[10px] font-bold tabular-nums text-[var(--text-muted)]">{d.value}</span>
          <div className="flex h-20 w-full items-end">
            <div
              className="w-full rounded-t-md bg-brand opacity-80 transition-[height] duration-500"
              style={{ height: `${Math.max(4, (d.value / max) * 100)}%` }}
            />
          </div>
          <span className="w-full truncate text-center text-[10px] text-[var(--text-muted)]">{d.label}</span>
        </div>
      ))}
    </div>
  );
}

export interface HoloEvent {
  id: string;
  time: number | string;
  title: string;
  detail: string;
  tone?: "neutral" | "success" | "warning";
}

/** Activity timeline. Renders only the events supplied by the caller. */
export function HoloTimeline({
  events,
  emptyMessage = "No recorded activity yet.",
}: {
  events: HoloEvent[];
  emptyMessage?: string;
}) {
  if (events.length === 0) {
    return <p className="py-4 text-center text-[var(--text-sm)] text-[var(--text-muted)]">{emptyMessage}</p>;
  }
  const dot = {
    neutral: "bg-[var(--info)]",
    success: "bg-[var(--success)]",
    warning: "bg-[var(--warning)]",
  };
  return (
    <ol className="relative space-y-3 border-l border-[var(--hairline)] pl-4">
      {events.map((event) => (
        <li key={event.id} className="relative">
          <span
            aria-hidden
            className={`absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-[var(--surface)] ${dot[event.tone ?? "neutral"]}`}
          />
          <p className="text-[var(--text-sm)] font-semibold text-[var(--text)]">{event.title}</p>
          <p className="text-[var(--text-xs)] text-[var(--text-muted)]">{event.detail}</p>
          <time className="text-[10px] text-[var(--text-muted)]">
            {new Date(event.time).toLocaleString()}
          </time>
        </li>
      ))}
    </ol>
  );
}

/** Small system status chip. The caller supplies the real state. */
export function StatusChip({
  label,
  healthy,
}: {
  label: string;
  healthy: boolean;
}) {
  return (
    <span className="glass inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${healthy ? "bg-[var(--success)]" : "bg-[var(--warning)]"}`} />
      {label}
    </span>
  );
}

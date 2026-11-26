import { useEffect, useRef, type ReactNode, type RefObject } from "react";

/** Allow the overlay to be dismissed with Escape, but only while it is open. */
export function useEscape(onClose: () => void, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose, active]);
}

/** Stop the page behind a modal from scrolling while it is presented. */
export function useScrollLock(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previous; };
  }, [active]);
}

/** Move focus into an overlay, keep Tab inside it, and restore focus on close. */
export function useFocusTrap(ref: RefObject<HTMLElement>, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const container = ref.current;
    if (!container) return;
    const previous = document.activeElement as HTMLElement | null;
    const selector =
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const focusables = () => Array.from(container.querySelectorAll<HTMLElement>(selector));
    const first = focusables()[0] ?? container;
    // defer so the entrance animation does not swallow the focus
    const raf = requestAnimationFrame(() => first.focus({ preventScroll: true }));
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const items = focusables();
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const firstItem = items[0]!;
      const lastItem = items[items.length - 1]!;
      if (e.shiftKey && document.activeElement === firstItem) {
        e.preventDefault();
        lastItem.focus();
      } else if (!e.shiftKey && document.activeElement === lastItem) {
        e.preventDefault();
        firstItem.focus();
      }
    };
    container.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(raf);
      container.removeEventListener("keydown", onKey);
      previous?.focus({ preventScroll: true });
    };
  }, [ref, active]);
}

export function IconButton({
  children,
  onClick,
  label,
}: {
  children: ReactNode;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="glass flex min-h-11 min-w-11 items-center justify-center rounded-[var(--radius-input)] text-[var(--text)] transition-colors hover:border-[var(--primary)]"
    >
      {children}
    </button>
  );
}

export function Avatar({
  name,
  size = 40,
}: {
  name: string;
  size?: number;
}) {
  const initial = (name.trim()[0] ?? "?").toUpperCase();
  return (
    <div
      aria-hidden
      className="grid shrink-0 place-items-center rounded-full font-display font-bold text-white shadow-md ring-2 ring-[color-mix(in_srgb,var(--primary)_35%,transparent)]"
      style={{
        width: size,
        height: size,
        fontSize: size * 0.45,
        background: "var(--grad-brand)",
      }}
    >
      {initial}
    </div>
  );
}

export function ProgressBar({
  percent,
  label,
}: {
  percent: number;
  label?: string;
}) {
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <div
      role="progressbar"
      aria-label={label ?? "Progress"}
      aria-valuenow={Math.round(clamped)}
      aria-valuemin={0}
      aria-valuemax={100}
      className="relative h-2.5 overflow-hidden rounded-full bg-[var(--surface-2)] ring-1 ring-[var(--hairline)]"
    >
      <div
        className="relative h-full overflow-hidden rounded-full transition-[width] duration-slow ease-out"
        style={{ width: `${clamped}%`, background: "var(--grad-brand)", boxShadow: "0 0 14px color-mix(in srgb, var(--primary) 60%, transparent)" }}
      >
        <span aria-hidden className="absolute inset-0 animate-shimmer bg-[linear-gradient(100deg,transparent_30%,rgba(255,255,255,.35)_50%,transparent_70%)] bg-[length:200%_100%]" />
      </div>
    </div>
  );
}

export function Tabs({
  tabs,
  active,
  onChange,
}: {
  tabs: Array<{ id: string; label: string }>;
  active: string;
  onChange: (id: string) => void;
}) {
  return (
    <div role="tablist" className="glass flex gap-1 rounded-[var(--radius-chip)] p-1">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={active === t.id}
          onClick={() => onChange(t.id)}
          className={[
            "min-h-10 flex-1 rounded-[var(--radius-chip)] px-3 text-[var(--text-sm)] font-bold transition-all duration-press ease-out",
            active === t.id
              ? "bg-brand text-white shadow-glow"
              : "text-[var(--text-muted)] hover:text-[var(--text)]",
          ].join(" ")}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({
  value,
  onChange,
  label,
  disabled,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!value)}
      className="relative h-7 w-12 shrink-0 rounded-full border border-[var(--hairline)] transition-all duration-press disabled:cursor-not-allowed disabled:opacity-50"
      style={{
        background: value
          ? "var(--grad-success)"
          : "var(--surface-2)",
        boxShadow: value ? "var(--shadow-glow-success)" : "none",
      }}
    >
      <span
        className="absolute top-0.5 grid h-6 w-6 place-items-center rounded-full bg-white text-[9px] shadow-md transition-all duration-press ease-out"
        style={{ left: value ? 22 : 2 }}
      >
        {value ? <span aria-hidden className="text-[var(--success)]">✓</span> : null}
      </span>
    </button>
  );
}

export function Select({
  label,
  value,
  onChange,
  options,
}: {
  label?: string;
  value: string;
  onChange: (v: string) => void;
  options: Array<{ value: string; label: string }>;
}) {
  return (
    <label className="flex flex-col gap-1">
      {label ? (
        <span className="text-[var(--text-xs)] font-bold uppercase tracking-wide text-[var(--text-muted)]">
          {label}
        </span>
      ) : null}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-12 w-full rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-3 text-[var(--text-base)] text-[var(--text)] transition-shadow focus:outline-none focus:ring-2 focus:ring-[var(--info)]"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Sheet({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEscape(onClose, open);
  useScrollLock(open);
  useFocusTrap(ref, open);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[var(--z-overlay)]" role="dialog" aria-modal="true" aria-label={title ?? "Sheet"}>
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="absolute inset-0 animate-fade-in bg-black/65 backdrop-blur-sm"
      />
      <div
        ref={ref}
        className="safe-bottom glass absolute inset-x-0 bottom-0 max-h-[85vh] overflow-y-auto rounded-t-[var(--radius-xl)] border-t p-4 shadow-lg animate-sheet-in"
      >
        <div aria-hidden className="mx-auto mb-3 h-1 w-10 rounded-full bg-[color-mix(in_srgb,var(--text-muted)_40%,transparent)]" />
        {title ? (
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-display text-[var(--text-lg)] font-bold text-[var(--text)]">{title}</h2>
            <button
              type="button"
              aria-label="Close sheet"
              onClick={onClose}
              className="grid min-h-11 min-w-11 place-items-center rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)]"
            >
              ✕
            </button>
          </div>
        ) : null}
        {children}
      </div>
    </div>
  );
}

export function Dialog({
  open,
  onClose,
  title,
  children,
  actions,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEscape(onClose, open);
  useScrollLock(open);
  useFocusTrap(ref, open);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[var(--z-overlay)] grid place-items-center p-4" role="dialog" aria-modal="true" aria-label={title}>
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="absolute inset-0 animate-fade-in bg-black/65 backdrop-blur-sm"
      />
      <div
        ref={ref}
        className="glass relative w-full max-w-md rounded-[var(--radius-lg)] p-5 shadow-lg animate-sheet-in"
      >
        <h2 className="mb-2 font-display text-[var(--text-lg)] font-bold text-[var(--text)]">{title}</h2>
        {children}
        {actions ? <div className="mt-4 flex gap-2">{actions}</div> : null}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  body,
  confirmLabel = "Confirm",
  loading = false,
  error = null,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  body: string;
  confirmLabel?: string;
  loading?: boolean;
  error?: string | null;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      actions={
        <>
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="min-h-11 flex-1 rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-3 font-bold disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={loading}
            className="min-h-11 flex-1 rounded-[var(--radius-input)] bg-brand px-3 font-bold text-white shadow-glow disabled:opacity-50"
          >
            {loading ? "Working…" : confirmLabel}
          </button>
        </>
      }
    >
      <p className="text-[var(--text-sm)] text-[var(--text-muted)]">{body}</p>
      {error ? (
        <p role="alert" className="mt-3 rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] p-3 text-[var(--text-sm)] font-semibold text-[var(--danger)]">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}

export function TimeAgo({ at }: { at: string | number | Date }) {
  const ts =
    at instanceof Date
      ? at.getTime()
      : typeof at === "string"
        ? Date.parse(at)
        : typeof at === "number"
          ? at
          : Number.NaN;
  if (!Number.isFinite(ts)) return <span>—</span>;
  const diff = Date.now() - ts;
  const mins = Math.max(0, Math.floor(diff / 60000));
  const text =
    mins < 1
      ? "just now"
      : mins < 60
        ? `${mins}m ago`
        : mins < 1440
          ? `${Math.floor(mins / 60)}h ago`
          : `${Math.floor(mins / 1440)}d ago`;
  return (
    <time dateTime={new Date(ts).toISOString()} title={new Date(ts).toLocaleString()}>
      {text}
    </time>
  );
}

/** Mask a username for public lists: "alice" -> "a***e". Pure + tested. */
export function maskUsername(name: string | null | undefined): string {
  const n = (name ?? "").trim();
  if (!n) return "***";
  if (n.length === 1) return "*";
  if (n.length === 2) return `${n[0]}*`;
  return `${n[0]}${"*".repeat(Math.min(5, n.length - 2))}${n[n.length - 1]}`;
}

export function MaskedName({ name }: { name: string }) {
  return <span>{maskUsername(name)}</span>;
}

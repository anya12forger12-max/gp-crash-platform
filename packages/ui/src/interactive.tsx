import { useEffect, useRef, type ReactNode } from "react";

const FOCUSABLE = [
  'a[href]:not([tabindex="-1"])',
  'button:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
].join(",");

/**
 * Keyboard behaviour for `aria-modal` overlays: Escape closes them, Tab stays
 * inside, focus starts on the first control and returns to the opener on close.
 * The listener is installed only while open and reads the callback through a
 * ref so a parent re-render cannot steal focus mid-interaction.
 */
export function useDialogFocus<T extends HTMLElement = HTMLDivElement>(open: boolean, onClose: () => void) {
  const ref = useRef<T>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const node = ref.current;
    const previous = document.activeElement as HTMLElement | null;
    const items = () =>
      Array.from(node?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).filter(
        (el) => el.getClientRects().length > 0,
      );
    (items()[0] ?? node)?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab" || !node) return;
      const focusables = items();
      if (focusables.length === 0) {
        e.preventDefault();
        node.focus();
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (e.shiftKey && (document.activeElement === first || document.activeElement === node)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, [open]);

  return ref;
}

export function IconButton({
  children,
  onClick,
  label,
  disabled = false,
}: {
  children: ReactNode;
  onClick: () => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className="gp-pressable gp-focus-ring flex min-h-11 min-w-11 items-center justify-center rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)] hover:bg-[var(--surface)] disabled:opacity-50"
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
      className="grid shrink-0 place-items-center rounded-full font-bold text-white"
      style={{
        width: size,
        height: size,
        fontSize: size * 0.45,
        background: "linear-gradient(135deg, var(--primary), var(--mult-mid))",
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
      className="h-2 overflow-hidden rounded-full bg-[var(--surface-2)]"
    >
      <div
        className="h-full transition-[width] duration-300"
        style={{
          width: `${clamped}%`,
          background: "linear-gradient(90deg, var(--warning), var(--primary))",
        }}
      />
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
    <div role="tablist" className="flex gap-2">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={active === t.id}
          onClick={() => onChange(t.id)}
          className={[
            "gp-pressable gp-focus-ring gp-selectable",
            "min-h-11 flex-1 rounded-[var(--radius-chip)] border px-3 text-[var(--text-sm)] font-semibold",
            active === t.id
              ? "border-transparent bg-[var(--primary)] text-white"
              : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)]",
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
}: {
  value: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      aria-label={label}
      onClick={() => onChange(!value)}
      className="gp-pressable gp-focus-ring relative flex min-h-11 min-w-11 shrink-0 items-center justify-center"
    >
      <span
        className="relative h-7 w-12 rounded-full transition-[background-color,box-shadow] duration-[var(--dur-press)] ease-[var(--ease)]"
        style={{ background: value ? "var(--success)" : "var(--surface-2)", boxShadow: value ? "0 0 12px color-mix(in srgb, var(--success) 35%, transparent)" : undefined }}
      >
        <span
          className="absolute top-1 h-5 w-5 rounded-full bg-white transition-[left,transform] duration-[var(--dur-press)] ease-[var(--ease)]"
          style={{ left: value ? 24 : 4 }}
        />
      </span>
    </button>
  );
}

export function Select({
  label,
  value,
  onChange,
  options,
  disabled = false,
}: {
  label?: string;
  value: string;
  onChange: (v: string) => void;
  options: Array<{ value: string; label: string }>;
  disabled?: boolean;
}) {
  return (
    <label className="flex flex-col gap-1">
      {label ? (
        <span className="text-[var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
          {label}
        </span>
      ) : null}
      <select
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="gp-input h-12 w-full rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-3 text-[var(--text-base)] text-[var(--text)] disabled:opacity-60"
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
  const focusRef = useDialogFocus(open, onClose);
  if (!open) return null;
  return (
    <div
      ref={focusRef}
      tabIndex={-1}
      className="fixed inset-0 z-50"
      role="dialog"
      aria-modal="true"
      aria-label={title ?? "Sheet"}
    >
      <button
        type="button"
        aria-label="Close"
        tabIndex={-1}
        onClick={onClose}
        className="gp-backdrop absolute inset-0 bg-black/60"
      />
      <div
        className="gp-enter safe-bottom absolute inset-x-0 bottom-0 max-h-[85vh] overflow-y-auto rounded-t-3xl border-t border-[var(--border)] bg-[var(--surface)] p-4"
      >
        {title ? (
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-[var(--text-lg)] font-bold text-[var(--text)]">{title}</h2>
            <button
              type="button"
              aria-label="Close sheet"
              onClick={onClose}
              className="gp-pressable gp-focus-ring flex min-h-11 min-w-11 items-center justify-center rounded-[var(--radius-input)] border border-[var(--border)]"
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
  const focusRef = useDialogFocus(open, onClose);
  if (!open) return null;
  return (
    <div
      ref={focusRef}
      tabIndex={-1}
      className="fixed inset-0 z-50 grid place-items-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <button
        type="button"
        aria-label="Close"
        tabIndex={-1}
        onClick={onClose}
        className="gp-backdrop absolute inset-0 bg-black/60"
      />
      <div
        className="gp-enter relative w-full max-w-md rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4"
      >
        <h2 className="mb-2 text-[var(--text-lg)] font-bold text-[var(--text)]">{title}</h2>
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
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  body: string;
  confirmLabel?: string;
  loading?: boolean;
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
            className="gp-pressable gp-focus-ring min-h-11 flex-1 rounded-[var(--radius-input)] border border-[var(--border)] px-3 font-semibold disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={loading}
            className="gp-pressable gp-focus-ring min-h-11 flex-1 rounded-[var(--radius-input)] bg-[var(--primary)] px-3 font-semibold text-white disabled:opacity-50"
          >
            {loading ? "Working…" : confirmLabel}
          </button>
        </>
      }
    >
      <p className="text-[var(--text-sm)] text-[var(--text-muted)]">{body}</p>
    </Dialog>
  );
}

export function TimeAgo({ at }: { at: string | number | Date }) {
  const ts = at instanceof Date ? at.getTime() : typeof at === "string" ? Date.parse(at) : at;
  if (Number.isNaN(ts)) return <span>—</span>;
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

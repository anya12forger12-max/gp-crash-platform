import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { Icon, type IconName } from "./icons.js";
import { Button } from "./button.js";
import { useListNavigation } from "./interactions.js";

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
  icon,
  variant = "secondary",
  disabled,
  className = "",
}: {
  children?: ReactNode;
  onClick: () => void;
  label: string;
  icon?: IconName;
  variant?: "secondary" | "ghost" | "outlined" | "danger";
  disabled?: boolean;
  className?: string;
}) {
  return (
    <Button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      variant={variant}
      iconOnly
      magnetic={false}
      className={className}
    >
      {icon ? <Icon name={icon} size={18} /> : children}
    </Button>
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
      className="grid shrink-0 place-items-center rounded-full font-display font-bold text-[var(--text-on-accent)] shadow-md ring-2 ring-[color-mix(in_srgb,var(--primary)_35%,transparent)]"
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
      className="ds-progress-track"
    >
      <div
        className="ds-progress-fill"
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}

export function ProgressRing({
  percent,
  label,
  size = 72,
}: {
  percent: number;
  label?: string;
  size?: number;
}) {
  const clamped = Math.max(0, Math.min(100, percent));
  const radius = (size - 10) / 2;
  const circumference = 2 * Math.PI * radius;
  return (
    <div
      role="progressbar"
      aria-label={label ?? "Progress"}
      aria-valuenow={Math.round(clamped)}
      aria-valuemin={0}
      aria-valuemax={100}
      style={{ width: size, height: size }}
    >
      <svg className="ds-chart" viewBox={`0 0 ${size} ${size}`} width={size} height={size}>
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="var(--surface-sunken)" strokeWidth="6" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--brand-cyan)"
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - clamped / 100)}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
    </div>
  );
}

export function Tabs({
  tabs,
  active,
  onChange,
  label = "Sections",
}: {
  tabs: Array<{ id: string; label: string }>;
  active: string;
  onChange: (id: string) => void;
  label?: string;
}) {
  const activeIndex = Math.max(0, tabs.findIndex((tab) => tab.id === active));
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKeyDown = useListNavigation(
    tabs.length,
    activeIndex,
    (index) => {
      const next = tabs[index];
      if (!next) return;
      onChange(next.id);
      refs.current[index]?.focus();
    },
    "horizontal",
  );
  return (
    <div role="tablist" aria-label={label} className="ds-nav glass rounded-[var(--radius-chip)] p-1" onKeyDown={onKeyDown}>
      {tabs.map((tab, index) => (
        <button
          key={tab.id}
          ref={(node) => { refs.current[index] = node; }}
          type="button"
          role="tab"
          tabIndex={index === activeIndex ? 0 : -1}
          aria-selected={active === tab.id}
          onClick={() => onChange(tab.id)}
          className={[
            "ds-nav__item ds-focusable min-h-[var(--tap-min)] flex-1 rounded-[var(--radius-chip)] px-3 text-[var(--text-sm)] font-bold",
            active === tab.id ? "ds-nav__item--active" : "text-[var(--text-muted)]",
          ].join(" ")}
        >
          {tab.label}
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
      className="ds-switch ds-focusable relative inline-flex min-h-[var(--tap-min)] min-w-[var(--tap-min)] shrink-0 items-center justify-center rounded-full"
    >
      <span
        className={[
          "ds-switch__track relative h-7 w-12 rounded-full border transition-all duration-press",
          value ? "ds-switch--on" : "border-[var(--border)] bg-[var(--surface-sunken)]",
        ].join(" ")}
      >
        <span className="ds-switch__thumb" aria-hidden>
          {value ? <Icon name="check" size={10} /> : null}
        </span>
      </span>
    </button>
  );
}

export function Select({
  label,
  value,
  onChange,
  options,
  hint,
  error,
  disabled,
}: {
  label?: string;
  value: string;
  onChange: (v: string) => void;
  options: Array<{ value: string; label: string }>;
  hint?: string;
  error?: string;
  disabled?: boolean;
}) {
  const generatedId = useId();
  const id = generatedId;
  return (
    <div className="ds-field">
      {label ? <label className="ds-label" htmlFor={id}>{label}</label> : null}
      <select
        id={id}
        value={value}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={error || hint ? `${id}-message` : undefined}
        onChange={(event) => onChange(event.target.value)}
        className="ds-control ds-focusable appearance-none pr-10"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
      {error ? <span id={`${id}-message`} role="alert" className="ds-error">{error}</span> : hint ? <span id={`${id}-message`} className="ds-help">{hint}</span> : null}
    </div>
  );
}

/* ---------- overlays ---------- */

export type DialogVariant =
  | "standard"
  | "confirmation"
  | "auth"
  | "game"
  | "transaction"
  | "vip"
  | "tournament"
  | "profile"
  | "settings"
  | "immersive";
export type DialogSize = "sm" | "md" | "lg" | "full";

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  /** Id of in-body content that should be announced as the dialog description. */
  describedBy?: string;
  children: ReactNode;
  actions?: ReactNode;
  variant?: DialogVariant;
  size?: DialogSize;
  className?: string;
}

const DIALOG_SIZES: Record<DialogSize, string> = {
  sm: "",
  md: "ds-dialog--wide",
  lg: "ds-dialog--wide",
  full: "ds-dialog--immersive",
};

export function Dialog({
  open,
  onClose,
  title,
  description,
  describedBy,
  children,
  actions,
  variant = "standard",
  size = "sm",
  className = "",
}: DialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  useEscape(onClose, open);
  useScrollLock(open);
  useFocusTrap(ref, open);
  if (!open) return null;
  const describedByValue = [description ? descriptionId : undefined, describedBy].filter(Boolean).join(" ") || undefined;
  return (
    <div className="fixed inset-0 z-[var(--z-modal)] grid place-items-center p-4" role="presentation">
      <button type="button" tabIndex={-1} aria-label="Close dialog" onClick={onClose} className="ds-backdrop" />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedByValue}
        data-variant={variant}
        className={[
          "ds-dialog",
          DIALOG_SIZES[size],
          variant === "immersive" ? "ds-dialog--immersive" : "",
          className,
        ].filter(Boolean).join(" ")}
      >
        <div className="ds-dialog__header">
          <div className="min-w-0">
            <h2 id={titleId} className="ds-dialog__title">{title}</h2>
            {description ? <p id={descriptionId} className="ds-help mt-1">{description}</p> : null}
          </div>
          <IconButton label="Close dialog" icon="close" variant="ghost" onClick={onClose} />
        </div>
        <div className="ds-dialog__body">{children}</div>
        {actions ? <div className="ds-dialog__footer">{actions}</div> : null}
      </div>
    </div>
  );
}

/** Semantic alias for the shared dialog architecture. */
export function Modal(props: DialogProps) {
  return <Dialog {...props} />;
}

export type SheetSide = "bottom" | "left" | "right";

export function Sheet({
  open,
  onClose,
  title,
  children,
  side = "bottom",
  id,
  className = "",
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  side?: SheetSide;
  id?: string;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEscape(onClose, open);
  useScrollLock(open);
  useFocusTrap(ref, open);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[var(--z-modal)]" role="presentation">
      <button type="button" tabIndex={-1} aria-label="Close panel" onClick={onClose} className="ds-backdrop" />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-label={title ? undefined : "Panel"}
        data-side={side}
        id={id}
        className={`ds-sheet ds-sheet--${side} ds-dialog ds-focusable safe-bottom ${className}`.trim()}
      >
        {side === "bottom" ? <div aria-hidden className="mx-auto mb-3 h-1 w-10 rounded-full bg-[var(--border-strong)]" /> : null}
        <div className={title ? "ds-dialog__header" : "ds-dialog__header justify-end"}>
          {title ? <h2 id={titleId} className="ds-dialog__title">{title}</h2> : <span className="sr-only">Panel</span>}
          <IconButton label="Close panel" icon="close" variant="ghost" onClick={onClose} />
        </div>
        <div className="ds-dialog__body">{children}</div>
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
  const bodyId = useId();
  return (
    <Dialog
      open={open}
      // A privileged action must not be dismissable mid-flight. Escape and the
      // backdrop route through onClose; swallowing it keeps busy/error state
      // attached to the dialog until the request settles.
      onClose={loading ? () => undefined : onClose}
      title={title}
      describedBy={bodyId}
      variant="confirmation"
      size="sm"
      actions={
        <>
          <Button variant="ghost" onClick={onClose} disabled={loading}>Cancel</Button>
          <Button variant="danger" onClick={onConfirm} loading={loading} leftIcon="check">{confirmLabel}</Button>
        </>
      }
    >
      <p id={bodyId} className="ds-body">{body}</p>
      {error ? <p role="alert" className="ds-error mt-3 rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] p-3">{error}</p> : null}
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

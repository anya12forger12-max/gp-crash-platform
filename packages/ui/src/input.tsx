import { useId, type InputHTMLAttributes, type ReactNode } from "react";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  hint?: string;
  error?: string;
  suffix?: ReactNode;
}

export function Input({ label, hint, error, suffix, className = "", ...rest }: InputProps) {
  const generatedId = useId();
  const inputId = rest.id ?? generatedId;
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;
  return (
    <label className="group flex flex-col gap-1.5">
      {label ? (
        <span className="text-[var(--text-xs)] font-bold uppercase tracking-[0.12em] text-[var(--text-muted)] transition-colors group-focus-within:text-[var(--accent)]">
          {label}
        </span>
      ) : null}
      <span className="relative flex items-center">
        <input
          {...rest}
          id={inputId}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : hint ? hintId : undefined}
          className={[
            "h-12 w-full rounded-[var(--radius-input)] border bg-[var(--surface-2)] px-3",
            "text-[var(--text-base)] text-[var(--text)] placeholder:text-[color-mix(in_srgb,var(--text-muted)_70%,transparent)]",
            "shadow-[inset_0_1px_2px_rgba(0,0,0,.18)] transition-all duration-press",
            "focus:outline-none focus:ring-2 focus:ring-[var(--info)] focus:border-transparent",
            error ? "border-[var(--danger)]" : "border-[var(--border)] hover:border-[color-mix(in_srgb,var(--primary)_40%,var(--border))]",
            className,
          ].join(" ")}
        />
        {suffix ? <span className="absolute right-3 text-[var(--text-sm)] text-[var(--text-muted)]">{suffix}</span> : null}
      </span>
      {error ? (
        <span id={errorId} role="alert" className="text-[var(--text-xs)] font-semibold text-[var(--danger)]">{error}</span>
      ) : hint ? (
        <span id={hintId} className="text-[var(--text-xs)] text-[var(--text-muted)]">{hint}</span>
      ) : null}
    </label>
  );
}

const MONEY_SCALE = 100_000_000n; // NUMERIC(20,8) — eight fractional digits

/** Keep a partially typed amount inside the platform's 8dp decimal grammar. */
export function sanitizeAmountInput(raw: string): string {
  let s = raw.replace(/[^\d.]/g, "");
  const dot = s.indexOf(".");
  if (dot >= 0) s = `${s.slice(0, dot + 1)}${s.slice(dot + 1).replace(/\./g, "")}`;
  const [whole = "", fraction] = s.split(".");
  s = fraction === undefined ? whole : `${whole}.${fraction.slice(0, 8)}`;
  if (s.startsWith(".")) s = `0${s}`;
  return s;
}

/** Convert a validated decimal string to integer 8dp units without floats. */
function amountUnits(value: string): bigint | null {
  const s = value.trim();
  if (!/^(0|[1-9]\d*)(\.\d{1,8})?$/.test(s)) return null;
  const [whole = "0", fraction = ""] = s.split(".");
  return BigInt(whole) * MONEY_SCALE + BigInt(fraction.padEnd(8, "0") || "0");
}

function formatUnits(units: bigint): string {
  const whole = units / MONEY_SCALE;
  const fraction = (units % MONEY_SCALE).toString().padStart(8, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

/** Exact ½ / ×2 scaling in 8dp integer units; null means invalid input. */
export function scaleAmount(value: string, factor: 0.5 | 2): string | null {
  const units = amountUnits(value || "0");
  if (units === null) return null;
  // Half-up on the 8th decimal keeps 0.00000001 after ½ instead of dropping it.
  return formatUnits(factor === 0.5 ? (units + 1n) / 2n : units * 2n);
}

/** Exact min/max clamp in 8dp integer units; null means no change. */
export function clampAmount(value: string, bound: string | undefined, mode: "min" | "max"): string | null {
  if (!bound) return null;
  const current = amountUnits(value || "0");
  const limit = amountUnits(bound);
  if (current === null || limit === null) return null;
  return (mode === "min" && current < limit) || (mode === "max" && current > limit)
    ? formatUnits(limit)
    : null;
}

/**
 * AmountInput — decimal-safe: every stepper and clamp operates on integer 8dp
 * units, never on JS floats. The displayed string is the source of truth.
 */
export function AmountInput({
  value,
  onChange,
  min,
  max,
  currency = "₹",
  disabled,
  id,
  label = "Bet amount",
}: {
  value: string;
  onChange: (next: string) => void;
  min?: string;
  max?: string;
  currency?: string;
  disabled?: boolean;
  id?: string;
  /** Accessible name. Defaults to the original label so existing screens/tests are unchanged. */
  label?: string;
}) {
  const bump = (factor: 0.5 | 2) => {
    const next = scaleAmount(value, factor);
    if (next !== null) onChange(next);
  };
  const clampTo = (bound: string | undefined, mode: "min" | "max") => {
    const next = clampAmount(value, bound, mode);
    if (next !== null) onChange(next);
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label="Decrease amount"
          disabled={disabled}
          onClick={() => bump(0.5)}
          className="glass grid h-12 w-12 shrink-0 place-items-center rounded-[var(--radius-input)] text-[var(--text-xl)] font-bold transition-colors hover:border-[var(--primary)] disabled:opacity-50"
        >
          −
        </button>
        <div className="relative flex-1">
          <input
            id={id}
            inputMode="decimal"
            disabled={disabled}
            value={value}
            onChange={(e) => onChange(sanitizeAmountInput(e.target.value))}
            className="tabular-nums h-14 w-full rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-3 pr-10 text-center font-display text-[var(--text-xl)] font-bold text-[var(--text)] shadow-[inset_0_1px_2px_rgba(0,0,0,.18)] outline-none transition-shadow focus:border-transparent focus:ring-2 focus:ring-[var(--primary)]"
            aria-label={label}
          />
          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[var(--text-sm)] text-[var(--text-muted)]">
            {currency}
          </span>
        </div>
        <button
          type="button"
          aria-label="Increase amount"
          disabled={disabled}
          onClick={() => bump(2)}
          className="glass grid h-12 w-12 shrink-0 place-items-center rounded-[var(--radius-input)] text-[var(--text-xl)] font-bold transition-colors hover:border-[var(--primary)] disabled:opacity-50"
        >
          +
        </button>
      </div>
      <div className="grid grid-cols-4 gap-2">
        <QuickButton onClick={() => bump(0.5)} disabled={disabled}>
          ½
        </QuickButton>
        <QuickButton onClick={() => bump(2)} disabled={disabled}>
          ×2
        </QuickButton>
        <QuickButton onClick={() => clampTo(min, "min")} disabled={disabled || !min}>
          Min
        </QuickButton>
        <QuickButton onClick={() => clampTo(max, "max")} disabled={disabled || !max}>
          Max
        </QuickButton>
      </div>
    </div>
  );
}

function QuickButton({
  children,
  onClick,
  disabled,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="min-h-11 rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface)] text-[var(--text-sm)] font-bold text-[var(--text-muted)] transition-all hover:-translate-y-0.5 hover:border-[color-mix(in_srgb,var(--primary)_50%,transparent)] hover:text-[var(--text)] disabled:opacity-50"
    >
      {children}
    </button>
  );
}

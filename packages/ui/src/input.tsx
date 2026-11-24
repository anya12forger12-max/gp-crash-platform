import type { InputHTMLAttributes, ReactNode } from "react";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  hint?: string;
  error?: string;
  suffix?: ReactNode;
}

export function Input({ label, hint, error, suffix, className = "", ...rest }: InputProps) {
  return (
    <label className="group flex flex-col gap-1.5">
      {label ? (
        <span className="text-[var(--text-xs)] font-bold uppercase tracking-[0.12em] text-[var(--text-muted)] transition-colors group-focus-within:text-[var(--accent)]">
          {label}
        </span>
      ) : null}
      <span className="relative flex items-center">
        <input
          className={[
            "h-12 w-full rounded-[var(--radius-input)] border bg-[var(--surface-2)] px-3",
            "text-[var(--text-base)] text-[var(--text)] placeholder:text-[var(--text-muted)]/70",
            "shadow-[inset_0_1px_2px_rgba(0,0,0,.18)] transition-all duration-press",
            "focus:outline-none focus:ring-2 focus:ring-[var(--info)] focus:border-transparent",
            error ? "border-[var(--danger)]" : "border-[var(--border)] hover:border-[color-mix(in_srgb,var(--primary)_40%,var(--border))]",
            className,
          ].join(" ")}
          {...rest}
        />
        {suffix ? <span className="absolute right-3 text-[var(--text-sm)] text-[var(--text-muted)]">{suffix}</span> : null}
      </span>
      {error ? (
        <span className="text-[var(--text-xs)] font-semibold text-[var(--danger)]">{error}</span>
      ) : hint ? (
        <span className="text-[var(--text-xs)] text-[var(--text-muted)]">{hint}</span>
      ) : null}
    </label>
  );
}

/**
 * AmountInput — decimal-safe (never routes the value through Number for display),
 * with − / + steppers and the spec's quick buttons: ½ ×2 Min Max.
 */
export function AmountInput({
  value,
  onChange,
  min,
  max,
  currency = "₹",
  disabled,
  id,
}: {
  value: string;
  onChange: (next: string) => void;
  min?: string;
  max?: string;
  currency?: string;
  disabled?: boolean;
  id?: string;
}) {
  const bump = (factor: number) => {
    const current = Number(value || "0");
    if (!Number.isFinite(current)) return;
    const next = Math.max(0, current * factor);
    // 8dp is the storage precision; keep the input decimal-safe
    onChange(next.toFixed(8).replace(/0+$/, "").replace(/\.$/, ""));
  };
  const clampTo = (bound: string | undefined, mode: "min" | "max") => {
    if (!bound) return;
    if (mode === "min") onChange(bound);
    else {
      const current = Number(value || "0");
      const cap = Number(bound);
      if (Number.isFinite(current) && Number.isFinite(cap)) onValueAsString(Math.min(current, cap));
    }
  };
  const onValueAsString = (n: number) => onChange(n.toFixed(8).replace(/0+$/, "").replace(/\.$/, ""));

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
            onChange={(e) => onChange(e.target.value.replace(/[^\d.]/g, ""))}
            className="tabular-nums h-14 w-full rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-3 pr-10 text-center font-display text-[var(--text-xl)] font-bold text-[var(--text)] shadow-[inset_0_1px_2px_rgba(0,0,0,.18)] outline-none transition-shadow focus:border-transparent focus:ring-2 focus:ring-[var(--primary)]"
            aria-label="Bet amount"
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

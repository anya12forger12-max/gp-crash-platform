import {
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type TextareaHTMLAttributes,
} from "react";
import { Icon, type IconName } from "./icons.js";
import { Spinner } from "./button.js";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  hint?: string;
  description?: string;
  error?: string;
  success?: string;
  suffix?: ReactNode;
  icon?: IconName;
  loading?: boolean;
}

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  hint?: string;
  error?: string;
}

function FieldMessage({ id, error, success, hint }: { id: string; error?: string; success?: string; hint?: string }) {
  if (error) return <span id={id} role="alert" className="ds-error">{error}</span>;
  if (success) return <span id={id} className="ds-help" style={{ color: "var(--success)" }}>{success}</span>;
  if (hint) return <span id={id} className="ds-help">{hint}</span>;
  return null;
}

export function Input({
  label,
  hint,
  description,
  error,
  success,
  suffix,
  icon,
  loading = false,
  className = "",
  id,
  disabled,
  ...rest
}: InputProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const message = description ?? hint;
  const messageId = `${inputId}-message`;
  const hasMessage = Boolean(error || success || message);
  return (
    <div className="ds-field">
      {label ? <label className="ds-label" htmlFor={inputId}>{label}</label> : null}
      <span className="relative flex items-center">
        {icon ? (
          <span aria-hidden className="pointer-events-none absolute left-3 text-[var(--text-muted)]">
            <Icon name={icon} size={16} />
          </span>
        ) : null}
        <input
          {...rest}
          id={inputId}
          disabled={disabled || loading}
          aria-busy={loading || undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={hasMessage ? messageId : undefined}
          aria-label={rest["aria-label"] ?? (label ? undefined : rest.placeholder ?? rest.name)}
          className={[
            "ds-control ds-focusable",
            icon ? "pl-10" : "",
            suffix ? "pr-10" : "",
            className,
          ].filter(Boolean).join(" ")}
        />
        {loading ? (
          <span className="absolute right-3 text-[var(--brand-cyan)]"><Spinner size={16} /></span>
        ) : suffix ? (
          <span className="absolute right-3 text-[var(--text-sm)] text-[var(--text-muted)]">{suffix}</span>
        ) : null}
      </span>
      {hasMessage ? <FieldMessage id={messageId} error={error} success={success} hint={message} /> : null}
    </div>
  );
}

export function Textarea({
  label,
  hint,
  error,
  rows = 4,
  className = "",
  id,
  ...rest
}: TextareaProps) {
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  const messageId = `${fieldId}-message`;
  const message = hint;
  return (
    <div className="ds-field">
      {label ? <label className="ds-label" htmlFor={fieldId}>{label}</label> : null}
      <textarea
        {...rest}
        id={fieldId}
        rows={rows}
        aria-invalid={error ? true : undefined}
        aria-describedby={error || message ? messageId : undefined}
        className={`ds-control ds-control--textarea ds-focusable ${className}`.trim()}
      />
      {error || message ? <FieldMessage id={messageId} error={error} hint={message} /> : null}
    </div>
  );
}

export function PasswordInput(props: Omit<InputProps, "type" | "suffix">) {
  const [visible, setVisible] = useState(false);
  return (
    <Input
      {...props}
      type={visible ? "text" : "password"}
      suffix={
        <button
          type="button"
          aria-label={visible ? "Hide password" : "Show password"}
          aria-pressed={visible}
          onClick={() => setVisible((v) => !v)}
          className="ds-focusable grid min-h-11 min-w-11 place-items-center rounded-[var(--radius-sm)] text-[var(--text-muted)] hover:text-[var(--text-strong)]"
        >
          <Icon name={visible ? "eye-off" : "eye"} size={16} />
        </button>
      }
    />
  );
}

export function SearchInput({ onClear, ...props }: Omit<InputProps, "type"> & { onClear?: () => void }) {
  return (
    <Input
      {...props}
      type="search"
      icon="search"
      suffix={
        props.value && onClear ? (
          <button
            type="button"
            aria-label="Clear search"
            onClick={onClear}
            className="ds-focusable grid min-h-11 min-w-11 place-items-center rounded-[var(--radius-sm)] text-[var(--text-muted)] hover:text-[var(--text-strong)]"
          >
            <Icon name="close" size={14} />
          </button>
        ) : undefined
      }
    />
  );
}

export function EmailInput(props: Omit<InputProps, "type">) {
  return <Input {...props} type="email" icon="send" autoComplete="email" />;
}

export function NumberInput(props: Omit<InputProps, "type">) {
  return <Input {...props} type="number" inputMode="decimal" />;
}

export function DateInput(props: Omit<InputProps, "type">) {
  return <Input {...props} type="date" icon="calendar" />;
}

export function Checkbox({
  label,
  description,
  className = "",
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { label: string; description?: string }) {
  const generatedId = useId();
  const id = rest.id ?? generatedId;
  const descriptionId = `${id}-description`;
  return (
    <div className={`ds-field ${className}`.trim()}>
      <label className="ds-choice" htmlFor={id}>
        <input
          {...rest}
          id={id}
          type="checkbox"
          aria-describedby={
            [rest["aria-describedby"], description ? descriptionId : undefined].filter(Boolean).join(" ") || undefined
          }
        />
        <span>{label}</span>
      </label>
      {description ? <span id={descriptionId} className="ds-help">{description}</span> : null}
    </div>
  );
}

export function RadioGroup({
  label,
  name,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  name: string;
  value: string;
  options: Array<{ value: string; label: string; description?: string }>;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className="ds-field" disabled={disabled}>
      <legend className="ds-label">{label}</legend>
      {options.map((option) => (
        <label key={option.value} className="ds-choice">
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
          />
          <span>
            {option.label}
            {option.description ? <span className="ds-help ml-2">{option.description}</span> : null}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

export function Slider({
  label,
  value,
  min = 0,
  max = 100,
  step = 1,
  onChange,
  disabled,
  description,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: number) => void;
  disabled?: boolean;
  description?: string;
}) {
  const id = useId();
  return (
    <div className="ds-field">
      <div className="flex items-center justify-between gap-2">
        <label className="ds-label" htmlFor={id}>{label}</label>
        <output htmlFor={id} className="ds-numeric text-[var(--text-sm)] font-bold text-[var(--text-strong)]">{value}</output>
      </div>
      <input
        id={id}
        className="ds-slider ds-focusable"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(Number(event.target.value))}
      />
      {description ? <span className="ds-help">{description}</span> : null}
    </div>
  );
}

export function OtpInput({
  length = 6,
  value,
  onChange,
  onComplete,
  label = "Verification code",
  disabled,
  error,
}: {
  length?: number;
  value: string;
  onChange: (next: string) => void;
  onComplete?: (code: string) => void;
  label?: string;
  disabled?: boolean;
  error?: string;
}) {
  const ids = useId();
  const refs = useRef<Array<HTMLInputElement | null>>([]);
  const digits = Array.from({ length }, (_, i) => value[i] ?? "");
  const errorId = `${ids}-error`;

  const commit = (next: string[]) => {
    const joined = next.join("").slice(0, length);
    onChange(joined);
    if (joined.length === length && next.every(Boolean)) onComplete?.(joined);
  };

  const update = (index: number, raw: string) => {
    const digit = raw.replace(/\D/g, "").slice(-1);
    const next = [...digits];
    next[index] = digit;
    commit(next);
    if (digit && index < length - 1) refs.current[index + 1]?.focus();
  };

  const paste = (event: ClipboardEvent<HTMLInputElement>, index: number) => {
    const pasted = event.clipboardData.getData("text").replace(/\D/g, "");
    if (!pasted) return;
    event.preventDefault();
    const next = [...digits];
    for (let offset = 0; offset < pasted.length && index + offset < length; offset += 1) {
      next[index + offset] = pasted[offset] ?? "";
    }
    commit(next);
    refs.current[Math.min(index + pasted.length, length - 1)]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>, index: number) => {
    if (event.key === "ArrowLeft" && index > 0) {
      event.preventDefault();
      refs.current[index - 1]?.focus();
    } else if (event.key === "ArrowRight" && index < length - 1) {
      event.preventDefault();
      refs.current[index + 1]?.focus();
    } else if (event.key === "Backspace") {
      event.preventDefault();
      const next = [...digits];
      if (digits[index]) next[index] = "";
      else if (index > 0) {
        next[index - 1] = "";
        refs.current[index - 1]?.focus();
      }
      commit(next);
    }
  };

  return (
    <div className="ds-field" role="group" aria-label={label} aria-describedby={error ? errorId : undefined}>
      <div className="ds-otp">
        {digits.map((digit, index) => (
          <input
            key={`${ids}-${index}`}
            ref={(node) => { refs.current[index] = node; }}
            className="ds-control ds-focusable"
            inputMode="numeric"
            autoComplete={index === 0 ? "one-time-code" : "off"}
            maxLength={1}
            value={digit}
            disabled={disabled}
            aria-label={`${label} digit ${index + 1}`}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => update(index, event.target.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
            onPaste={(event) => paste(event, index)}
            id={`${ids}-${index}`}
          />
        ))}
      </div>
      {error ? <span id={errorId} className="ds-error" role="alert">{error}</span> : null}
    </div>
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
          className="ds-button ds-button--secondary ds-button--icon ds-focusable"
        >
          <Icon name="minus" size={18} />
        </button>
        <div className="relative flex-1">
          <input
            id={id}
            inputMode="decimal"
            disabled={disabled}
            value={value}
            onChange={(e) => onChange(sanitizeAmountInput(e.target.value))}
            className="ds-control ds-focusable ds-numeric h-14 text-center text-[var(--text-xl)] font-bold pr-10"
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
          className="ds-button ds-button--secondary ds-button--icon ds-focusable"
        >
          <Icon name="plus" size={18} />
        </button>
      </div>
      <div className="grid grid-cols-4 gap-2">
        <QuickButton onClick={() => bump(0.5)} disabled={disabled}>½</QuickButton>
        <QuickButton onClick={() => bump(2)} disabled={disabled}>×2</QuickButton>
        <QuickButton onClick={() => clampTo(min, "min")} disabled={disabled || !min}>Min</QuickButton>
        <QuickButton onClick={() => clampTo(max, "max")} disabled={disabled || !max}>Max</QuickButton>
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
      className="ds-button ds-button--secondary ds-button--sm ds-focusable text-[var(--text-muted)] hover:text-[var(--text-strong)]"
    >
      {children}
    </button>
  );
}

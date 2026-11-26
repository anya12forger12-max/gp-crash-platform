import { useEffect, useState } from "react";

/**
 * Money — 06_FRONTEND.md requires balances rendered from the canonical 8dp string
 * with `font-variant-numeric: tabular-nums` so digits never jitter while a
 * multiplier animates. Never formats via Number(): that is exactly the float drift
 * the financial prompt forbids.
 */
export function Money({
  value,
  currency,
  sign = "auto",
  size = "base",
  className = "",
}: {
  value: string | number | null | undefined;
  currency?: string;
  /** "auto" shows + for positive amounts (use for deltas), "none" for balances. */
  sign?: "auto" | "none" | "always";
  size?: "sm" | "base" | "lg" | "xl";
  className?: string;
}) {
  const numeric = typeof value === "string" ? Number(value) : (value ?? 0);
  const safe = Number.isFinite(numeric) ? numeric : 0;
  const prefix = sign === "always" || (sign === "auto" && safe > 0) ? "+" : "";

  const sizes = {
    sm: "text-[var(--text-sm)]",
    base: "text-[var(--text-base)]",
    lg: "text-[var(--text-xl)]",
    xl: "text-[var(--text-2xl)]",
  } as const;

  return (
    <span
      className={`tabular-nums ${sizes[size]} ${className}`}
      style={{ color: sign === "auto" && safe > 0 ? "var(--success)" : undefined }}
    >
      {prefix}
      {formatAmount(String(value ?? "0"))}
      {currency ? <span className="ml-1 text-[var(--text-muted)]">{currency}</span> : null}
    </span>
  );
}

/** Group the integer part, keep decimals exactly as the backend sent them. */
export function formatAmount(raw: string): string {
  const negative = raw.startsWith("-");
  const body = negative ? raw.slice(1) : raw;
  const [whole = "0", fraction] = body.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const decimals = fraction === undefined ? "" : fraction.length > 8 ? fraction.slice(0, 8) : fraction;
  return `${negative ? "-" : ""}${grouped}${decimals ? `.${decimals}` : ""}`;
}

/**
 * Multiplier — coloured by crash range per the spec: <2x blue, 2–10x purple,
 * >=10x pink. The giant size is the game's hero element.
 */
export function Multiplier({
  value,
  size = "hero",
  crashed = false,
  className = "",
}: {
  value: number;
  size?: "sm" | "md" | "hero";
  crashed?: boolean;
  className?: string;
}) {
  const color = crashed ? "var(--danger)" : multiplierColor(value);
  const sizes = {
    sm: "text-[var(--text-sm)]",
    md: "text-[var(--text-xl)]",
    hero: "text-[var(--text-multiplier)]",
  } as const;
  return (
    <span
      className={`tabular-nums font-extrabold leading-none ${sizes[size]} ${className}`}
      style={{ color }}
    >
      {value.toFixed(2)}×
    </span>
  );
}

export function multiplierColor(value: number): string {
  if (value < 2) return "var(--mult-low)";
  if (value < 10) return "var(--mult-mid)";
  return "var(--mult-high)";
}

/**
 * Semantic colour coding for money movement types — the same mapping the
 * transaction list and history rows use, so a player can read direction and
 * status at a glance without reading the label.
 */
export type MovementTone = "in" | "out" | "pending" | "rejected";

const MOVEMENT_TONES: Record<MovementTone, { color: string; label: string }> = {
  in: { color: "var(--success)", label: "Credited" },
  out: { color: "var(--text)", label: "Debited" },
  pending: { color: "var(--warning)", label: "Pending" },
  rejected: { color: "var(--danger)", label: "Rejected" },
};

export function movementToneFor(type: string, status?: string): MovementTone {
  if (status && /reject|fail|cancel/i.test(status)) return "rejected";
  if (status && /pending|review|hold|awaiting/i.test(status)) return "pending";
  if (/^(deposit|payout|win|credit|bonus|rakeback|commission|refund)/i.test(type)) return "in";
  if (/^(bet|withdraw|stake|debit|fee)/i.test(type)) return "out";
  return "out";
}

export function MovementAmount({
  type,
  amount,
  status,
  size = "base",
}: {
  type: string;
  amount: string;
  status?: string;
  size?: "sm" | "base";
}) {
  const tone = movementToneFor(type, status);
  const isCredit = tone === "in";
  return (
    <span className="inline-flex items-center gap-2">
      <span
        className={`tabular-nums font-bold ${size === "sm" ? "text-[var(--text-sm)]" : "text-[var(--text-base)]"}`}
        style={{ color: MOVEMENT_TONES[tone].color }}
      >
        {isCredit ? "+" : type.toLowerCase().startsWith("bet") ? "−" : ""}
        {formatAmount(String(amount).replace(/^-/, ""))}
      </span>
      {tone === "pending" || tone === "rejected" ? (
        <span className="text-[var(--text-xs)] font-semibold uppercase" style={{ color: MOVEMENT_TONES[tone].color }}>
          {MOVEMENT_TONES[tone].label}
        </span>
      ) : null}
    </span>
  );
}

export function Stat({
  label,
  value,
  hint,
  icon,
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  icon?: string;
}) {
  return (
    <div className="gp-lift gp-panel rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-3">
      <div className="flex items-center gap-1.5 text-[var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
        {icon ? <span aria-hidden>{icon}</span> : null}
        {label}
      </div>
      <div className="mt-1 text-[var(--text-lg)] font-bold text-[var(--text)]">{value}</div>
      {hint ? <div className="text-[var(--text-xs)] text-[var(--text-muted)]">{hint}</div> : null}
    </div>
  );
}

/** CopyField — copies to clipboard and confirms inline. */
export function CopyField({ value, label }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);

  return (
    <div className="flex flex-col gap-1">
      {label ? (
        <span className="text-[var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
          {label}
        </span>
      ) : null}
      <div className="flex items-center gap-2 rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] p-2">
        <code className="min-w-0 flex-1 truncate text-[var(--text-sm)] text-[var(--text)]">{value}</code>
        <button
          type="button"
          aria-label={copied ? "Copied" : "Copy to clipboard"}
          onClick={() => {
            void navigator.clipboard?.writeText(value);
            setCopied(true);
          }}
          className="gp-pressable gp-focus-ring min-h-11 min-w-11 rounded-[var(--radius-input)] bg-[var(--surface)] text-lg"
        >
          {copied ? "✅" : "📋"}
        </button>
      </div>
    </div>
  );
}

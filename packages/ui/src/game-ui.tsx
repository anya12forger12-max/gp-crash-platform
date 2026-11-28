import {
  useId,
  useRef,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from "react";
import { Button, type ButtonFeedback, type ButtonVariant } from "./button.js";
import { Icon, type IconName } from "./icons.js";
import { AmountInput } from "./input.js";
import {
  MaskedName,
  TimeAgo,
  useEscape,
  useFocusTrap,
  useScrollLock,
} from "./interactive.js";
import { Money, Multiplier } from "./money.js";
import {
  Badge,
  Card,
  CardBody,
  CardFooter,
  CardHeader,
  Chip,
  EmptyState,
  Skeleton,
  SkeletonText,
  type BadgeTone,
} from "./primitives.js";

/**
 * Shared game-shell components. Everything here is presentational and
 * controlled: values, round results and callbacks are supplied by the game
 * screen. Nothing in this file derives payouts, odds, balances or outcomes.
 *
 * Styling is limited to existing ds-* classes (whose reduced-motion rules live
 * in brand.css) and design-token variables from tokens.css.
 */

export type GameMoneyValue = string | number | null | undefined;

export type GameStatus = "waiting" | "running" | "crashed" | "settled" | "idle";

export interface StatusIndicatorProps {
  state: GameStatus;
  label?: string;
  className?: string;
}

const STATUS_META: Record<GameStatus, { icon: IconName; text: string; tone: BadgeTone }> = {
  waiting: { icon: "clock", text: "Waiting", tone: "info" },
  running: { icon: "play", text: "Running", tone: "info" },
  crashed: { icon: "alert", text: "Crashed", tone: "danger" },
  settled: { icon: "check", text: "Settled", tone: "success" },
  idle: { icon: "pause", text: "Idle", tone: "neutral" },
};

/** Text and icon carry the meaning; colour is never the only signal. */
export function StatusIndicator({ state, label, className = "" }: StatusIndicatorProps) {
  const meta = STATUS_META[state];
  const text = label ?? meta.text;
  return (
    <span
      role="status"
      data-status={state}
      aria-label={`Status: ${text}`}
      className={["ds-meta inline-flex items-center", className].filter(Boolean).join(" ")}
    >
      <Badge tone={meta.tone}>
        <Icon name={meta.icon} size={16} aria-hidden />
        <span>{text}</span>
      </Badge>
    </span>
  );
}

/** Alias used by game screens that prefer the longer component name. */
export const GameStatusIndicator = StatusIndicator;
export type GameStatusIndicatorProps = StatusIndicatorProps;

export interface BalanceDisplayProps {
  label?: string;
  value: GameMoneyValue;
  currency?: string;
  className?: string;
}

/** Balances are rendered from the canonical string; Money owns the formatting. */
export function BalanceDisplay({ label = "Balance", value, currency, className = "" }: BalanceDisplayProps) {
  return (
    <div className={["ds-field ds-numeric", className].filter(Boolean).join(" ")}>
      <span className="ds-meta">{label}</span>
      <Money value={value} currency={currency} sign="none" size="lg" className="ds-numeric" />
    </div>
  );
}

export type GameHudStatus = GameStatus | Pick<StatusIndicatorProps, "state" | "label">;

export interface GameHudProps {
  title: string;
  status: GameHudStatus;
  balance: GameMoneyValue;
  children?: ReactNode;
  actions?: ReactNode;
  currency?: string;
  balanceLabel?: string;
  /** Game-specific identity classes are appended to the shared shell. */
  className?: string;
}

export function GameHud({
  title,
  status,
  balance,
  children,
  actions,
  currency,
  balanceLabel,
  className = "",
}: GameHudProps) {
  const state = typeof status === "string" ? status : status.state;
  const label = typeof status === "string" ? undefined : status.label;
  return (
    <section
      aria-label={title}
      className={[
        "ds-card ds-card--game ds-focusable flex flex-col gap-[var(--space-4)]",
        className,
      ].filter(Boolean).join(" ")}
    >
      <CardHeader className="flex-wrap">
        <div className="min-w-0">
          <h2 className="ds-heading text-[var(--text-strong)]">{title}</h2>
        </div>
        <div className="flex flex-wrap items-center gap-[var(--space-4)]">
          <StatusIndicator state={state} label={label} />
          <BalanceDisplay label={balanceLabel} value={balance} currency={currency} />
        </div>
      </CardHeader>
      {actions ? <CardFooter className="flex-wrap">{actions}</CardFooter> : null}
      <CardBody className="min-w-0">{children}</CardBody>
    </section>
  );
}

/** Presentation-only bound formatting; no amount is computed or clamped here. */
function boundToString(value: number | string | undefined): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value;
  return Number.isFinite(value) ? value.toFixed(8) : undefined;
}

function quickBetLabel(value: number): string {
  return Number.isFinite(value) ? String(value) : "—";
}

/**
 * Chip forwards unknown props to its underlying <button>, but its public type
 * omits `disabled`. Expose the real attribute without changing the primitive.
 */
const QuickChip = Chip as ComponentType<ComponentProps<typeof Chip> & { disabled?: boolean }>;

export interface BettingControlsProps {
  amount: string;
  onAmountChange: (amount: string) => void;
  /** Optional bound, supplied by the caller (config/balance), never derived here. */
  min?: number | string;
  max?: number | string;
  currency?: string;
  disabled?: boolean;
  quickBets?: number[];
  /**
   * Quick bets report the chosen value only. The parent decides whether to
   * apply it; this component never changes `amount` optimistically.
   */
  onQuickBet?: (value: number) => void;
  className?: string;
}

export function BettingControls({
  amount,
  onAmountChange,
  min,
  max,
  currency,
  disabled,
  quickBets,
  onQuickBet,
  className = "",
}: BettingControlsProps) {
  const bets = quickBets ?? [];
  return (
    <div className={["ds-field flex flex-col gap-[var(--space-3)]", className].filter(Boolean).join(" ")}>
      <AmountInput
        value={amount}
        onChange={onAmountChange}
        min={boundToString(min)}
        max={boundToString(max)}
        currency={currency}
        disabled={disabled}
      />
      {bets.length > 0 ? (
        <div role="group" aria-label="Quick bets" className="flex flex-wrap gap-[var(--space-2)]">
          {bets.map((value, index) => (
            <QuickChip
              // The value is repeated in real feeds; the index keeps keys stable.
              key={`${value}-${index}`}
              aria-label={`Quick bet ${quickBetLabel(value)}`}
              disabled={disabled || !onQuickBet}
              onClick={() => onQuickBet?.(value)}
            >
              {quickBetLabel(value)}
            </QuickChip>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export interface GameActionsProps {
  primaryLabel: string;
  onPrimary: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
  primaryVariant?: ButtonVariant;
  loading?: boolean;
  disabled?: boolean;
  feedback?: ButtonFeedback;
  className?: string;
}

/** Buttons are rendered only for callbacks the parent actually supplied. */
export function GameActions({
  primaryLabel,
  onPrimary,
  secondaryLabel,
  onSecondary,
  primaryVariant,
  loading,
  disabled,
  feedback,
  className = "",
}: GameActionsProps) {
  return (
    <div
      role="group"
      aria-label="Game actions"
      className={["flex flex-wrap gap-[var(--space-2)]", className].filter(Boolean).join(" ")}
    >
      <Button
        variant={primaryVariant ?? "primary"}
        onClick={onPrimary}
        loading={loading}
        disabled={disabled}
        feedback={feedback}
      >
        {primaryLabel}
      </Button>
      {onSecondary && secondaryLabel ? (
        <Button variant="secondary" onClick={onSecondary} disabled={disabled || loading}>
          {secondaryLabel}
        </Button>
      ) : null}
    </div>
  );
}

export interface RoundHistoryEntry {
  id: string;
  multiplier?: number;
  /** ISO-8601 string, epoch milliseconds or Date from the server. */
  at?: string | number | Date;
  outcome?: string;
}

export interface RoundHistoryProps {
  rounds: RoundHistoryEntry[];
  className?: string;
}

function outcomeTone(outcome: string | undefined): BadgeTone {
  if (!outcome) return "neutral";
  if (/win|cash|settle/i.test(outcome)) return "success";
  if (/crash|loss|lose/i.test(outcome)) return "danger";
  return "neutral";
}

export function RoundHistory({ rounds, className = "" }: RoundHistoryProps) {
  if (rounds.length === 0) {
    return (
      <div className={className}>
        <EmptyState
          icon={<Icon name="chart" size={28} aria-hidden />}
          title="No rounds yet"
          message="Completed rounds will appear here."
        />
      </div>
    );
  }
  return (
    <ul
      aria-label="Round history"
      className={["flex flex-col gap-[var(--space-2)]", className].filter(Boolean).join(" ")}
    >
      {rounds.map((round) => (
        <li
          key={round.id}
          className="ds-card ds-card--widget flex flex-wrap items-center justify-between gap-[var(--space-3)]"
        >
          <span className="ds-numeric ds-meta">{round.id}</span>
          {round.multiplier !== undefined ? (
            <Multiplier
              value={round.multiplier}
              size="sm"
              crashed={/crash/i.test(round.outcome ?? "")}
            />
          ) : null}
          {round.outcome ? <Badge tone={outcomeTone(round.outcome)}>{round.outcome}</Badge> : null}
          {round.at !== undefined ? <TimeAgo at={round.at} /> : null}
        </li>
      ))}
    </ul>
  );
}

export interface GameInfoRow {
  label: string;
  value: ReactNode;
}

export interface GameInfoProps {
  rows: GameInfoRow[];
  children?: ReactNode;
  className?: string;
}

export function GameInfo({ rows, children, className = "" }: GameInfoProps) {
  return (
    <div className={["flex flex-col gap-[var(--space-3)]", className].filter(Boolean).join(" ")}>
      <dl className="flex flex-col gap-[var(--space-2)]">
        {rows.map((row, index) => (
          <div
            key={`${row.label}-${index}`}
            className="flex flex-wrap items-baseline justify-between gap-[var(--space-2)] border-b border-[var(--hairline)] pb-[var(--space-2)]"
          >
            <dt className="ds-meta">{row.label}</dt>
            <dd className="ds-numeric ds-body text-right text-[var(--text-strong)]">{row.value}</dd>
          </div>
        ))}
      </dl>
      {children}
    </div>
  );
}

export interface PlayerIndicatorProps {
  name: string;
  active?: boolean;
  balance?: GameMoneyValue;
  className?: string;
}

/** Public lists show the masked name plus a text activity label. */
export function PlayerIndicator({ name, active = false, balance, className = "" }: PlayerIndicatorProps) {
  return (
    <div
      data-active={active ? "true" : "false"}
      className={["inline-flex flex-wrap items-center gap-[var(--space-2)]", className].filter(Boolean).join(" ")}
    >
      <Icon name="users" size={16} aria-hidden />
      <MaskedName name={name} />
      <Badge tone={active ? "success" : "neutral"}>{active ? "Active" : "Inactive"}</Badge>
      {balance !== undefined ? (
        <span className="inline-flex items-center gap-[var(--space-2)]">
          <span className="ds-meta">Balance</span>
          <Money value={balance} sign="none" size="sm" className="ds-numeric" />
        </span>
      ) : null}
    </div>
  );
}

export interface TableControlsProps {
  onLeave?: () => void;
  onRestart?: () => void;
  disabled?: boolean;
  className?: string;
}

/** No placeholder controls: a button exists only when its callback exists. */
export function TableControls({ onLeave, onRestart, disabled, className = "" }: TableControlsProps) {
  if (!onLeave && !onRestart) return null;
  return (
    <div
      role="group"
      aria-label="Table controls"
      className={["flex flex-wrap gap-[var(--space-2)]", className].filter(Boolean).join(" ")}
    >
      {onLeave ? (
        <Button variant="secondary" leftIcon="logout" onClick={onLeave} disabled={disabled}>
          Leave table
        </Button>
      ) : null}
      {onRestart ? (
        <Button variant="gold" leftIcon="refresh" onClick={onRestart} disabled={disabled}>
          Restart round
        </Button>
      ) : null}
    </div>
  );
}

export type ResultTone = "win" | "loss" | "neutral";

const RESULT_TONE_LABEL: Record<ResultTone, string> = {
  win: "Won",
  loss: "Lost",
  neutral: "Result",
};

export interface ResultDisplayProps {
  title: string;
  value: ReactNode;
  detail?: ReactNode;
  tone?: ResultTone;
  className?: string;
}

export function ResultDisplay({ title, value, detail, tone = "neutral", className = "" }: ResultDisplayProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-tone={tone}
      className={["ds-field ds-card ds-card--widget", className].filter(Boolean).join(" ")}
    >
      <p className="ds-meta">{title}</p>
      <span className="ds-numeric ds-display text-[var(--text-strong)]">{value}</span>
      <span className="ds-meta">{RESULT_TONE_LABEL[tone]}</span>
      {detail ? <p className="ds-body">{detail}</p> : null}
    </div>
  );
}

const NOOP = () => undefined;

export interface GameOverlayProps {
  open: boolean;
  title: string;
  children: ReactNode;
  onClose?: () => void;
  className?: string;
}

/**
 * Dialog/Sheet semantics built from the shared overlay hooks and classes.
 * Nothing — including the scroll lock — is mounted while `open` is false, and
 * a close control is rendered only when the caller supplies `onClose`.
 */
export function GameOverlay({ open, title, children, onClose, className = "" }: GameOverlayProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEscape(onClose ?? NOOP, open && Boolean(onClose));
  useScrollLock(open);
  /* A non-dismissible overlay must not become a keyboard trap. */
  useFocusTrap(panelRef, open && Boolean(onClose));
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[var(--z-modal)] grid place-items-center p-[var(--space-4)] motion-reduce:transition-none">
      {onClose ? (
        <button type="button" tabIndex={-1} aria-label="Close overlay" onClick={onClose} className="ds-backdrop" />
      ) : (
        <div aria-hidden className="ds-backdrop" />
      )}
      <div
        ref={panelRef}
        role="dialog"
        aria-modal={onClose ? true : undefined}
        aria-labelledby={titleId}
        data-variant="game"
        className={["ds-dialog ds-focusable", className].filter(Boolean).join(" ")}
      >
        <div className="ds-dialog__header">
          <h2 id={titleId} className="ds-dialog__title">{title}</h2>
          {onClose ? (
            <Button
              variant="ghost"
              iconOnly
              magnetic={false}
              aria-label="Close overlay"
              onClick={onClose}
            >
              <Icon name="close" size={18} />
            </Button>
          ) : null}
        </div>
        <div className="ds-dialog__body">{children}</div>
      </div>
    </div>
  );
}

export type GameSkeletonVariant = "table" | "cards" | "grid";

export interface GameSkeletonProps {
  variant?: GameSkeletonVariant;
  className?: string;
}

/** Loading shapes only; no game data is implied by the placeholders. */
export function GameSkeleton({ variant = "cards", className = "" }: GameSkeletonProps) {
  let content: ReactNode;
  if (variant === "table") {
    content = (
      <Card variant="widget">
        <Skeleton height="var(--space-6)" width="60%" />
        <div className="mt-[var(--space-4)] flex flex-col gap-[var(--space-2)]">
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} height="var(--space-8)" />
          ))}
        </div>
      </Card>
    );
  } else if (variant === "grid") {
    content = (
      <div className="grid grid-cols-2 gap-[var(--space-3)] sm:grid-cols-3">
        {Array.from({ length: 6 }, (_, index) => (
          <Card key={index} variant="widget">
            <Skeleton height="var(--space-10)" />
          </Card>
        ))}
      </div>
    );
  } else {
    content = (
      <div className="grid gap-[var(--space-3)] sm:grid-cols-2">
        {Array.from({ length: 4 }, (_, index) => (
          <Card key={index} variant="widget">
            <Skeleton height="var(--space-6)" width="70%" />
            <SkeletonText lines={2} />
          </Card>
        ))}
      </div>
    );
  }
  return (
    <div
      role="status"
      aria-label="Loading game"
      aria-live="polite"
      className={[
        "flex flex-col gap-[var(--space-3)] motion-reduce:transition-none",
        className,
      ].filter(Boolean).join(" ")}
    >
      {content}
    </div>
  );
}

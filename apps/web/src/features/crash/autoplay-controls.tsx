import { useState } from "react";
import { Button, Card, Chip, Switch } from "@gp/ui";
// Import the leaf directly: the package barrel also pulls in server-only HMAC
// helpers (`node:crypto`), which cannot be bundled into the browser/WebView.
import { checkMoney } from "@gp/shared-types/money-validation";

export interface AutoPlayConfig {
  rounds: number;
  stopOnLoss: string | null;
  stopOnGain: string | null;
  stopOnSingleWin: string | null;
}

export const DEFAULT_AUTOPLAY: AutoPlayConfig = {
  rounds: 10,
  stopOnLoss: null,
  stopOnGain: null,
  stopOnSingleWin: null,
};

function StopField({
  label,
  value,
  enabled,
  locked,
  onEnabled,
  onValue,
  testId,
}: {
  label: string;
  value: string;
  enabled: boolean;
  locked: boolean;
  onEnabled: (next: boolean) => void;
  onValue: (next: string) => void;
  testId: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <span className="min-w-0 flex-1 text-[var(--text-sm)] text-[var(--text)]">{label}</span>
      <Switch value={enabled} onChange={onEnabled} label={label} disabled={locked} />
      <input
        aria-label={label}
        data-testid={`${testId}-input`}
        inputMode="decimal"
        disabled={!enabled || locked}
        value={value}
        onChange={(event) => onValue(event.target.value.replace(/[^\d.]/g, ""))}
        className="tabular-nums h-11 w-24 rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-2 text-right font-bold disabled:opacity-50"
      />
    </div>
  );
}

/**
 * Legacy Aviator's Auto Play panel: a fixed number of rounds with at least one
 * stop condition. Money is handled by the parent through server acks; this
 * component only validates that the player's thresholds are well-formed money
 * strings before handing them over.
 */
export function AutoPlayControls({
  config,
  onChange,
  remaining,
  onStart,
  onStop,
  disabled,
  starting,
}: {
  config: AutoPlayConfig;
  onChange: (next: AutoPlayConfig) => void;
  remaining: number | null;
  onStart: () => void;
  onStop: () => void;
  disabled?: boolean;
  starting?: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const active = remaining !== null;
  const locked = active || starting === true;

  function start() {
    const thresholds = [
      ["a cash decrease", config.stopOnLoss],
      ["a cash increase", config.stopOnGain],
      ["a single win", config.stopOnSingleWin],
    ] as const;
    if (!Number.isInteger(config.rounds) || config.rounds < 1 || config.rounds > 100) {
      setError("Choose between 1 and 100 rounds.");
      return;
    }
    const set = thresholds.filter(([, value]) => value !== null);
    if (set.length === 0) {
      setError("Set at least one stop condition before starting Auto Play.");
      return;
    }
    for (const [label, value] of set) {
      if (!value || !checkMoney(value).ok) {
        setError(`${label} must be a positive amount with at most 8 decimals.`);
        return;
      }
    }
    setError(null);
    onStart();
  }

  return (
    <Card className="flex flex-col gap-3 p-4" data-testid="autoplay-panel">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-[var(--accent)]">Repeat a stake</p>
          <h2 className="font-display text-[var(--text-base)] font-extrabold">Auto Play</h2>
        </div>
        {active ? <BadgeRemain remaining={remaining} /> : null}
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Auto play rounds">
        {[10, 20, 50, 100].map((rounds) => (
          <Chip
            key={rounds}
            active={config.rounds === rounds}
            aria-disabled={locked || disabled}
            className={locked || disabled ? "cursor-not-allowed opacity-50" : ""}
            onClick={() => {
              if (!locked && !disabled) onChange({ ...config, rounds });
            }}
            data-testid={`autoplay-rounds-${rounds}`}
          >
            {rounds} rounds
          </Chip>
        ))}
      </div>

      <StopField
        label="Stop if cash decreases by"
        value={config.stopOnLoss ?? ""}
        enabled={config.stopOnLoss !== null}
        locked={locked}
        onEnabled={(enabled) => onChange({ ...config, stopOnLoss: enabled ? config.stopOnLoss ?? "10" : null })}
        onValue={(value) => onChange({ ...config, stopOnLoss: value })}
        testId="autoplay-stop-loss"
      />
      <StopField
        label="Stop if cash increases by"
        value={config.stopOnGain ?? ""}
        enabled={config.stopOnGain !== null}
        locked={locked}
        onEnabled={(enabled) => onChange({ ...config, stopOnGain: enabled ? config.stopOnGain ?? "50" : null })}
        onValue={(value) => onChange({ ...config, stopOnGain: value })}
        testId="autoplay-stop-gain"
      />
      <StopField
        label="Stop if single win exceeds"
        value={config.stopOnSingleWin ?? ""}
        enabled={config.stopOnSingleWin !== null}
        locked={locked}
        onEnabled={(enabled) =>
          onChange({ ...config, stopOnSingleWin: enabled ? config.stopOnSingleWin ?? "100" : null })
        }
        onValue={(value) => onChange({ ...config, stopOnSingleWin: value })}
        testId="autoplay-stop-win"
      />

      {error ? (
        <p role="alert" data-testid="autoplay-error" className="text-[var(--text-sm)] font-semibold text-[var(--danger)]">
          {error}
        </p>
      ) : null}

      {active ? (
        <Button variant="warning" fullWidth onClick={onStop} data-testid="autoplay-stop">
          Stop Auto Play
        </Button>
      ) : (
        <Button fullWidth disabled={disabled || starting} onClick={start} data-testid="autoplay-start">
          Start Auto Play
        </Button>
      )}
    </Card>
  );
}

function BadgeRemain({ remaining }: { remaining: number }) {
  return (
    <span
      data-testid="autoplay-remaining"
      className="rounded-[var(--radius-chip)] border border-[var(--border)] bg-[var(--surface-2)] px-3 py-1 text-[var(--text-sm)] font-bold tabular-nums"
    >
      {remaining} left
    </span>
  );
}

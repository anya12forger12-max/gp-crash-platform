import { AmountInput, Badge, Button, Card, Chip, Switch } from "@gp/ui";
import { t } from "../../../i18n/index.js";
import type { UiPhase } from "../prompt4.js";

export interface OpenBet {
  betId: string;
  amount: string;
  roundId: string;
}

/** All state owned by one of the two independent bet panels. */
export interface BetPanelState {
  amount: string;
  autoCashout: boolean;
  autoAt: string;
  autoTab: boolean;
  openBet: OpenBet | null;
  queued: boolean;
  placing: boolean;
  cancelling: boolean;
  error: string | null;
}

export function newBetPanelState(amount = "10"): BetPanelState {
  return {
    amount,
    autoCashout: false,
    autoAt: "2.00",
    autoTab: false,
    openBet: null,
    queued: false,
    placing: false,
    cancelling: false,
    error: null,
  };
}

/**
 * Prompt 4 §7 — one self-contained card. Two instances give the reference
 * "double bet" surface; each call still goes through the same acked betting
 * API, so a second panel never becomes a second source of money.
 *
 * The primary panel keeps the original un-suffixed `data-testid`s so the
 * existing betting regression suite stays meaningful.
 */
export function BetPanel({
  index,
  panel,
  phase,
  multiplier,
  connected,
  onPatch,
  onPlace,
  onCancel,
  onCashout,
  onToggleQueue,
}: {
  index: 0 | 1;
  panel: BetPanelState;
  phase: UiPhase;
  multiplier: number;
  connected: boolean;
  onPatch: (patch: Partial<BetPanelState>) => void;
  onPlace: () => void;
  onCancel: () => void;
  onCashout: () => void;
  onToggleQueue: () => void;
}) {
  const id = (name: string) => (index === 0 ? name : `${name}-2`);
  const label = index === 0 ? t("prompt4.panelOne") : t("prompt4.panelTwo");
  const inBetting = phase === "WAITING" || phase === "BETTING";
  const flying = phase === "FLYING";
  const canQueue = flying && !panel.openBet && !panel.queued && connected && !panel.placing;
  const canPlace = inBetting && !panel.openBet && connected && !panel.placing;
  const cashoutInputLabel = index === 0 ? t("prompt4.autoCashout") : t("prompt4.autoCashoutTwo");

  function autoTarget(value: string): boolean {
    const n = Number(value);
    return Number.isFinite(n) && (value === "" || (n >= 1.01 && n <= 1000));
  }

  return (
    <Card className="flex flex-col gap-3 p-4 shadow-md" data-testid={id("bet-panel")}>
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-[var(--accent)]">
            {label}
          </p>
          <h2 className="font-display text-[var(--text-lg)] font-extrabold">{t("prompt4.placeStake")}</h2>
        </div>
        {panel.openBet ? (
          <Badge tone="success">🎉 {t("prompt4.stakePlaced")}: {panel.openBet.amount}</Badge>
        ) : null}
      </div>

      <div className="flex gap-2" role="tablist" aria-label={`${label} ${t("prompt4.mode")}`}>
        <Chip active={!panel.autoTab} onClick={() => onPatch({ autoTab: false })} className="flex-1">
          {t("prompt4.tabBet")}
        </Chip>
        <Chip active={panel.autoTab} onClick={() => onPatch({ autoTab: true })} className="flex-1">
          {t("prompt4.tabAuto")}
        </Chip>
      </div>

      {panel.autoTab ? (
        <div className="flex flex-col gap-2" data-testid={id("auto-settings")}>
          <div className="flex items-center justify-between">
            <span className="text-[var(--text-sm)] font-semibold">{t("prompt4.autoCashout")}</span>
            <Switch
              value={panel.autoCashout}
              onChange={(next) => onPatch({ autoCashout: next })}
              label={`${label} ${t("prompt4.autoCashout")}`}
            />
          </div>
          {panel.autoCashout ? (
            <div className="flex items-center gap-2">
              <input
                inputMode="decimal"
                value={panel.autoAt}
                aria-label={cashoutInputLabel}
                data-testid={id("auto-cashout-input")}
                onChange={(event) => {
                  const next = event.target.value.replace(/[^\d.]/g, "");
                  if (autoTarget(next)) onPatch({ autoAt: next });
                }}
                className="tabular-nums h-11 flex-1 rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-3 text-[var(--text-base)] font-bold outline-none focus:ring-2 focus:ring-[var(--primary)]"
              />
              <span className="text-[var(--text-sm)] text-[var(--text-muted)]">×</span>
            </div>
          ) : null}
          <p className="rounded-[var(--radius-input)] bg-[var(--surface-2)] p-2 text-[var(--text-xs)] text-[var(--text-muted)]">
            {t("prompt4.autoNote")}
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-4 gap-2" aria-label={t("prompt4.quickAmounts")}>
            {["10", "50", "100", "500"].map((quick) => (
              <Chip key={quick} onClick={() => onPatch({ amount: quick })} className="tabular-nums">
                {quick}
              </Chip>
            ))}
          </div>
          <AmountInput
            value={panel.amount}
            onChange={(next) => onPatch({ amount: next })}
            min="1"
            max="100000"
            label={index === 0 ? t("prompt4.stake") : t("prompt4.secondWager")}
          />
        </>
      )}

      {panel.error ? (
        <p
          role="alert"
          data-testid={id("bet-error")}
          className="animate-pop-in rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--danger)_14%,transparent)] p-3 text-[var(--text-sm)] font-semibold text-[var(--danger)]"
        >
          {panel.error}
        </p>
      ) : null}

      {panel.openBet ? (
        inBetting ? (
          <Button
            variant="warning"
            size="lg"
            fullWidth
            loading={panel.cancelling}
            disabled={!connected}
            onClick={onCancel}
            data-testid={id("cancel-bet")}
          >
            {t("actions.cancel")}
          </Button>
        ) : (
          <Button
            variant="success"
            size="lg"
            fullWidth
            disabled={!connected || phase === "CRASHED" || phase === "SETTLING" || phase === "RECONNECTING"}
            onClick={onCashout}
            data-testid={id("cash-out")}
          >
            💰 {t("actions.cashOut")} {flying ? `@ ${multiplier.toFixed(2)}×` : ""}
          </Button>
        )
      ) : flying && panel.queued ? (
        <Button
          variant="warning"
          size="lg"
          fullWidth
          onClick={onToggleQueue}
          data-testid={id("cancel-queued")}
        >
          {t("prompt4.queuedCancel")}
        </Button>
      ) : flying ? (
        <Button
          variant="primary"
          size="lg"
          fullWidth
          disabled={!canQueue}
          loading={panel.placing}
          onClick={onToggleQueue}
          data-testid={id("place-bet")}
        >
          {t("prompt4.betNextRound")}
        </Button>
      ) : inBetting ? (
        <Button
          variant="primary"
          size="lg"
          fullWidth
          disabled={!canPlace}
          loading={panel.placing}
          onClick={onPlace}
          data-testid={id("place-bet")}
        >
          🚀 {t("prompt4.bet")} {panel.amount}
        </Button>
      ) : (
        <Button fullWidth disabled size="lg" data-testid={id("place-bet")}>
          ⏳ {t("prompt4.waitRound")}
        </Button>
      )}
    </Card>
  );
}

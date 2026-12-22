import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { AmountInput, Badge, Button, Card, Money, SectionTitle } from "@gp/ui";

import { ApiError, endpoints, type InstantBetResult } from "../../api/client.js";
import { newIdempotencyKey } from "../../realtime/socket.js";
import { balanceUpdated, type AppDispatch, type RootState } from "../../app/store.js";
import { GameGuide } from "../crash/game-guide.js";
import { EnvironmentBackground } from "../../components/spatial/index.js";
import { MotionFeedback } from "../../motion/index.js";

/**
 * Reel Slots: the player room for the casino engine built on the game-engine
 * seam, alongside crash and roulette.
 *
 * The backend settled slot bets and listed the game, but no client could place
 * one: `/v1/games/instant/slot/bets` had no caller and the lobby had no entry
 * point. This screen is the whole round, which is what an instant game actually
 * is — one request debits the stake, spins the reels, settles and credits a
 * win, so there is no socket, no ticker and no cash-out control to build.
 * Rendering one would invite players to wait for a window that does not exist.
 *
 * The drawn symbols come from the service's `outcome.detail`, not from
 * re-deriving them here: the server is authoritative, and a client that computed
 * its own result would be able to disagree with the ledger.
 */

const SYMBOLS = ["💀", "🍒", "🍋", "🍊", "🍇", "🔔", "⭐", "7️⃣"];

const SYMBOL_LABELS: Record<number, string> = {
  0: "skull",
  1: "cherry",
  2: "lemon",
  3: "orange",
  4: "grape",
  5: "bell",
  6: "star",
  7: "seven",
};

/** Server refusals say why; the client should not flatten them into "failed". */
function refusalMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return err instanceof Error ? err.message : "the spin could not be placed";
}

export function SlotScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const user = useSelector((s: RootState) => s.session.user);
  const currency = useSelector((s: RootState) => s.session.currency);
  const online = useSelector((s: RootState) => s.session.online);

  const [amount, setAmount] = useState("10");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<InstantBetResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);

  const amountValid = useMemo(() => {
    const n = Number(amount);
    return Number.isFinite(n) && n > 0;
  }, [amount]);

  const drawn = result?.outcome.detail?.symbols as number[] | null;

  async function spin(): Promise<void> {
    if (!amountValid) {
      setError("Enter a stake greater than zero.");
      return;
    }
    if (!user?.id) {
      setError("Your session is not ready yet; sign in again.");
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await endpoints.placeInstantBet("slot", {
        userId: user.id,
        amount,
        idempotencyKey: newIdempotencyKey(),
      });
      setResult(res);
      // mirror the wallet the service just wrote, rather than decrementing locally:
      // a win is a credit, and the ledger is the only authority for the balance
      if (res.balance) dispatch(balanceUpdated(res.balance));
    } catch (err) {
      setError(refusalMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const multiplier = result?.outcome.multiplier ?? "1";
  const payout = result?.outcome.payout ?? "0";
  const status = result?.outcome.status ?? null;

  return (
    <section className="game-stage relative isolate mx-auto w-full max-w-2xl p-4" aria-labelledby="slot-heading">
      <EnvironmentBackground scene="slots" className="game-stage__environment" />
      <div className="relative z-10">
      <div className="flex items-baseline justify-between gap-2">
        <h1 id="slot-heading" className="text-xl font-bold text-[var(--text-2xl)]">
          Reel Slots
        </h1>
        <div className="flex items-center gap-2">
          <Link to="/fairness" className="game-fairness-link text-[var(--text-sm)] font-semibold text-[var(--primary)]">
            Provably fair
          </Link>
          <button
            type="button"
            onClick={() => setGuideOpen(true)}
            aria-label="How to play Reel Slots"
            data-testid="game-guide-open"
            className="glass min-h-11 min-w-11 rounded-[var(--radius-chip)] px-3 text-[var(--text-xs)] font-bold text-[var(--text)] transition-colors hover:border-[var(--primary)]"
          >
            ? Rules
          </button>
        </div>
      </div>
      <p className="mt-2 text-sm text-[var(--text-muted)]">
        Set your stake and spin. Three reels, each stopping on a random symbol —
        matching symbols across all three reels pay out according to the paytable.
        The result is drawn from the same committed seed the fairness page
        verifies — one spin settles the round.
      </p>

      {error ? (
        <p role="alert" className="mt-3 text-sm text-[var(--danger)]">
          {error}
        </p>
      ) : null}

      <Card className="mt-4 p-3">
        <SectionTitle>Reels</SectionTitle>
        <div className="mt-4 flex items-center justify-center gap-2">
          {[0, 1, 2].map((reel) => (
            <div
              key={reel}
              className="flex flex-col items-center gap-1"
              data-testid={`reel-${reel}`}
            >
              {drawn ? (
                <div
                  className="flex h-16 w-16 items-center justify-center rounded-[var(--radius-card)] border border-[var(--border)] text-3xl font-bold"
                  style={{
                    background:
                      drawn[reel] === 7
                        ? "var(--surface-2)"
                        : "color-mix(in_srgb, var(--primary) 10%, var(--surface-2))",
                  }}
                >
                  {drawn?.[reel] != null ? SYMBOLS[drawn[reel]!] : "❓"}
                </div>
              ) : (
                <div className="flex h-16 w-16 items-center justify-center rounded-[var(--radius-card)] border border-[var(--border)] text-3xl font-bold bg-[var(--surface-2)]">
                  ❓
                </div>
              )}
              <span className="mt-1 text-[var(--text-xs)] text-[var(--text-muted)]">
                {drawn?.[reel] != null ? SYMBOL_LABELS[drawn[reel]!] : "—"}
              </span>
            </div>
          ))}
        </div>
      </Card>

      <Card className="mt-3 p-3">
        <AmountInput value={amount} onChange={setAmount} min="1" currency={currency} disabled={busy} />
        <p className="mt-2 text-sm text-[var(--text-muted)]" data-testid="stake">
          Stake {amount} {currency}
        </p>
        <Button
          className="mt-2 w-full"
          onClick={() => void spin()}
          loading={busy}
          disabled={!amountValid || !online}
          data-testid="spin"
        >
          {busy ? "Spinning…" : "Spin"}
        </Button>
        {!online ? (
          <p className="mt-2 text-xs text-[var(--text-muted)]">
            You are offline. A spin needs the server, because the server draws the reels.
          </p>
        ) : null}
      </Card>

      {result ? (
        <MotionFeedback state={JSON.stringify(result)} role="status" ariaLive="polite">
        <Card className="mt-3 p-3" data-testid="result">
          <SectionTitle
            action={
              <Badge tone={status === "won" ? "success" : "neutral"}>
                {status === "won" ? "You won" : "No win"}
              </Badge>
            }
          >
            Result
          </SectionTitle>
          <div className="mt-2 flex items-center gap-3">
            <span
              className="grid h-10 w-10 place-items-center rounded-full text-sm font-bold text-white"
              style={{
                background:
                  drawn?.[0] === 7
                    ? "var(--surface-2)"
                    : drawn?.[0] === 0
                      ? "var(--danger)"
                      : "color-mix(in_srgb, var(--primary) 10%, var(--surface-2))",
              }}
              data-testid="first-symbol"
            >
              {drawn?.[0] != null ? SYMBOLS[drawn[0]] : "?"}
            </span>
            <div className="text-sm">
              <p className="font-semibold">{drawn != null ? "Three reels spun" : "Spin"}</p>
              <p className="text-[var(--text-muted)]">
                {status === "won" ? (
                  <>
                    Paid <Money value={payout} currency={currency} /> at{" "}
                    {Number(multiplier).toFixed(2)}×
                  </>
                ) : (
                  <>Stake lost — the reels didn’t line up.</>
                )}
              </p>
            </div>
          </div>
          {status === "won" && !result.payoutDelivered ? (
            <p role="alert" className="mt-2 text-sm text-[var(--danger)]">
              The win was recorded but the payout did not reach your wallet yet. It is logged for
              reconciliation — contact support if the balance does not update.
            </p>
          ) : null}
        </Card>
        </MotionFeedback>
      ) : null}
      <GameGuide
        open={guideOpen}
        onClose={() => setGuideOpen(false)}
        eyebrow="Reel Slots"
        title="How to play Reel Slots"
        howToPlay={[
          "Set your stake, then spin. One request draws three server-side reels and settles the result.",
          "The reels shown are the symbols the service reported, not symbols calculated in your browser.",
          "The result panel shows the server's status, multiplier and payout; a recorded win that has not reached your wallet is flagged for reconciliation.",
        ]}
        rules={[
          "There is no timer and no cash-out: a spin is one complete round.",
          "The server draws and settles each spin; your device only displays the result.",
          "Each spin uses a committed seed and nonce, so it can be checked from the fairness page.",
          "An unmatched spin loses the stake; a recorded payout is only confirmed when the wallet reflects it.",
          "Play responsibly: limits, cooling-off and self-exclusion are under Play Responsibly. 18+ only.",
        ]}
        footer={
          <p className="rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] p-3 text-[var(--text-muted)]">
            Need the math? Open <strong>Provably Fair</strong> from the header link to verify the
            committed seed, client seed and nonce.
          </p>
        }
      />
      </div>
    </section>
  );
}

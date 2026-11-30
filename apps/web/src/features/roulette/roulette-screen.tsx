import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { AmountInput, Badge, Button, Card, Money, SectionTitle } from "@gp/ui";

import {
  ApiError,
  endpoints,
  type InstantBetResult,
  type RouletteBetKind,
  type RouletteWager,
} from "../../api/client.js";
import { newIdempotencyKey } from "../../realtime/socket.js";
import { balanceUpdated, type AppDispatch, type RootState } from "../../app/store.js";
import { GameGuide } from "../crash/game-guide.js";
import { EnvironmentBackground } from "../../components/spatial/index.js";
import { MotionFeedback } from "../../motion/index.js";

/**
 * Roulette: the player room for the casino engine built on the game-engine seam.
 *
 * The backend settled roulette bets and listed the game, but no client could
 * place one: `/v1/games/instant/roulette/bets` had no caller and the lobby had no
 * entry point. This screen is the whole round, which is what an instant game
 * actually is -- one request debits the stake, draws the number, settles and
 * credits a win, so there is no socket, no ticker and no cash-out control to
 * build. Rendering one would invite players to wait for a window that does not
 * exist.
 *
 * The drawn number comes from the service's `outcome.detail`, not from
 * re-deriving it here: the server is authoritative, and a client that computed
 * its own number would be able to disagree with the ledger.
 */

const RED_NUMBERS = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);

const zero = [0];
const first = Array.from({ length: 12 }, (_, i) => i + 1);
const second = Array.from({ length: 12 }, (_, i) => i + 13);
const third = Array.from({ length: 12 }, (_, i) => i + 25);

interface OutsideBet {
  kind: RouletteBetKind;
  label: string;
  number?: number;
}

const OUTSIDE_BETS: OutsideBet[] = [
  { kind: "red", label: "Red" },
  { kind: "black", label: "Black" },
  { kind: "odd", label: "Odd" },
  { kind: "even", label: "Even" },
  { kind: "low", label: "1–18" },
  { kind: "high", label: "19–36" },
  { kind: "dozen", label: "1st 12", number: 1 },
  { kind: "dozen", label: "2nd 12", number: 2 },
  { kind: "dozen", label: "3rd 12", number: 3 },
  { kind: "column", label: "Col 1", number: 1 },
  { kind: "column", label: "Col 2", number: 2 },
  { kind: "column", label: "Col 3", number: 3 },
];

function wagerKey(w: RouletteWager): string {
  return `${w.kind}:${w.number ?? ""}`;
}

function describeWager(w: RouletteWager): string {
  switch (w.kind) {
    case "straight":
      return `Straight ${w.number}`;
    case "dozen":
      return `${w.number === 1 ? "1st" : w.number === 2 ? "2nd" : "3rd"} dozen`;
    case "column":
      return `Column ${w.number}`;
    default:
      return w.kind.charAt(0).toUpperCase() + w.kind.slice(1);
  }
}

/** Server refusals say why; the client should not flatten them into "failed". */
function refusalMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return err instanceof Error ? err.message : "the spin could not be placed";
}

export function RouletteScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const user = useSelector((s: RootState) => s.session.user);
  const currency = useSelector((s: RootState) => s.session.currency);
  const online = useSelector((s: RootState) => s.session.online);

  const [amount, setAmount] = useState("10");
  const [wager, setWager] = useState<RouletteWager | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<InstantBetResult | null>(null);
  // the wager that produced `result`, kept separately so changing the selection
  // after a spin cannot relabel the result that is on screen
  const [resultWager, setResultWager] = useState<RouletteWager | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);

  const amountValid = useMemo(() => {
    const n = Number(amount);
    return Number.isFinite(n) && n > 0;
  }, [amount]);

  const drawn = typeof result?.outcome.detail?.outcome === "number" ? result.outcome.detail.outcome : null;

  const colourOf = (n: number): "green" | "red" | "black" =>
    n === 0 ? "green" : RED_NUMBERS.has(n) ? "red" : "black";

  async function spin(): Promise<void> {
    if (!wager) {
      setError("Pick a number or an outside bet first.");
      return;
    }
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
    setResultWager(wager);
    try {
      const res = await endpoints.placeInstantBet("roulette", {
        userId: user.id,
        amount,
        idempotencyKey: newIdempotencyKey(),
        bet: wager,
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

  return (
    <section className="game-stage relative isolate mx-auto w-full max-w-2xl p-4" aria-labelledby="roulette-heading">
      <EnvironmentBackground scene="roulette" className="game-stage__environment" />
      <div className="relative z-10">
      <div className="flex items-baseline justify-between gap-2">
        <h1 id="roulette-heading" className="text-xl font-bold text-[var(--text-2xl)]">
          Roulette
        </h1>
        <div className="flex items-center gap-2">
          <Link to="/fairness" className="game-fairness-link text-[var(--text-sm)] font-semibold text-[var(--primary)]">
            Provably fair
          </Link>
          <button
            type="button"
            onClick={() => setGuideOpen(true)}
            aria-label="How to play Roulette"
            data-testid="game-guide-open"
            className="glass min-h-11 min-w-11 rounded-[var(--radius-chip)] px-3 text-[var(--text-xs)] font-bold text-[var(--text)] transition-colors hover:border-[var(--primary)]"
          >
            ? Rules
          </button>
        </div>
      </div>
      <p className="mt-2 text-sm text-[var(--text-muted)]">
        Pick a bet, set a stake and spin. The number is drawn from the same committed seed the
        fairness screen verifies — one request settles the round.
      </p>

      {error ? (
        <p role="alert" className="mt-3 text-sm text-[var(--danger)]">
          {error}
        </p>
      ) : null}

      <Card className="mt-4 p-3">
        <SectionTitle>Wheel</SectionTitle>
        <div className="roulette-board mt-3 overflow-x-auto pb-1">
          <div className="mx-auto flex min-w-[42rem] flex-col gap-2 sm:min-w-0">
            <div className="flex justify-center">
              {zero.map((n) => (
                <button
                  key={n}
                  type="button"
                  data-testid={`cell-${n}`}
                  aria-label={`Straight ${n}`}
                  aria-pressed={wager?.kind === "straight" && wager.number === n}
                  onClick={() => setWager({ kind: "straight", number: n })}
                  className="h-10 w-12 rounded-[var(--radius-input)] border text-sm font-bold text-white"
                  style={{
                    background: "var(--success)",
                    outline: wager?.kind === "straight" && wager.number === n ? "2px solid var(--primary)" : "none",
                  }}
                >
                  {n}
                </button>
              ))}
            </div>
            {[first, second, third].map((row, i) => (
              <div key={i} className="grid grid-cols-12 gap-1">
                {row.map((n) => {
                  const colour = colourOf(n);
                  const selected = wager?.kind === "straight" && wager.number === n;
                  return (
                    <button
                      key={n}
                      type="button"
                      data-testid={`cell-${n}`}
                      aria-label={`Straight ${n}`}
                      aria-pressed={selected}
                      onClick={() => setWager({ kind: "straight", number: n })}
                      className="h-9 min-w-0 rounded-[var(--radius-input)] border text-xs font-bold text-white"
                      style={{
                        background: colour === "red" ? "var(--danger)" : "#1a1a1a",
                        outline: selected ? "2px solid var(--primary)" : "none",
                      }}
                    >
                      {n}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>

        <div className="mt-3 grid grid-cols-3 gap-2">
          {OUTSIDE_BETS.map((b) => {
            const selected = wager?.kind === b.kind && (b.number === undefined || b.number === wager.number);
            return (
              <button
                key={wagerKey(b)}
                type="button"
                data-testid={`outside-${b.kind}-${b.number ?? ""}`}
                aria-pressed={selected}
                onClick={() => setWager({ kind: b.kind, ...(b.number !== undefined ? { number: b.number } : {}) })}
                className="min-h-[var(--tap-min)] rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-2 text-xs font-bold"
                style={{ outline: selected ? "2px solid var(--primary)" : "none" }}
              >
                {b.label}
              </button>
            );
          })}
        </div>
      </Card>

      <Card className="mt-3 p-3">
        <AmountInput value={amount} onChange={setAmount} min="1" currency={currency} disabled={busy} />
        <p className="mt-2 text-sm text-[var(--text-muted)]" data-testid="selected-wager">
          {wager ? `Bet: ${describeWager(wager)}` : "No bet selected"}
        </p>
        <Button
          className="mt-2 w-full"
          onClick={() => void spin()}
          loading={busy}
          disabled={!wager || !amountValid || !online}
          data-testid="spin"
        >
          {busy ? "Spinning…" : "Spin"}
        </Button>
        {!online ? (
          <p className="mt-2 text-xs text-[var(--text-muted)]">
            You are offline. A spin needs the server, because the server draws the number.
          </p>
        ) : null}
      </Card>

      {result ? (
        <MotionFeedback state={JSON.stringify(result)} role="status" ariaLive="polite">
        <Card className="mt-3 p-3" data-testid="result">
          <SectionTitle
            action={
              <Badge tone={result.outcome.status === "won" ? "success" : "neutral"}>
                {result.outcome.status === "won" ? "You won" : "No win"}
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
                  drawn === null
                    ? "var(--surface-2)"
                    : colourOf(drawn) === "green"
                      ? "var(--success)"
                      : colourOf(drawn) === "red"
                        ? "var(--danger)"
                        : "#1a1a1a",
              }}
              data-testid="drawn-number"
            >
              {drawn ?? "?"}
            </span>
            <div className="text-sm">
              <p className="font-semibold">{resultWager ? describeWager(resultWager) : "Bet"}</p>
              <p className="text-[var(--text-muted)]">
                {result.outcome.status === "won" ? (
                  <>
                    Paid <Money value={result.outcome.payout} currency={currency} /> at{" "}
                    {Number(result.outcome.multiplier).toFixed(2)}×
                  </>
                ) : (
                  <>Stake lost on {drawn ?? "the draw"}</>
                )}
              </p>
            </div>
          </div>
          {result.outcome.status === "won" && !result.payoutDelivered ? (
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
        eyebrow="Roulette"
        title="How to play Roulette"
        howToPlay={[
          "Pick a straight number (0–36) or an outside bet, set your stake, then spin.",
          "One request draws the number from the server's committed seed and settles the wager; there is no cash-out step.",
          "The result panel shows the drawn number, your wager and the server's payout status.",
        ]}
        rules={[
          "Straight bets pick one number; outside bets cover red/black, odd/even, 1–18/19–36, a dozen or a column.",
          "Zero is not covered by any outside bet, so 0 loses those wagers.",
          "Columns are interleaved: 1, 4, 7…; 2, 5, 8…; and 3, 6, 9… — not bands of twelve.",
          "The server commits to the draw and settles it; your device cannot change the number or the result.",
          "Only confirmed server results change your balance; a payout that has not reached the wallet is logged for reconciliation.",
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

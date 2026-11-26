import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { AmountInput, Badge, Button, Card, Money, SectionTitle } from "@gp/ui";
import { Layers3 } from "lucide-react";

import {
  ApiError,
  endpoints,
  isHiddenCard,
  type BlackjackCard,
  type BlackjackHand,
  type BlackjackOutcome,
} from "../../api/client.js";
import { newIdempotencyKey } from "../../realtime/socket.js";
import { balanceUpdated, type AppDispatch, type RootState } from "../../app/store.js";
import { ART, SceneBackdrop } from "../../components/visual-system.js";

/**
 * Blackjack: the first multi-step player room.
 *
 * Unlike roulette, one request is not the round. The deal debits the stake and
 * returns two cards each with the dealer's hole card hidden; the player then hits
 * or stands over separate requests, and only a stand (or a bust, or a natural)
 * settles. So this screen holds a hand id and renders whatever state the service
 * returns -- it never advances the hand itself, never reveals the hole card and
 * never converts a total into a payout. The service is authoritative for all
 * three, which is what makes a reconnect safe: reading the hand again is enough.
 *
 * The deal's idempotency key is kept until the hand exists, so a request that
 * times out after the wallet was debited can be retried without staking the
 * player twice. A new hand gets a new key.
 */

/** Server refusals say why; the client should not flatten them into "failed". */
function refusalMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return err instanceof Error ? err.message : "the hand could not be played";
}

function PlayingCard({ card, testId }: { card: BlackjackCard; testId: string }) {
  if (isHiddenCard(card)) {
    return (
      <div
        data-testid={testId}
        aria-label="face-down card"
        className="grid h-20 w-14 place-items-center rounded-xl border-2 border-[#985BFF]/30 text-2xl shadow-lg"
        style={{
          background: "linear-gradient(135deg, #1a1a2e, #0f0f1a)",
          boxShadow: "0 4px 20px rgba(152, 91, 255, 0.2), inset 0 0 20px rgba(152, 91, 255, 0.05)",
        }}
      >
        <Layers3 size={26} aria-hidden className="text-[var(--purple)]" />
      </div>
    );
  }
  const red = card.suit === "♥" || card.suit === "♦";
  return (
    <div
      data-testid={testId}
      className="flex h-20 w-14 flex-col items-center justify-center rounded-xl border-2 border-white/20 bg-white text-lg font-bold shadow-lg transition-transform hover:scale-105"
      style={{
        color: red ? "#FF3B5C" : "#07090D",
        boxShadow: "0 4px 20px rgba(0, 0, 0, 0.3)",
      }}
    >
      <span className="text-xl">{card.rank}</span>
      <span aria-hidden className="text-2xl">{card.suit}</span>
    </div>
  );
}

export function BlackjackScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const user = useSelector((s: RootState) => s.session.user);
  const currency = useSelector((s: RootState) => s.session.currency);
  const online = useSelector((s: RootState) => s.session.online);

  const [amount, setAmount] = useState("10");
  const [hand, setHand] = useState<BlackjackHand | null>(null);
  const [outcome, setOutcome] = useState<BlackjackOutcome | null>(null);
  const [balance, setBalance] = useState<string | null>(null);
  const [payoutDelivered, setPayoutDelivered] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // stable across a retry of the same deal; replaced only by "new hand"
  const [dealKey, setDealKey] = useState(() => newIdempotencyKey());

  const amountValid = useMemo(() => {
    const n = Number(amount);
    return Number.isFinite(n) && n > 0;
  }, [amount]);

  const live = hand?.status === "player_turn";
  const settled = hand?.status === "settled";
  const result = outcome?.status ?? hand?.result ?? null;
  const payout = outcome?.payout ?? hand?.payout ?? "0";
  const multiplier = outcome?.multiplier ?? hand?.multiplier ?? "0";

  async function deal(): Promise<void> {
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
    try {
      const res = await endpoints.dealBlackjack({
        userId: user.id,
        amount,
        idempotencyKey: dealKey,
      });
      setHand(res.hand);
      setOutcome(res.outcome ?? null);
      setPayoutDelivered(res.payoutDelivered ?? res.hand.payoutDelivered ?? true);
      if (res.balance) {
        setBalance(res.balance);
        dispatch(balanceUpdated(res.balance));
      }
    } catch (err) {
      // the key is intentionally not regenerated: if the debit landed but the
      // response was lost, the retry must replay the same hand, not deal another
      setError(refusalMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function act(action: "hit" | "stand"): Promise<void> {
    if (!hand) return;
    setBusy(true);
    setError(null);
    try {
      const res =
        action === "hit"
          ? await endpoints.blackjackHit(hand.id)
          : await endpoints.blackjackStand(hand.id);
      setHand(res.hand);
      if (res.outcome) setOutcome(res.outcome);
      setPayoutDelivered(res.payoutDelivered ?? res.hand.payoutDelivered ?? true);
      if (res.balance) {
        setBalance(res.balance);
        dispatch(balanceUpdated(res.balance));
      }
    } catch (err) {
      setError(refusalMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function newHand(): void {
    setHand(null);
    setOutcome(null);
    setBalance(null);
    setPayoutDelivered(true);
    setError(null);
    setDealKey(newIdempotencyKey());
  }

  return (
    <div className="relative min-h-screen overflow-hidden bg-[#07090D]">
      <SceneBackdrop artwork={ART.blackjack} scrim="strong" opacity={0.4} />

      {/* HUD Bar */}
      <header className="relative z-10 flex items-center justify-between gap-1 border-b border-white/10 bg-[#07090D]/80 px-2 py-3 backdrop-blur-xl sm:gap-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-1 sm:gap-3">
          <Link to="/" className="flex min-h-11 shrink-0 items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-[#929BAA] transition hover:text-white sm:px-3 sm:text-sm">
            ← Lobby
          </Link>
          <div className="h-4 w-px bg-white/10" />
          <h1 className="truncate font-display text-sm font-extrabold tracking-tight text-white sm:text-lg">BLACKJACK 2077</h1>
          <span className="rounded-full bg-[#985BFF]/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#985BFF]">Demo</span>
        </div>
        <div className="flex shrink-0 items-center gap-1 sm:gap-4">
          <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1.5 sm:gap-2 sm:px-3">
            <span className="hidden text-xs text-[#929BAA] sm:inline">Balance</span>
            <Money value={balance ?? "0"} currency={currency} size="sm" sign="none" className="font-bold text-[#D8B56A]" />
          </div>
          <Link to="/fairness" className="hidden text-xs text-[#929BAA] transition hover:text-[#00E5FF] sm:inline">Fair</Link>
        </div>
      </header>

      <main className="relative z-10 flex flex-col items-center gap-6 px-4 py-8">
        <section className="mx-auto w-full max-w-3xl" aria-labelledby="blackjack-heading">
          <h1 id="blackjack-heading" className="sr-only">Blackjack</h1>

      {error ? (
        <div className="w-full max-w-2xl rounded-xl border border-[#FF3B5C]/30 bg-[#FF3B5C]/10 p-3 text-sm text-[#FF3B5C]" role="alert">
          {error}
        </div>
      ) : null}

      {/* Table */}
      <Card className="mt-4 w-full max-w-2xl border-white/10 bg-[#10141C]/80 p-6 backdrop-blur-xl" data-testid="table">
        <div className="text-center">
          <SectionTitle action={live ? <Badge tone="info">Your turn</Badge> : null}>
            Dealer
          </SectionTitle>
        </div>
        <div className="mt-4 flex min-h-20 items-center justify-center gap-3" data-testid="dealer-cards">
          {hand ? (
            hand.dealerCards.map((card, i) => (
              <PlayingCard key={i} card={card} testId={`dealer-card-${i}`} />
            ))
          ) : (
            <span className="text-sm text-[#929BAA]">No cards dealt</span>
          )}
        </div>
        <p className="mt-3 text-center text-sm font-semibold text-white" data-testid="dealer-total">
          {hand ? `${settled ? "Dealer" : "Dealer shows"} ${hand.dealerTotal}` : "—"}
        </p>

        <div className="my-4 border-t border-white/10" />

        <div className="text-center">
          <SectionTitle>You</SectionTitle>
        </div>
        <div className="mt-4 flex min-h-20 items-center justify-center gap-3" data-testid="player-cards">
          {hand ? (
            hand.playerCards.map((card, i) => (
              <PlayingCard key={i} card={card} testId={`player-card-${i}`} />
            ))
          ) : (
            <span className="text-sm text-[#929BAA]">Place a stake to be dealt in</span>
          )}
        </div>
        <p className="mt-3 text-center text-sm font-semibold text-white" data-testid="player-total">
          {hand ? `You ${hand.playerTotal}${hand.playerSoft ? " soft" : ""}` : "—"}
        </p>

        {hand ? (
          <p className="mt-3 text-center text-xs text-[#929BAA]" data-testid="seed-hash">
            Shoe committed to {hand.serverSeedHash.slice(0, 16)}…
          </p>
        ) : null}
      </Card>

      {live ? (
        <Card className="mt-3 w-full max-w-2xl border-white/10 bg-[#10141C]/80 p-4 backdrop-blur-xl">
          <div className="flex gap-3">
            <Button
              className="flex-1"
              onClick={() => void act("hit")}
              loading={busy}
              disabled={!online}
              data-testid="hit"
              style={{ background: "linear-gradient(135deg, #985BFF, #397BFF)", boxShadow: "0 0 20px rgba(152, 91, 255, 0.2)" }}
            >
              Hit
            </Button>
            <Button
              className="flex-1"
              variant="ghost"
              onClick={() => void act("stand")}
              loading={busy}
              disabled={!online}
              data-testid="stand"
            >
              Stand
            </Button>
          </div>
          {!online ? (
            <p className="mt-2 text-xs text-[#929BAA]">
              You are offline. A hit needs the server, because the server holds the shoe.
            </p>
          ) : null}
        </Card>
      ) : (
        <Card className="mt-3 w-full max-w-2xl border-white/10 bg-[#10141C]/80 p-4 backdrop-blur-xl">
          <AmountInput
            value={amount}
            onChange={setAmount}
            min="1"
            currency={currency}
            disabled={busy || settled}
          />
          {settled ? (
            <Button className="mt-3 w-full" onClick={newHand} disabled={busy} data-testid="new-hand"
              style={{ background: "linear-gradient(135deg, #FF2DAA, #985BFF)", boxShadow: "0 0 20px rgba(255, 45, 170, 0.2)" }}
            >
              New hand
            </Button>
          ) : (
            <Button
              className="mt-3 w-full"
              onClick={() => void deal()}
              loading={busy}
              disabled={!amountValid || !online}
              data-testid="deal"
              style={{ background: "linear-gradient(135deg, #FF2DAA, #985BFF)", boxShadow: "0 0 20px rgba(255, 45, 170, 0.2)" }}
            >
              {busy ? "Dealing…" : "Deal"}
            </Button>
          )}
          {!online ? (
            <p className="mt-2 text-xs text-[#929BAA]">
              You are offline. A deal needs the server, because the server deals the shoe.
            </p>
          ) : null}
        </Card>
      )}

      {settled && result ? (
        <div
          className={`w-full max-w-2xl rounded-2xl border p-4 transition-all duration-500 ${
            result === "won"
              ? "border-[#22C55E]/30 bg-[#22C55E]/5 shadow-[0_0_40px_rgba(34,197,94,0.15)]"
              : result === "push"
                ? "border-[#D8B56A]/30 bg-[#D8B56A]/5"
                : "border-white/10 bg-[#10141C]/50"
          }`}
          data-testid="result"
        >
          <div className="flex items-center justify-between">
            <SectionTitle action={
              <Badge tone={result === "won" ? "success" : result === "push" ? "warning" : "neutral"}>
                {result === "won" ? "You won" : result === "push" ? "Push" : "Dealer wins"}
              </Badge>
            }>
              Result
            </SectionTitle>
          </div>
          <p className="mt-3 text-sm text-white">
            {result === "won" ? (
              <>
                Paid <Money value={payout} currency={currency} /> at{" "}
                <span className="font-bold text-[#22C55E]">{Number(multiplier).toFixed(2)}×</span>
              </>
            ) : result === "push" ? (
              <>Your <Money value={payout} currency={currency} /> stake was returned.</>
            ) : (
              <>Stake lost — the dealer had {hand?.dealerTotal ?? "the better hand"}.</>
            )}
          </p>
          {balance ? (
            <p className="mt-2 text-xs text-[#929BAA]">
              Balance <Money value={balance} currency={currency} />
            </p>
          ) : null}
          {(result === "won" || result === "push") && !payoutDelivered ? (
            <p role="alert" className="mt-2 text-sm text-[#FF3B5C]">
              The outcome was recorded but the payout did not reach your wallet yet. It is logged for
              reconciliation — contact support if the balance does not update.
            </p>
          ) : null}
        </div>
      ) : null}
        </section>
      </main>
    </div>
  );
}
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { AmountInput, Badge, Button, Card, Money, SectionTitle } from "@gp/ui";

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
import { GameGuide } from "../crash/game-guide.js";
import { EnvironmentBackground } from "../../components/spatial/index.js";
import { MotionFeedback } from "../../motion/index.js";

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
        className="grid h-16 w-11 place-items-center rounded-[var(--radius-input)] border border-[var(--border)] text-lg"
        style={{ background: "repeating-linear-gradient(45deg, var(--surface-2), var(--surface-2) 4px, var(--surface) 4px, var(--surface) 8px)" }}
      >
        🂠
      </div>
    );
  }
  const red = card.suit === "♥" || card.suit === "♦";
  return (
    <div
      data-testid={testId}
      className="flex h-16 w-11 flex-col items-center justify-center rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface)] text-sm font-bold"
      style={{ color: red ? "var(--danger)" : "var(--text)" }}
    >
      <span>{card.rank}</span>
      <span aria-hidden>{card.suit}</span>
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
  const [guideOpen, setGuideOpen] = useState(false);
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
    <section className="game-stage relative isolate mx-auto w-full max-w-2xl p-4" aria-labelledby="blackjack-heading">
      <EnvironmentBackground scene="blackjack" className="game-stage__environment" />
      <div className="relative z-10">
      <div className="flex items-baseline justify-between gap-2">
        <h1 id="blackjack-heading" className="text-xl font-bold text-[var(--text-2xl)]">
          Blackjack
        </h1>
        <div className="flex items-center gap-2">
          <Link to="/fairness" className="game-fairness-link text-[var(--text-sm)] font-semibold text-[var(--primary)]">
            Provably fair
          </Link>
          <button
            type="button"
            onClick={() => setGuideOpen(true)}
            aria-label="How to play Blackjack"
            data-testid="game-guide-open"
            className="glass min-h-11 min-w-11 rounded-[var(--radius-chip)] px-3 text-[var(--text-xs)] font-bold text-[var(--text)] transition-colors hover:border-[var(--primary)]"
          >
            ? Rules
          </button>
        </div>
      </div>
      <p className="mt-2 text-sm text-[var(--text-muted)]">
        Dealer stands on all 17s. A natural pays 3:2, a win pays 1:1, a tie returns your stake.
        No split, double or insurance. The shoe is committed before your first card is dealt.
      </p>

      {error ? (
        <p role="alert" className="mt-3 text-sm text-[var(--danger)]">
          {error}
        </p>
      ) : null}

      <Card className="mt-4 p-3" data-testid="table">
        <SectionTitle action={live ? <Badge tone="info">Your turn</Badge> : null}>
          Dealer
        </SectionTitle>
        <div className="mt-2 flex min-h-16 items-center gap-2" data-testid="dealer-cards">
          {hand ? (
            hand.dealerCards.map((card, i) => (
              <PlayingCard key={i} card={card} testId={`dealer-card-${i}`} />
            ))
          ) : (
            <span className="text-sm text-[var(--text-muted)]">No cards dealt</span>
          )}
        </div>
        <p className="mt-1 text-sm font-semibold" data-testid="dealer-total">
          {hand ? `${settled ? "Dealer" : "Dealer shows"} ${hand.dealerTotal}` : "—"}
        </p>

        <div className="my-3 border-t border-[var(--border)]" />

        <SectionTitle>You</SectionTitle>
        <div className="mt-2 flex min-h-16 items-center gap-2" data-testid="player-cards">
          {hand ? (
            hand.playerCards.map((card, i) => (
              <PlayingCard key={i} card={card} testId={`player-card-${i}`} />
            ))
          ) : (
            <span className="text-sm text-[var(--text-muted)]">Place a stake to be dealt in</span>
          )}
        </div>
        <p className="mt-1 text-sm font-semibold" data-testid="player-total">
          {hand ? `You ${hand.playerTotal}${hand.playerSoft ? " soft" : ""}` : "—"}
        </p>

        {hand ? (
          <p className="mt-2 text-xs text-[var(--text-muted)]" data-testid="seed-hash">
            Shoe committed to {hand.serverSeedHash.slice(0, 16)}…
          </p>
        ) : null}
      </Card>

      {live ? (
        <Card className="mt-3 p-3">
          <div className="flex gap-2">
            <Button
              className="flex-1"
              onClick={() => void act("hit")}
              loading={busy}
              disabled={!online}
              data-testid="hit"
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
            <p className="mt-2 text-xs text-[var(--text-muted)]">
              You are offline. A hit needs the server, because the server holds the shoe.
            </p>
          ) : null}
        </Card>
      ) : (
        <Card className="mt-3 p-3">
          <AmountInput
            value={amount}
            onChange={setAmount}
            min="1"
            currency={currency}
            disabled={busy || settled}
          />
          {settled ? (
            <Button className="mt-2 w-full" onClick={newHand} disabled={busy} data-testid="new-hand">
              New hand
            </Button>
          ) : (
            <Button
              className="mt-2 w-full"
              onClick={() => void deal()}
              loading={busy}
              disabled={!amountValid || !online}
              data-testid="deal"
            >
              {busy ? "Dealing…" : "Deal"}
            </Button>
          )}
          {!online ? (
            <p className="mt-2 text-xs text-[var(--text-muted)]">
              You are offline. A deal needs the server, because the server deals the shoe.
            </p>
          ) : null}
        </Card>
      )}

      {settled && result ? (
        <MotionFeedback state={`${result}:${payout}`} role="status" ariaLive="polite">
        <Card className="mt-3 p-3" data-testid="result">
          <SectionTitle
            action={
              <Badge tone={result === "won" ? "success" : result === "push" ? "warning" : "neutral"}>
                {result === "won" ? "You won" : result === "push" ? "Push" : "Dealer wins"}
              </Badge>
            }
          >
            Result
          </SectionTitle>
          <p className="mt-2 text-sm">
            {result === "won" ? (
              <>
                Paid <Money value={payout} currency={currency} /> at{" "}
                {Number(multiplier).toFixed(2)}×
              </>
            ) : result === "push" ? (
              <>Your <Money value={payout} currency={currency} /> stake was returned.</>
            ) : (
              <>Stake lost — the dealer had {hand?.dealerTotal ?? "the better hand"}.</>
            )}
          </p>
          {balance ? (
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              Balance <Money value={balance} currency={currency} />
            </p>
          ) : null}
          {(result === "won" || result === "push") && !payoutDelivered ? (
            <p role="alert" className="mt-2 text-sm text-[var(--danger)]">
              The outcome was recorded but the payout did not reach your wallet yet. It is logged for
              reconciliation — contact support if the balance does not update.
            </p>
          ) : null}
        </Card>
        </MotionFeedback>
      ) : null}
      <GameGuide
        open={guideOpen}
        onClose={() => setGuideOpen(false)}
        eyebrow="Blackjack"
        title="How to play Blackjack"
        howToPlay={[
          "Place a stake to be dealt two cards; the dealer is dealt two as well, with the hole card hidden.",
          "While it is your turn, choose Hit or Stand. The server holds the shoe and decides every card.",
          "A stand, bust or natural settles the hand; the result panel shows the outcome, payout and balance the server wrote.",
        ]}
        rules={[
          "The dealer stands on all 17s, including soft 17.",
          "A natural pays 3:2, a win pays 1:1 and equal totals push; the stake is returned.",
          "There is no split, double down, insurance or surrender in this room.",
          "The shoe is committed before the first card; the hole card stays hidden until the hand is settled.",
          "Only confirmed server results change your balance; a payout that has not reached the wallet is logged for reconciliation.",
          "Play responsibly: limits, cooling-off and self-exclusion are under Play Responsibly. 18+ only.",
        ]}
        footer={
          <p className="rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] p-3 text-[var(--text-muted)]">
            Need the math? Open <strong>Provably Fair</strong> from the header link to verify the
            committed shoe, client seed and nonce.
          </p>
        }
      />
      </div>
    </section>
  );
}

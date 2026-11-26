import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { AmountInput, Badge, Button, Money, SectionTitle } from "@gp/ui";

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
import { ART, PageFrame, PageIntro } from "../../components/visual-system.js";
import {
  GAME_ACCENT,
  GAME_ACTION_STYLE,
  GameNotice,
  GamePanel,
  GamePlayingCard,
  GameResultPanel,
} from "../../components/game-surface.js";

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
    return <GamePlayingCard rank="" suit="" hidden testId={testId} />;
  }
  return <GamePlayingCard rank={card.rank} suit={card.suit} testId={testId} />;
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
    <PageFrame>
      <PageIntro
        eyebrow="The table"
        title="Blackjack 2077"
        artwork={ART.blackjack}
        description="The shoe is committed before the first card. Hit or stand over separate server requests; the service owns the hand, the total and the settlement."
        actions={
          <Link to="/fairness" className="min-h-11 rounded-[var(--radius-chip)] border border-[var(--hairline)] bg-[var(--glass)] px-4 py-2 text-[var(--text-sm)] font-bold text-[var(--cyan)]">
            Provably fair
          </Link>
        }
      />

      <div className="mx-auto w-full max-w-3xl">
      {error ? <GameNotice className="w-full max-w-2xl">{error}</GameNotice> : null}

      {/* Table */}
      <GamePanel accent={GAME_ACCENT.blackjack} className="mt-4 w-full max-w-2xl p-6" data-testid="table">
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
            <span className="text-sm text-[var(--text-muted)]">No cards dealt</span>
          )}
        </div>
        <p className="mt-3 text-center text-sm font-semibold text-white" data-testid="dealer-total">
          {hand ? `${settled ? "Dealer" : "Dealer shows"} ${hand.dealerTotal}` : "—"}
        </p>

        <div className="my-4 border-t border-[var(--hairline)]" />

        <div className="text-center">
          <SectionTitle>You</SectionTitle>
        </div>
        <div className="mt-4 flex min-h-20 items-center justify-center gap-3" data-testid="player-cards">
          {hand ? (
            hand.playerCards.map((card, i) => (
              <PlayingCard key={i} card={card} testId={`player-card-${i}`} />
            ))
          ) : (
            <span className="text-sm text-[var(--text-muted)]">Place a stake to be dealt in</span>
          )}
        </div>
        <p className="mt-3 text-center text-sm font-semibold text-white" data-testid="player-total">
          {hand ? `You ${hand.playerTotal}${hand.playerSoft ? " soft" : ""}` : "—"}
        </p>

        {hand ? (
          <p className="mt-3 text-center text-xs text-[var(--text-muted)]" data-testid="seed-hash">
            Shoe committed to {hand.serverSeedHash.slice(0, 16)}…
          </p>
        ) : null}
      </GamePanel>

      {live ? (
        <GamePanel accent={GAME_ACCENT.blackjack} className="mt-3 w-full max-w-2xl p-4">
          <div className="flex gap-3">
            <Button
              className="flex-1"
              onClick={() => void act("hit")}
              loading={busy}
              disabled={!online}
              data-testid="hit"
              style={GAME_ACTION_STYLE}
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
        </GamePanel>
      ) : (
        <GamePanel accent={GAME_ACCENT.blackjack} className="mt-3 w-full max-w-2xl p-4">
          <AmountInput
            value={amount}
            onChange={setAmount}
            min="1"
            currency={currency}
            disabled={busy || settled}
          />
          {settled ? (
            <Button className="mt-3 w-full" onClick={newHand} disabled={busy} data-testid="new-hand"
              style={GAME_ACTION_STYLE}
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
              style={GAME_ACTION_STYLE}
            >
              {busy ? "Dealing…" : "Deal"}
            </Button>
          )}
          {!online ? (
            <p className="mt-2 text-xs text-[var(--text-muted)]">
              You are offline. A deal needs the server, because the server deals the shoe.
            </p>
          ) : null}
        </GamePanel>
      )}

      {settled && result ? (
        <GameResultPanel
          tone={result === "won" ? "success" : result === "push" ? "warning" : "neutral"}
          className="w-full max-w-2xl"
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
          <p className="mt-3 text-sm text-[var(--text)]">
            {result === "won" ? (
              <>
                Paid <Money value={payout} currency={currency} /> at{" "}
                <span className="font-bold text-[var(--success)]">{Number(multiplier).toFixed(2)}×</span>
              </>
            ) : result === "push" ? (
              <>Your <Money value={payout} currency={currency} /> stake was returned.</>
            ) : (
              <>Stake lost — the dealer had {hand?.dealerTotal ?? "the better hand"}.</>
            )}
          </p>
          {balance ? (
            <p className="mt-2 text-xs text-[var(--text-muted)]">
              Balance <Money value={balance} currency={currency} />
            </p>
          ) : null}
          {(result === "won" || result === "push") && !payoutDelivered ? (
            <p role="alert" className="mt-2 text-sm text-[var(--danger)]">
              The outcome was recorded but the payout did not reach your wallet yet. It is logged for
              reconciliation — contact support if the balance does not update.
            </p>
          ) : null}
        </GameResultPanel>
      ) : null}
      </div>
    </PageFrame>
  );
}
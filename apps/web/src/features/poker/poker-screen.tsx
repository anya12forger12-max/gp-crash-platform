import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { Badge, Button, Card, Money, SectionTitle } from "@gp/ui";

import {
  ApiError,
  endpoints,
  type PokerTableData,
} from "../../api/client.js";
import { balanceUpdated, type AppDispatch, type RootState } from "../../app/store.js";
import { GameGuide } from "../crash/game-guide.js";
import { EnvironmentBackground } from "../../components/spatial/index.js";
import { MotionFeedback } from "../../motion/index.js";

/**
 * Poker: the shared-table screen.
 *
 * Unlike blackjack, there is no hand id to hold -- the state belongs to the
 * table, not to this player. The screen reads the table, seats the player,
 * and then only ever *renders* the snapshot the service returns: the round,
 * the pot, whose turn it is and who won are computed server-side, and a seat's
 * hole cards arrive only in that seat's own view. Every button sends one
 * decision and re-reads the table; nothing here advances a round on its own.
 *
 * Money moves only through `post` (the installment is debited by the service
 * under a deterministic key, so a retried post cannot stake twice) and through
 * settlement, which the read route retries when a credit failed. That is why
 * there is no "claim winnings" button: `settled: false` is the service asking
 * for one more read, not a player action.
 */

/** Server refusals say why; the client should not flatten them into "failed". */
function refusalMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return err instanceof Error ? err.message : "the table could not be read";
}

/** Card index 0-51 is `rank * 4 + suit` (the service's own encoding). */
const RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
const SUITS = ["♠", "♥", "♦", "♣"];

function HoleCard({ index, testId }: { index: number; testId: string }) {
  const rank = RANKS[Math.floor(index / 4)] ?? "?";
  const suit = SUITS[index % 4] ?? "?";
  const red = suit === "♥" || suit === "♦";
  return (
    <div
      data-testid={testId}
      className="flex h-16 w-11 flex-col items-center justify-center rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface)] text-sm font-bold"
      style={{ color: red ? "var(--danger)" : "var(--text)" }}
    >
      <span>{rank}</span>
      <span aria-hidden>{suit}</span>
    </div>
  );
}

function BackCard({ testId }: { testId: string }) {
  return (
    <div
      data-testid={testId}
      aria-label="face-down card"
      className="grid h-16 w-11 place-items-center rounded-[var(--radius-input)] border border-[var(--border)] text-lg"
      style={{
        background:
          "repeating-linear-gradient(45deg, var(--surface-2), var(--surface-2) 4px, var(--surface) 4px, var(--surface) 8px)",
      }}
    >
      🂠
    </div>
  );
}

export function PokerScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const user = useSelector((s: RootState) => s.session.user);
  const currency = useSelector((s: RootState) => s.session.currency);
  const online = useSelector((s: RootState) => s.session.online);

  const [table, setTable] = useState<PokerTableData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);

  const apply = useCallback(
    (data: PokerTableData) => {
      setTable(data);
      if (data.balance) dispatch(balanceUpdated(data.balance));
    },
    [dispatch],
  );

  // The read creates the table on first sight and is also the settlement
  // retry, so one load covers both "show me the table" and "finish paying".
  useEffect(() => {
    let live = true;
    endpoints
      .pokerTable()
      .then((data) => {
        if (live) apply(data);
      })
      .catch((err) => {
        if (live) setError(refusalMessage(err));
      });
    return () => {
      live = false;
    };
  }, [apply]);

  const view = table?.view ?? null;
  const seats = view?.seats ?? [];
  const me = user ? seats.find((s) => s.userId === user.id) ?? null : null;
  const seated = me !== null;
  const myTurn = Boolean(view && user && view.status === "playing" && view.toAct === user.id);
  const handLive = view?.status === "playing" || view?.status === "showdown";
  // a deal is offered between hands only; the service refuses it anyway when
  // fewer than two live seats remain (NEED_MORE_SEATS)
  const canDeal = Boolean(view && seated && (view.status === "waiting" || view.status === "complete"));
  const waitingForPlayers = Boolean(view && view.status === "waiting" && seats.length < 2);

  async function send(run: () => Promise<PokerTableData>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      apply(await run());
    } catch (err) {
      setError(refusalMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const join = (): Promise<void> =>
    user ? send(() => endpoints.pokerJoin(user.id)) : Promise.resolve();
  const leave = (): Promise<void> =>
    user ? send(() => endpoints.pokerLeave(user.id)) : Promise.resolve();
  const deal = (): Promise<void> => send(() => endpoints.pokerDeal());
  const act = (action: "fold" | "post"): Promise<void> =>
    user ? send(() => endpoints.pokerAct(user.id, action)) : Promise.resolve();

  const roundLabel = view?.roundName ?? (view?.status === "waiting" ? "waiting" : "—");
  const resultWinner = view?.result?.[0] ?? null;
  const iWon = Boolean(resultWinner && user && resultWinner.userId === user.id);

  return (
    <section className="game-stage relative isolate mx-auto w-full max-w-2xl p-4" aria-labelledby="poker-heading">
      <EnvironmentBackground scene="poker" className="game-stage__environment" />
      <div className="relative z-10">
      <div className="flex items-baseline justify-between gap-2">
        <h1 id="poker-heading" className="text-xl font-bold text-[var(--text-2xl)]">
          Poker
        </h1>
        <div className="flex items-center gap-2">
          <Link to="/fairness" className="game-fairness-link text-[var(--text-sm)] font-semibold text-[var(--primary)]">
            Provably fair
          </Link>
          <button
            type="button"
            onClick={() => setGuideOpen(true)}
            aria-label="How to play Poker"
            data-testid="game-guide-open"
            className="glass min-h-11 min-w-11 rounded-[var(--radius-chip)] px-3 text-[var(--text-xs)] font-bold text-[var(--text)] transition-colors hover:border-[var(--primary)]"
          >
            ? Rules
          </button>
        </div>
      </div>
      <p className="mt-2 text-sm text-[var(--text-muted)]">
        2–6 players, one fixed installment per round, four rounds of fold-or-post. One seat left
        takes the pot; otherwise the river ends in a showdown. No raises and no all-in — the
        best five of seven takes it.
      </p>

      {error ? (
        <p role="alert" className="mt-3 text-sm text-[var(--danger)]">
          {error}
        </p>
      ) : null}

      <Card className="mt-4 p-3" data-testid="table">
        <SectionTitle
          action={
            view ? (
              <Badge tone={view.status === "playing" ? "info" : view.status === "waiting" ? "neutral" : "success"}>
                {view.status === "playing"
                  ? `Round ${roundLabel}`
                  : view.status === "waiting"
                    ? "Waiting"
                    : view.status === "showdown"
                      ? "Showdown"
                      : "Complete"}
              </Badge>
            ) : null
          }
        >
          Table
        </SectionTitle>

        <div className="mt-2 flex min-h-16 items-center gap-2" data-testid="community">
          {view && view.community.length > 0 ? (
            view.community.map((card, i) => <HoleCard key={i} index={card} testId={`community-card-${i}`} />)
          ) : (
            <span className="text-sm text-[var(--text-muted)]">No community cards yet</span>
          )}
        </div>

        <p className="mt-1 text-sm font-semibold" data-testid="pot">
          Pot {table ? <Money value={table.potAmount} currency={currency} /> : "—"}
          {view && view.potChips > 0 ? <span className="text-[var(--text-muted)]"> ({view.potChips} chips)</span> : null}
        </p>

        <div className="my-3 border-t border-[var(--border)]" />

        <SectionTitle>Seats</SectionTitle>
        <ul className="mt-2 space-y-2" data-testid="seats">
          {seats.length === 0 ? (
            <li className="text-sm text-[var(--text-muted)]">No players seated</li>
          ) : (
            seats.map((seat, i) => (
              <li
                key={seat.userId}
                data-testid={`seat-${i}`}
                className="flex items-center justify-between gap-2 rounded-[var(--radius-input)] border border-[var(--border)] p-2"
              >
                <span className="text-sm font-semibold">
                  {user && seat.userId === user.id ? "You" : `Seat ${i + 1}`}
                  {seat.folded ? <span className="ml-2 text-[var(--text-muted)]">(folded)</span> : null}
                  {view?.toAct === seat.userId ? (
                    <Badge tone="warning">
                      <span data-testid="to-act">to act</span>
                    </Badge>
                  ) : null}
                </span>
                <span className="flex gap-1">
                  {seat.holeCards ? (
                    seat.holeCards.map((card, j) => (
                      <HoleCard key={j} index={card} testId={`seat-${i}-card-${j}`} />
                    ))
                  ) : (
                    <BackCard testId={`seat-${i}-back`} />
                  )}
                </span>
                <span className="text-xs text-[var(--text-muted)]" data-testid={`seat-${i}-posts`}>
                  {seat.posts} posted
                </span>
              </li>
            ))
          )}
        </ul>

        {table ? (
          <p className="mt-2 text-xs text-[var(--text-muted)]" data-testid="installment">
            Installment <Money value={table.installment} currency={currency} /> per round · hand #
            {view?.handNo ?? 0}
          </p>
        ) : null}
      </Card>

      {/* Actions are the service's to grant: a turn is `toAct`, a deal needs a
          seat, and a hand in progress accepts no join or leave. */}
      {myTurn ? (
        <Card className="mt-3 p-3">
          <div className="flex gap-2">
            <Button
              className="flex-1"
              onClick={() => void act("post")}
              loading={busy}
              disabled={!online}
              data-testid="post"
            >
              Post
            </Button>
            <Button
              className="flex-1"
              variant="ghost"
              onClick={() => void act("fold")}
              loading={busy}
              disabled={!online}
              data-testid="fold"
            >
              Fold
            </Button>
          </div>
          {!online ? (
            <p className="mt-2 text-xs text-[var(--text-muted)]">
              You are offline. A decision needs the server, because the server holds the table.
            </p>
          ) : null}
        </Card>
      ) : seated && canDeal ? (
        <Card className="mt-3 p-3">
          {waitingForPlayers ? (
            <p className="text-sm text-[var(--text-muted)]" data-testid="waiting">
              One more player is needed before a hand can be dealt.
            </p>
          ) : null}
          <Button
            className="mt-1 w-full"
            onClick={() => void deal()}
            loading={busy}
            disabled={!online || waitingForPlayers}
            data-testid="deal"
          >
            {busy ? "Dealing…" : "Deal hand"}
          </Button>
          <Button
            className="mt-2 w-full"
            variant="ghost"
            onClick={() => void leave()}
            loading={busy}
            disabled={!online || handLive}
            data-testid="leave"
          >
            Leave table
          </Button>
        </Card>
      ) : seated ? (
        <Card className="mt-3 p-3">
          <p className="text-sm text-[var(--text-muted)]" data-testid="waiting-turn">
            Waiting for the table…
          </p>
        </Card>
      ) : (
        <Card className="mt-3 p-3">
          <Button
            className="w-full"
            onClick={() => void join()}
            loading={busy}
            disabled={!online || !user}
            data-testid="join"
          >
            Join table
          </Button>
        </Card>
      )}

      {view?.status === "complete" && view.result ? (
        <MotionFeedback state={JSON.stringify(view.result)} role="status" ariaLive="polite">
        <Card className="mt-3 p-3" data-testid="result">
          <SectionTitle
            action={
              <Badge tone={iWon ? "success" : "neutral"}>
                {iWon ? "You won" : "Hand over"}
              </Badge>
            }
          >
            Result
          </SectionTitle>
          <p className="mt-2 text-sm">
            {view.result.map((r, i) => (
              <span key={r.userId} data-testid={`result-${i}`}>
                {user && r.userId === user.id ? "You" : `Seat ${r.userId.slice(0, 4)}`} take{" "}
                {r.chips} chips
                {i < view.result!.length - 1 ? " · " : ""}
              </span>
            ))}
          </p>
          {!table?.settled ? (
            <p className="mt-2 text-xs text-[var(--text-muted)]" data-testid="settling">
              Paying out — the table settles on the next read.
            </p>
          ) : null}
        </Card>
        </MotionFeedback>
      ) : null}
      <GameGuide
        open={guideOpen}
        onClose={() => setGuideOpen(false)}
        eyebrow="Poker"
        title="How to play Poker"
        howToPlay={[
          "Join a seat, then deal a hand when the table is ready. Each player receives two private hole cards.",
          "When it is your turn, choose Post to add the fixed installment or Fold. There are no raises or all-in moves.",
          "The service runs the four rounds and settles the pot; the result panel shows who took it and whether the payout is still pending.",
        ]}
        rules={[
          "A table seats 2–6 players. Every round uses the same fixed installment and four rounds of fold-or-post.",
          "If every other seat folds, the last player takes the pot without a showdown.",
          "At showdown the best five of seven cards wins; exactly equal hands split the pot.",
          "Your hole cards are private to your seat and the server decides the community cards and the result.",
          "Settlement happens on the next table read; a payout that has not reached the wallet is logged for reconciliation.",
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

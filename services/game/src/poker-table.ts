import { evaluateHand, compareHands } from "./poker.js";

/**
 * Multiplayer poker table state, as a pure state machine.
 *
 * Everything about a poker *hand* that is not the ranking lives here: seats, the
 * order of action, who has posted, who has folded, which community cards are
 * visible yet, and who takes the pot. It is deliberately a pure module -- every
 * function takes a state and returns the next one, with no I/O, no clock and no
 * randomness of its own (the deck is passed in), so the whole multiplayer
 * contract can be tested by calling functions rather than by coordinating
 * sockets.
 *
 * **v1 rules, and why they are this simple.** One table of 2-6 seats. Four
 * decision rounds (pre-flop, flop, turn, river), in seat order, where a live
 * seat either *folds* or *posts* the next installment -- the same fixed amount
 * for everyone. There are **no raises and therefore no all-in**, which is the
 * load-bearing simplification: raises are what produce side pots, and a side pot
 * is where a poker implementation quietly pays the wrong amount. With a fixed
 * installment every surviving seat has contributed exactly the same number of
 * chips, so the pot has a single owner and the payout is one idempotent credit.
 * Betting variants are a later increment, not a hole in this design.
 *
 * **Chips, not money.** The state machine counts *installments*, never currency.
 * Every chip is worth the same fixed stake, so the money value of a pot is
 * `stake x chips` and is computed once, by the caller, with decimal arithmetic.
 * Nothing here can accumulate a rounding error, and no float ever touches it.
 *
 * **Privacy is a property of the view, not of the storage.** The state holds
 * every seat's hole cards and all five community cards, because it has to; what
 * leaves the service goes through {@link publicView}, which reveals a card only
 * to the seat that owns it, and reveals everyone's at showdown. That is the
 * same rule blackjack's hole card follows, applied per recipient.
 */

export const MIN_SEATS = 2;
export const MAX_SEATS = 6;

/** The four decision rounds, in order. Index is the round number. */
export const ROUNDS = ["pre_flop", "flop", "turn", "river"] as const;
export type PokerRound = (typeof ROUNDS)[number];

export type TableStatus = "waiting" | "playing" | "showdown" | "complete";
export type TableAction = "fold" | "post";

export type TableErrorCode =
  | "TABLE_FULL"
  | "ALREADY_SEATED"
  | "SEAT_NOT_FOUND"
  | "HAND_IN_PROGRESS"
  | "TABLE_NOT_EMPTY"
  | "NEED_MORE_SEATS"
  | "DECK_TOO_SHORT"
  | "NOT_YOUR_TURN"
  | "ALREADY_FOLDED"
  | "ALREADY_POSTED"
  | "HAND_NOT_PLAYING";

export class TableError extends Error {
  constructor(readonly code: TableErrorCode, message: string) {
    super(message);
    this.name = "TableError";
  }
}

export interface TableSeat {
  userId: string;
  /** Two cards for the whole hand; empty while the table is waiting. */
  holeCards: number[];
  folded: boolean;
  /** Installments posted this hand: 0 before the hand, up to 4 at the river. */
  posts: number;
}

/**
 * Who took how much, keyed by user.
 *
 * Deliberately **not** carrying a seat position: seats are an array, so a
 * `leave()` between the hand ending and the payout being credited would
 * renumber them under the result. The `userId` is the stable key and the only
 * one a payout may be addressed to.
 */
export interface HandResult {
  userId: string;
  /** Chips won, including their own stake back. */
  chips: number;
}

export interface TableState {
  /** Seats in action order; the array index *is* the seat number. */
  seats: TableSeat[];
  /** All five community cards. Only {@link visibleCommunity} may be shown. */
  community: number[];
  /** -1 while waiting; otherwise an index into ROUNDS. */
  round: number;
  /** Seat index owed the next action, or null when nobody is. */
  toAct: number | null;
  status: TableStatus;
  /** Incremented by each started hand, so a hand id can be derived from it. */
  handNo: number;
  /** Set once the hand stops: who took how many chips. */
  result: HandResult[] | null;
}

/** Community cards face-up for the current round: none, flop, turn, river. */
const REVEALED = [0, 3, 4, 5];

export function createTable(): TableState {
  return { seats: [], community: [], round: -1, toAct: null, status: "waiting", handNo: 0, result: null };
}

export function liveSeats(state: TableState): TableSeat[] {
  return state.seats.filter((s) => !s.folded);
}

export function liveIndexes(state: TableState): number[] {
  return state.seats.map((s, i) => (s.folded ? -1 : i)).filter((i) => i >= 0);
}

/** Total installments posted by every seat, folded ones included. */
export function potChips(state: TableState): number {
  return state.seats.reduce((sum, seat) => sum + seat.posts, 0);
}

/** How many of the five community cards are face-up right now. */
export function visibleCommunity(state: TableState): number[] {
  if (state.round < 0) return [];
  return state.community.slice(0, REVEALED[Math.min(state.round, REVEALED.length - 1)]!);
}

function seatOf(state: TableState, userId: string): number {
  const index = state.seats.findIndex((s) => s.userId === userId);
  if (index < 0) throw new TableError("SEAT_NOT_FOUND", `poker: ${userId} is not seated at this table`);
  return index;
}

/** The next live seat after `from`, wrapping; null when none is left. */
function nextLive(state: TableState, from: number): number | null {
  const n = state.seats.length;
  for (let step = 1; step <= n; step++) {
    const candidate = (from + step) % n;
    if (!state.seats[candidate]!.folded) return candidate;
  }
  return null;
}

/** The lowest-numbered live seat: who acts first in a fresh round. */
function firstLive(state: TableState): number | null {
  const index = state.seats.findIndex((s) => !s.folded);
  return index >= 0 ? index : null;
}

/** Seats that still owe this round's installment. */
function owesPost(state: TableState): number[] {
  return liveIndexes(state).filter((i) => state.seats[i]!.posts !== state.round + 1);
}

function clone(state: TableState): TableState {
  return {
    ...state,
    seats: state.seats.map((s) => ({ ...s, holeCards: [...s.holeCards] })),
    community: [...state.community],
    result: state.result ? state.result.map((r) => ({ ...r })) : null,
  };
}

/**
 * Seat a player.
 *
 * Joining is only refused while a hand is in progress: mid-hand a seat has
 * cards, a stake and a place in the action order, and admitting another player
 * to a running hand would change who has to act. The service should fold a
 * player who wants out of a live hand, then let them leave. Between hands --
 * including after a showdown, while the result is still on the table -- a join
 * is safe, because the next `startHand` deals every seat afresh.
 */
export function join(state: TableState, userId: string): TableState {
  if (state.status === "playing") {
    throw new TableError("HAND_IN_PROGRESS", "poker: cannot join while a hand is in progress");
  }
  if (state.seats.some((s) => s.userId === userId)) {
    throw new TableError("ALREADY_SEATED", "poker: that player is already seated");
  }
  if (state.seats.length >= MAX_SEATS) {
    throw new TableError("TABLE_FULL", `poker: the table is full (${MAX_SEATS} seats)`);
  }
  const next = clone(state);
  next.seats.push({ userId, holeCards: [], folded: false, posts: 0 });
  return next;
}

/**
 * Stand up. Only between hands -- a seat in a live hand has money in the pot,
 * and the service must fold them first.
 *
 * Safe even while a settled result is still on the table: the result is keyed
 * by `userId`, so splicing a seat out from under it changes nothing the payout
 * reads.
 */
export function leave(state: TableState, userId: string): TableState {
  if (state.status === "playing") {
    throw new TableError("HAND_IN_PROGRESS", "poker: fold first, then leave between hands");
  }
  const index = seatOf(state, userId);
  const next = clone(state);
  next.seats.splice(index, 1);
  return next;
}

/**
 * Deal a hand from a shoe the caller derived.
 *
 * The deck is an argument rather than something this module generates: fairness
 * is the caller's commitment (the same HMAC shoe crash, slot, blackjack and
 * poker share), and keeping it out is what lets a test deal a known hand.
 *
 * Hole cards are dealt round-robin -- one to each seat, then a second to each --
 * and the five community cards follow, face-down until their round.
 */
export function startHand(state: TableState, deck: number[]): TableState {
  if (state.status === "playing") {
    throw new TableError("HAND_IN_PROGRESS", "poker: a hand is already in progress");
  }
  if (state.seats.length < MIN_SEATS) {
    throw new TableError("NEED_MORE_SEATS", `poker: at least ${MIN_SEATS} seats are required`);
  }
  const needed = state.seats.length * 2 + 5;
  if (deck.length < needed) {
    throw new TableError("DECK_TOO_SHORT", `poker: a hand needs ${needed} cards, the shoe has ${deck.length}`);
  }
  if (new Set(deck.slice(0, needed)).size !== needed) {
    throw new TableError("DECK_TOO_SHORT", "poker: the shoe repeated a card inside the hand");
  }

  const next = clone(state);
  next.handNo = state.handNo + 1;
  next.seats = state.seats.map((seat) => ({ ...seat, holeCards: [], folded: false, posts: 0 }));
  for (let round = 0; round < 2; round++) {
    for (let seat = 0; seat < next.seats.length; seat++) {
      next.seats[seat]!.holeCards.push(deck[round * next.seats.length + seat]!);
    }
  }
  next.community = deck.slice(state.seats.length * 2, state.seats.length * 2 + 5);
  next.status = "playing";
  next.round = 0;
  next.toAct = firstLive(next);
  next.result = null;
  return next;
}

/** Resolve the hand: either one seat left standing, or a showdown. */
function settle(state: TableState): void {
  const live = liveIndexes(state);
  state.toAct = null;

  if (live.length <= 1) {
    // everyone else folded: the last seat standing takes the pot without a
    // showdown, exactly as in a real hand
    const chips = potChips(state);
    const winner = live[0];
    state.result =
      winner === undefined
        ? []
        : [{ userId: state.seats[winner]!.userId, chips }];
    state.status = "complete";
    return;
  }

  // showdown: best five of seven per surviving seat; identical hands split
  const ranked = live.map((index) => ({
    index,
    rank: evaluateHand([...state.seats[index]!.holeCards, ...state.community]),
  }));
  const best = ranked.reduce((top, entry) => (compareHands(entry.rank, top.rank) > 0 ? entry : top));
  const winners = ranked.filter((entry) => compareHands(entry.rank, best.rank) === 0);

  const chips = potChips(state);
  const share = Math.floor(chips / winners.length);
  // an indivisible remainder goes to the earliest seats, so the total paid out
  // still equals the pot exactly -- a chip that vanished here would be a player's
  // stake
  const remainder = chips - share * winners.length;
  state.result = winners.map((entry, i) => ({
    userId: state.seats[entry.index]!.userId,
    chips: share + (i < remainder ? 1 : 0),
  }));
  state.status = "showdown";
}

/**
 * Fold or post, for the seat whose turn it is.
 *
 * The whole hand is this function called repeatedly: a post advances the turn,
 * and when every live seat has posted the round the community cards come out;
 * a fold removes a seat from the order and, if it leaves only one, ends the hand.
 */
export function act(state: TableState, userId: string, action: TableAction): TableState {
  if (state.status !== "playing") {
    throw new TableError("HAND_NOT_PLAYING", "poker: there is no hand to act on");
  }
  const index = seatOf(state, userId);
  if (state.toAct !== index) {
    throw new TableError("NOT_YOUR_TURN", "poker: it is not this seat's turn to act");
  }

  const next = clone(state);
  const seat = next.seats[index]!;
  if (seat.folded) throw new TableError("ALREADY_FOLDED", "poker: this seat has already folded");

  if (action === "fold") {
    seat.folded = true;
  } else {
    // a seat that has posted every round up to this one holds `round` chips in
    // (0 before the ante round, 3 by the river); anything else means it has
    // either already posted here or was never in the earlier rounds
    if (seat.posts !== next.round) {
      throw new TableError("ALREADY_POSTED", "poker: this seat has already posted this round");
    }
    seat.posts += 1;
  }

  const live = liveIndexes(next);
  if (live.length <= 1) {
    // one seat standing ends the hand whatever the round, even mid-action
    settle(next);
    return next;
  }
  if (owesPost(next).length === 0) {
    // everyone still in has matched: the community cards come out, or, on the
    // river, the hand goes to showdown
    advanceRound(next);
    return next;
  }
  next.toAct = nextLive(next, index);
  return next;
}

function advanceRound(state: TableState): void {
  if (state.round >= ROUNDS.length - 1) {
    settle(state);
    return;
  }
  state.round += 1;
  state.toAct = firstLive(state);
}

/**
 * The hand as every other seat may see it.
 *
 * This is the only thing that leaves the service. Hole cards are shown to their
 * owner and to nobody else until the hand resolves; community cards are shown
 * up to the current round; folded seats stay visible (their cards stop mattering
 * only once they are out).
 */
export interface PublicTable {
  status: TableStatus;
  round: number;
  roundName: PokerRound | null;
  handNo: number;
  potChips: number;
  community: number[];
  toAct: string | null;
  seats: Array<{
    userId: string;
    folded: boolean;
    posts: number;
    /** null when face-down, or when the hand has not been dealt yet */
    holeCards: number[] | null;
  }>;
  result: HandResult[] | null;
}

export function publicView(state: TableState, viewerId: string | null): PublicTable {
  // revealed only at a contested showdown. A hand that ended because everyone
  // else folded completes without turning the winner's cards over -- the same
  // muck a live table allows -- so `complete` keeps every card face-down except
  // the viewer's own.
  const revealed = state.status === "showdown";
  return {
    status: state.status,
    round: state.round,
    roundName: state.round >= 0 ? (ROUNDS[state.round] ?? null) : null,
    handNo: state.handNo,
    potChips: potChips(state),
    community: visibleCommunity(state),
    toAct: state.toAct === null ? null : (state.seats[state.toAct]?.userId ?? null),
    seats: state.seats.map((seat) => ({
      userId: seat.userId,
      folded: seat.folded,
      posts: seat.posts,
      holeCards:
        seat.holeCards.length === 0
          ? null
          : revealed || seat.userId === viewerId
            ? [...seat.holeCards]
            : null,
    })),
    result: state.result ? state.result.map((r) => ({ ...r })) : null,
  };
}

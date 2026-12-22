import { describe, it, expect } from "vitest";

import { RANKS, SUITS } from "../src/blackjack.js";
import {
  MAX_SEATS,
  ROUNDS,
  TableError,
  act,
  createTable,
  join,
  leave,
  liveSeats,
  potChips,
  publicView,
  startHand,
  visibleCommunity,
  type TableErrorCode,
  type TableState,
} from "../src/poker-table.js";

/**
 * Multiplayer table state.
 *
 * The state machine is pure -- every function takes a state and returns the
 * next -- so the whole multiplayer contract is tested by calling functions
 * rather than coordinating sockets. What is worth pinning, beyond "the code
 * runs":
 *
 * - **The money invariant.** Every surviving seat posts the same fixed
 *   installment, so the sum of the result must always equal `potChips` exactly,
 *   including the indivisible remainder of a tied pot. A chip that goes missing
 *   in the split is a player's stake, so each resolution test asserts the sum.
 * - **The result is keyed by user, never by seat position.** Seats are an
 *   array; a `leave()` between the hand and the payout renumbers them. One test
 *   asserts the result carries no positional field at all.
 * - **Privacy is a property of the view.** `state` holds every card because it
 *   has to; only `publicView` leaves the service, and it must show a seat its
 *   own hole cards, nobody else's before the showdown, and the community only
 *   up to the current round.
 * - **The four-round progression** with a fold ending the hand whenever one
 *   seat is left standing, even mid-round.
 *
 * Decks are written out card by card (rank/suit, the same encoding blackjack
 * uses) so a failed assertion reads like a poker hand instead of a number.
 */

const card = (rank: string, suit: string): number => {
  const r = RANKS.indexOf(rank as (typeof RANKS)[number]);
  const s = SUITS.indexOf(suit as (typeof SUITS)[number]);
  if (r < 0 || s < 0) throw new Error(`bad card ${rank}${suit}`);
  return r * 4 + s;
};

/** A shoe of distinct low cards, for flow tests where the cards do not matter. */
const shoe = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

const seated = (users: string[]): TableState => {
  let table = createTable();
  for (const user of users) table = join(table, user);
  return table;
};

/** Act for whoever the table says is to act. Returns the next state. */
const actForCurrent = (table: TableState, action: "fold" | "post"): TableState => {
  const seat = table.toAct;
  if (seat === null) throw new Error("nobody is to act");
  return act(table, table.seats[seat]!.userId, action);
};

function expectTableError(fn: () => unknown, code: TableErrorCode): void {
  try {
    fn();
  } catch (err) {
    expect(err, `expected a TableError, got ${String(err)}`).toBeInstanceOf(TableError);
    expect((err as TableError).code, `wrong error code for: ${(err as Error).message}`).toBe(code);
    return;
  }
  throw new Error(`expected TableError ${code}, but nothing was thrown`);
}

describe("seats", () => {
  it("admits players between hands, once each, up to the table limit", () => {
    let table = createTable();
    expect(table.status).toBe("waiting");

    table = join(table, "alice");
    expectTableError(() => join(table, "alice"), "ALREADY_SEATED");

    for (let i = 1; i < MAX_SEATS; i++) table = join(table, `p${i}`);
    expect(table.seats).toHaveLength(MAX_SEATS);
    expectTableError(() => join(table, "one-too-many"), "TABLE_FULL");
    expectTableError(() => join(table, "p1"), "ALREADY_SEATED");
    expect(table.seats).toHaveLength(MAX_SEATS);
  });

  it("refuses to seat anyone into a hand that is already running", () => {
    let table = seated(["alice", "bob"]);
    table = startHand(table, shoe(9));
    expect(table.status).toBe("playing");

    expectTableError(() => join(table, "late"), "HAND_IN_PROGRESS");
    expectTableError(() => leave(table, "alice"), "HAND_IN_PROGRESS");
    expectTableError(() => startHand(table, shoe(9)), "HAND_IN_PROGRESS");
    expect(table.seats).toHaveLength(2);
  });

  it("lets a player stand up between hands, and reports an unknown seat", () => {
    let table = seated(["alice", "bob", "carol"]);
    expectTableError(() => leave(table, "dave"), "SEAT_NOT_FOUND");

    table = leave(table, "bob");
    expect(table.seats.map((s) => s.userId)).toEqual(["alice", "carol"]);
    expectTableError(() => leave(table, "bob"), "SEAT_NOT_FOUND");
  });

  it("keeps a settled result readable after a seat stands up, because it is keyed by user", () => {
    /**
     * The result used to carry the seat's array position. Seats are an array,
     * so standing up between the hand ending and the payout being credited
     * would renumber them underneath the result. The `userId` is the stable
     * key; this asserts the positional field does not exist to be relied on,
     * and that a leave after the hand settled neither throws nor disturbs the
     * result.
     */
    let table = seated(["alice", "bob"]);
    table = startHand(table, shoe(9));
    table = actForCurrent(table, "post");
    table = actForCurrent(table, "post");
    table = actForCurrent(table, "fold"); // round 1: alice is to act again
    expect(table.status).toBe("complete");
    const result = table.result!;
    expect(result).toEqual([{ userId: "bob", chips: 2 }]);
    for (const entry of result) expect(Object.keys(entry).sort()).toEqual(["chips", "userId"]);

    table = leave(table, "bob");
    expect(table.seats.map((s) => s.userId)).toEqual(["alice"]);
    expect(table.result).toEqual(result);

    // and a new player can sit down once the hand has settled, result or not
    table = join(table, "carol");
    expect(table.seats.map((s) => s.userId)).toEqual(["alice", "carol"]);
  });
});

describe("dealing", () => {
  it("needs two seats and a whole hand's worth of shoe", () => {
    const lonely = join(createTable(), "alice");
    expectTableError(() => startHand(lonely, shoe(7)), "NEED_MORE_SEATS");

    const two = seated(["alice", "bob"]);
    expectTableError(() => startHand(two, shoe(8)), "DECK_TOO_SHORT");

    // nine cards, but one of them twice: a shoe that repeats a card inside the
    // hand would deal the same card to two players
    const repeated = [...shoe(8), shoe(8)[0]!];
    expectTableError(() => startHand(two, repeated), "DECK_TOO_SHORT");
  });

  it("deals two hole cards per seat round-robin, then the five community cards", () => {
    const deck = [
      card("2", "♦"), card("7", "♣"), card("2", "♠"), card("7", "♥"),
      card("3", "♣"), card("9", "♦"), card("J", "♣"), card("4", "♠"), card("8", "♦"),
    ];
    const table = startHand(seated(["alice", "bob"]), deck);

    expect(table.status).toBe("playing");
    expect(table.handNo).toBe(1);
    expect(table.round).toBe(0);
    expect(ROUNDS[table.round]).toBe("pre_flop");
    expect(table.result).toBeNull();
    expect(table.toAct).toBe(0);

    // alice: deck[0] then deck[2]; bob: deck[1] then deck[3]
    expect(table.seats[0]!.holeCards).toEqual([card("2", "♦"), card("2", "♠")]);
    expect(table.seats[1]!.holeCards).toEqual([card("7", "♣"), card("7", "♥")]);
    expect(table.community).toEqual([
      card("3", "♣"), card("9", "♦"), card("J", "♣"), card("4", "♠"), card("8", "♦"),
    ]);
    expect(table.seats.every((s) => s.posts === 0 && !s.folded)).toBe(true);

    // the community exists but is not public yet
    expect(visibleCommunity(table)).toEqual([]);
    expect(publicView(table, "alice").community).toEqual([]);
  });

  it("is a pure function: acting returns the next state and leaves the old one alone", () => {
    const before = startHand(seated(["alice", "bob"]), shoe(9));
    const snapshot = JSON.stringify(before);
    const after = act(before, "alice", "post");
    expect(JSON.stringify(before)).toBe(snapshot);
    expect(after).not.toBe(before);
    expect(after.seats).not.toBe(before.seats);
    expect(after.seats[0]).not.toBe(before.seats[0]);
  });
});

describe("turn order and rounds", () => {
  it("moves the action in seat order and refuses anyone else", () => {
    let table = startHand(seated(["alice", "bob", "carol"]), shoe(11));
    expect(table.toAct).toBe(0);

    expectTableError(() => act(table, "bob", "post"), "NOT_YOUR_TURN");
    expectTableError(() => act(table, "carol", "post"), "NOT_YOUR_TURN");
    expectTableError(() => act(table, "stranger", "post"), "SEAT_NOT_FOUND");

    table = act(table, "alice", "post");
    expect(table.toAct).toBe(1);
    table = act(table, "bob", "post");
    expect(table.toAct).toBe(2);
    expect(potChips(table)).toBe(2);

    // the last seat to post closes the round: the flop comes out and the
    // lowest-numbered live seat acts first again
    table = act(table, "carol", "post");
    expect(table.round).toBe(1);
    expect(table.toAct).toBe(0);
    expect(potChips(table)).toBe(3);
    expect(table.seats.map((s) => s.posts)).toEqual([1, 1, 1]);
  });

  it("walks pre-flop to river, revealing the community one round at a time", () => {
    // The cards here are chosen so the outcome is inevitable rather than
    // sampled: alice holds a pair of aces against bob's two unpaired cards on
    // an unpaired board, so alice wins the eight chips in the pot.
    const deck = [
      card("A", "♠"), card("2", "♣"), card("A", "♥"), card("7", "♦"), card("3", "♣"),
      card("9", "♦"), card("J", "♣"), card("4", "♠"), card("8", "♦"),
    ];
    let table = startHand(seated(["alice", "bob"]), deck);
    const reveals = [0, 3, 4, 5];

    for (let round = 0; round < ROUNDS.length; round++) {
      expect(ROUNDS[table.round]).toBe(ROUNDS[round]);
      expect(visibleCommunity(table)).toHaveLength(reveals[round]!);
      expect(publicView(table, null).community).toHaveLength(reveals[round]!);
      expect(table.status).toBe("playing");

      table = actForCurrent(table, "post");
      table = actForCurrent(table, "post");
    }

    // four rounds played, four posts each, and the river went to showdown
    expect(table.status).toBe("showdown");
    expect(table.toAct).toBeNull();
    expect(table.seats.map((s) => s.posts)).toEqual([4, 4]);
    expect(potChips(table)).toBe(8);
    expect(table.result).toEqual([{ userId: "alice", chips: 8 }]);
    expect(table.result![0]!.chips).toBe(potChips(table));
  });

  it("skips a folded seat when deciding who acts next", () => {
    let table = startHand(seated(["alice", "bob", "carol"]), shoe(11));
    table = act(table, "alice", "post");
    expect(table.toAct).toBe(1);

    // bob folds out of the round; carol is next, and alice is never asked again
    table = act(table, "bob", "fold");
    expect(table.toAct).toBe(2);
    expect(liveSeats(table).map((s) => s.userId)).toEqual(["alice", "carol"]);

    table = act(table, "carol", "post");
    expect(table.round).toBe(1); // alice had already matched, so the round closed
    expect(table.toAct).toBe(0); // lowest-numbered live seat; bob is folded
    expectTableError(() => act(table, "bob", "post"), "NOT_YOUR_TURN");
  });

  it("will not act on a table with no hand in progress", () => {
    const waiting = seated(["alice", "bob"]);
    expectTableError(() => act(waiting, "alice", "post"), "HAND_NOT_PLAYING");

    let table = startHand(waiting, shoe(9));
    table = actForCurrent(table, "post");
    table = actForCurrent(table, "post");
    table = actForCurrent(table, "fold");
    expect(table.status).toBe("complete");
    expectTableError(() => act(table, "bob", "post"), "HAND_NOT_PLAYING");
  });
});

describe("resolving the hand", () => {
  it("gives the pot to the last seat standing when everyone else folds, without showing cards", () => {
    let table = startHand(seated(["alice", "bob"]), shoe(9));
    table = actForCurrent(table, "post");
    table = actForCurrent(table, "post");
    expect(table.round).toBe(1);

    // alice folds the flop: one live seat ends the hand immediately
    table = actForCurrent(table, "fold");
    expect(table.status).toBe("complete");
    expect(table.toAct).toBeNull();
    expect(potChips(table)).toBe(2);
    expect(table.result).toEqual([{ userId: "bob", chips: 2 }]);

    // a walk is not a showdown: the winner's cards stay mucked from everyone
    // else, but bob still sees his own
    const forBob = publicView(table, "bob");
    const forAlice = publicView(table, "alice");
    expect(forBob.seats[1]!.holeCards).toHaveLength(2);
    expect(forBob.seats[0]!.holeCards).toBeNull();
    expect(forAlice.seats[1]!.holeCards).toBeNull();
    expect(forAlice.seats[0]!.holeCards).toHaveLength(2);
    // the spectator sees nobody's hole cards
    expect(publicView(table, null).seats.every((s) => s.holeCards === null)).toBe(true);
  });

  it("pays nothing out of a pot nobody posted to", () => {
    let table = startHand(seated(["alice", "bob"]), shoe(9));
    table = act(table, "alice", "fold"); // folds before the ante round is posted
    expect(table.status).toBe("complete");
    expect(potChips(table)).toBe(0);
    expect(table.result).toEqual([{ userId: "bob", chips: 0 }]);
  });

  it("awards a contested pot to the better hand and turns both hands over", () => {
    /**
     * alice holds a pair of deuces, bob a pair of sevens, and the board is
     * unpaired -- bob's pair wins. The exact cards matter only in that they
     * make this one outcome inevitable, so the assertion is on the payout:
     * eight chips posted, eight chips returned, to bob.
     */
    const deck = [
      card("2", "♦"), card("7", "♣"), card("2", "♠"), card("7", "♥"),
      card("3", "♣"), card("9", "♦"), card("J", "♣"), card("4", "♠"), card("8", "♦"),
    ];
    let table = startHand(seated(["alice", "bob"]), deck);
    for (let round = 0; round < 4; round++) {
      table = actForCurrent(table, "post");
      table = actForCurrent(table, "post");
    }

    expect(table.status).toBe("showdown");
    expect(table.result).toEqual([{ userId: "bob", chips: 8 }]);
    expect(table.result![0]!.chips).toBe(potChips(table));

    // at a showdown every hand is public, including to a spectator
    const view = publicView(table, null);
    expect(view.seats[0]!.holeCards).toEqual([card("2", "♦"), card("2", "♠")]);
    expect(view.seats[1]!.holeCards).toEqual([card("7", "♣"), card("7", "♥")]);
    expect(view.community).toHaveLength(5);
    expect(view.toAct).toBeNull();
    expect(view.result).toEqual(table.result);
  });

  it("splits a tied pot, giving the indivisible chip to the earliest seat", () => {
    /**
     * Three seats; alice folds a chip into the flop and leaves two seats to
     * play it out, which makes the pot 9 -- an odd number, so a tied showdown
     * cannot divide it. The board is an ace-high straight that no hand can
     * improve (rainbow, unpaired, and a straight is beaten only by a flush a
     * two-card holding cannot make), so bob and carol tie. 9 = 4 + 5, the
     * extra chip goes to the earlier seat, and -- the part that matters for
     * money -- the two payouts still add up to exactly the pot.
     */
    const deck = [
      card("2", "♦"), card("2", "♣"), card("2", "♥"),
      card("3", "♦"), card("3", "♣"), card("3", "♥"),
      card("A", "♠"), card("K", "♥"), card("Q", "♦"), card("J", "♣"), card("10", "♠"),
    ];
    let table = startHand(seated(["alice", "bob", "carol"]), deck);

    table = actForCurrent(table, "post"); // alice, pre-flop
    table = actForCurrent(table, "post"); // bob
    table = actForCurrent(table, "post"); // carol -> flop
    expect(ROUNDS[table.round]).toBe("flop");

    table = actForCurrent(table, "fold"); // alice folds with one chip in
    table = actForCurrent(table, "post"); // bob
    table = actForCurrent(table, "post"); // carol -> turn
    table = actForCurrent(table, "post");
    table = actForCurrent(table, "post"); // -> river
    table = actForCurrent(table, "post");
    table = actForCurrent(table, "post"); // -> showdown

    expect(table.status).toBe("showdown");
    expect(potChips(table)).toBe(9);
    expect(table.result).toEqual([
      { userId: "bob", chips: 5 },
      { userId: "carol", chips: 4 },
    ]);
    const paid = table.result!.reduce((sum, entry) => sum + entry.chips, 0);
    expect(paid, "the payouts must account for every chip in the pot").toBe(potChips(table));

    // alice folded out, so she is not in the result even though her chip is
    expect(table.result!.some((entry) => entry.userId === "alice")).toBe(false);
  });
});

describe("the public view", () => {
  it("shows each seat its own cards, nobody else's, and only the public cards", () => {
    let table = startHand(seated(["alice", "bob", "carol"]), shoe(11));

    const forAlice = publicView(table, "alice");
    expect(forAlice.status).toBe("playing");
    expect(forAlice.roundName).toBe("pre_flop");
    expect(forAlice.handNo).toBe(1);
    expect(forAlice.potChips).toBe(0);
    expect(forAlice.toAct).toBe("alice"); // addressed by user, not by seat index
    expect(forAlice.seats[0]!.holeCards).toHaveLength(2);
    expect(forAlice.seats[1]!.holeCards).toBeNull();
    expect(forAlice.seats[2]!.holeCards).toBeNull();
    expect(forAlice.community).toEqual([]);

    table = act(table, "alice", "post");
    table = act(table, "bob", "post");
    table = act(table, "carol", "post");

    // the flop is out: three community cards are public, the other two are not,
    // and a spectator still sees no hole cards
    const spectator = publicView(table, null);
    expect(spectator.roundName).toBe("flop");
    expect(spectator.community).toHaveLength(3);
    expect(spectator.community).toEqual(table.community.slice(0, 3));
    expect(spectator.seats.every((s) => s.holeCards === null)).toBe(true);
    expect(spectator.toAct).toBe("alice");
    expect(spectator.seats.every((s) => s.posts === 1)).toBe(true);
  });
});

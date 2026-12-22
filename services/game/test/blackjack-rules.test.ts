import { describe, it, expect } from "vitest";
import {
  DECK_SIZE,
  cardFromIndex,
  dealInitialHands,
  deriveDeck,
  handValue,
  isNatural,
  playDealer,
  resolveNatural,
  resolveStand,
} from "../src/blackjack.js";

/**
 * The blackjack rules, in isolation.
 *
 * The service tests exercise the money path; these pin the rules the money is
 * paid against. The two most expensive mistakes in a blackjack implementation are
 * a soft-ace total that is wrong and a dealer that plays a different game than the
 * paytable assumes, so both are asserted directly rather than inferred from a
 * settlement.
 */

const card = (rank: number, suit = 0): number => rank * 4 + suit;
const ACE = 12;
const KING = 11;
const QUEEN = 10;
const TEN = 8;
const NINE = 7;
const SEVEN = 5;
const SIX = 4;
const FIVE = 3;
const TWO = 0;

describe("the shoe", () => {
  it("is a deterministic permutation of all 52 cards", () => {
    const deck = deriveDeck("server-seed", "client-seed", 1);
    expect(deck).toHaveLength(DECK_SIZE);
    expect(new Set(deck).size).toBe(DECK_SIZE);
    expect([...deck].sort((a, b) => a - b)).toEqual(Array.from({ length: DECK_SIZE }, (_, i) => i));
    // the same commitment must replay the same shoe, or a hand cannot be verified
    expect(deriveDeck("server-seed", "client-seed", 1)).toEqual(deck);
  });

  it("changes with the nonce, so one shuffle cannot serve every hand", () => {
    const first = deriveDeck("server-seed", "client-seed", 1);
    const second = deriveDeck("server-seed", "client-seed", 2);
    expect(second).not.toEqual(first);
  });

  it("changes with the server seed, so a revealed seed cannot predict the next shoe", () => {
    expect(deriveDeck("a", "c", 1)).not.toEqual(deriveDeck("b", "c", 1));
  });

  it("maps indexes to a full deck of ranks and suits", () => {
    const cards = Array.from({ length: DECK_SIZE }, (_, i) => cardFromIndex(i));
    expect(cards.filter((c) => c.rank === "A")).toHaveLength(4);
    expect(cards.filter((c) => c.rank === "10")).toHaveLength(4);
    const aces = cards.filter((c) => c.rank === "A");
    expect(new Set(aces.map((c) => c.suit)).size).toBe(4);
    expect(aces.every((c) => c.value === 11)).toBe(true);
    expect(cardFromIndex(card(KING)).value).toBe(10);
    expect(cardFromIndex(card(TWO)).value).toBe(2);
    expect(() => cardFromIndex(52)).toThrow(/0-51/);
    expect(() => cardFromIndex(-1)).toThrow(/0-51/);
  });
});

describe("hand totals", () => {
  it("counts a soft ace as 11 while the hand can still hold it", () => {
    expect(handValue([card(ACE), card(SIX)])).toEqual({ total: 17, soft: true });
    expect(handValue([card(ACE), card(KING)])).toEqual({ total: 21, soft: true });
  });

  it("reduces aces from 11 to 1 only when needed", () => {
    // A + 9 + 9 = 29: one ace becomes 1, total 19 hard
    expect(handValue([card(ACE), card(NINE), card(NINE)])).toEqual({ total: 19, soft: false });
    // A + A + 9 = 21 with one ace still soft
    expect(handValue([card(ACE), card(ACE), card(NINE)])).toEqual({ total: 21, soft: true });
    // A + A = 12, still soft
    expect(handValue([card(ACE), card(ACE)])).toEqual({ total: 12, soft: true });
  });

  it("reports a bust above 21", () => {
    expect(handValue([card(TEN), card(TEN), card(TWO)]).total).toBe(22);
    expect(handValue([card(TEN), card(TEN), card(TWO)]).soft).toBe(false);
  });

  it("calls only a two-card 21 a natural", () => {
    expect(isNatural([card(ACE), card(KING)])).toBe(true);
    expect(isNatural([card(ACE), card(NINE), card(2)])).toBe(false);
    expect(isNatural([card(TEN), card(SEVEN), card(4)])).toBe(false);
  });
});

describe("the opening deal", () => {
  it("alternates player, dealer, player, dealer and records the shoe position", () => {
    const deck = Array.from({ length: DECK_SIZE }, (_, i) => i);
    const dealt = dealInitialHands(deck);
    expect(dealt.playerCards).toEqual([0, 2]);
    expect(dealt.dealerCards).toEqual([1, 3]);
    expect(dealt.deckIndex).toBe(4);
  });
});

describe("naturals", () => {
  it("pays 3:2 when only the player has one", () => {
    expect(resolveNatural([card(ACE), card(KING)], [card(TEN), card(SEVEN)])).toEqual({
      result: "won",
      multiplier: 2.5,
    });
  });

  it("pushes when both have one", () => {
    expect(resolveNatural([card(ACE), card(KING)], [card(ACE), card(QUEEN)])).toEqual({
      result: "push",
      multiplier: 1,
    });
  });

  it("loses when only the dealer has one", () => {
    expect(resolveNatural([card(TEN), card(SEVEN)], [card(ACE), card(KING)])).toEqual({
      result: "lost",
      multiplier: 0,
    });
  });

  it("returns null when neither hand is a natural", () => {
    expect(resolveNatural([card(TEN), card(SEVEN)], [card(TEN), card(SIX)])).toBeNull();
  });
});

describe("the dealer", () => {
  it("stands on every hard 17", () => {
    const played = playDealer([card(TEN), card(SEVEN)], [card(FIVE)], 0);
    expect(handValue(played.dealerCards).total).toBe(17);
    expect(played.dealerCards).toHaveLength(2);
    expect(played.deckIndex).toBe(0);
  });

  it("stands on soft 17 (A + 6), which is the S17 rule the paytable assumes", () => {
    const played = playDealer([card(ACE), card(SIX)], [card(FIVE)], 0);
    expect(handValue(played.dealerCards)).toEqual({ total: 17, soft: true });
    expect(played.dealerCards).toHaveLength(2);
  });

  it("draws until it reaches 17 and stops there", () => {
    const played = playDealer([card(TEN), card(SIX)], [card(FIVE), card(TEN)], 0);
    expect(handValue(played.dealerCards).total).toBe(21);
    expect(played.dealerCards).toHaveLength(3);
    expect(played.deckIndex).toBe(1);
  });

  it("can bust while drawing", () => {
    const played = playDealer([card(TEN), card(SIX)], [card(KING)], 0);
    expect(handValue(played.dealerCards).total).toBe(26);
  });
});

describe("standing", () => {
  it("pays 1:1 when the player is higher", () => {
    expect(resolveStand([card(TEN), card(NINE)], [card(TEN), card(SEVEN)])).toEqual({
      result: "won",
      multiplier: 2,
    });
  });

  it("takes the stake when the dealer is higher", () => {
    expect(resolveStand([card(TEN), card(SEVEN)], [card(TEN), card(NINE)])).toEqual({
      result: "lost",
      multiplier: 0,
    });
  });

  it("pushes on equal totals", () => {
    expect(resolveStand([card(TEN), card(NINE)], [card(TEN), card(NINE)])).toEqual({
      result: "push",
      multiplier: 1,
    });
    // equal non-natural 21s push; a dealer natural beats a non-natural 21
    expect(resolveStand([card(TEN), card(SEVEN), card(2)], [card(TEN), card(SEVEN), card(2)])).toEqual({
      result: "push",
      multiplier: 1,
    });
  });

  it("pays when the dealer busts", () => {
    expect(resolveStand([card(TEN), card(TWO)], [card(TEN), card(SIX), card(KING)])).toEqual({
      result: "won",
      multiplier: 2,
    });
  });
});

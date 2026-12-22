import { describe, it, expect } from "vitest";

import { RANKS, SUITS } from "../src/blackjack.js";
import {
  HAND_CATEGORIES,
  PokerRulesError,
  compareHands,
  derivePokerShoe,
  evaluateHand,
  handName,
  type HandCategory,
} from "../src/poker.js";

/**
 * Poker hand ranking.
 *
 * The evaluator is exhaustive over the 21 five-card subsets of a seven-card
 * hand, so what is worth testing is not the search but the *scoring*: the
 * category order, the kickers inside a category, and the two irregularities
 * that a naive implementation gets wrong -- the wheel (A-2-3-4-5) and the fact
 * that a flush can never contain a pair. Each is named below with the specific
 * wrong answer it rules out.
 *
 * Hands are written as rank/suit strings rather than magic indices so a failure
 * reads like a hand ("Q♠ K♠ ...") instead of a number.
 */

const card = (rank: string, suit: string): number => {
  const r = RANKS.indexOf(rank as (typeof RANKS)[number]);
  const s = SUITS.indexOf(suit as (typeof SUITS)[number]);
  if (r < 0 || s < 0) throw new Error(`bad card ${rank}${suit}`);
  return r * 4 + s;
};

const hand = (specs: Array<[string, string]>) => evaluateHand(specs.map(([r, s]) => card(r, s)));

/** One representative hand per category, worst first. */
const ONE_OF_EACH: Array<{ category: HandCategory; cards: Array<[string, string]> }> = [
  { category: "high_card", cards: [["A", "♠"], ["J", "♠"], ["8", "♥"], ["6", "♦"], ["3", "♣"]] },
  { category: "pair", cards: [["9", "♠"], ["9", "♥"], ["A", "♦"], ["7", "♣"], ["3", "♠"]] },
  { category: "two_pair", cards: [["K", "♠"], ["K", "♥"], ["4", "♦"], ["4", "♣"], ["9", "♠"]] },
  { category: "three_of_a_kind", cards: [["7", "♠"], ["7", "♥"], ["7", "♦"], ["A", "♣"], ["2", "♠"]] },
  { category: "straight", cards: [["5", "♠"], ["6", "♥"], ["7", "♦"], ["8", "♣"], ["9", "♠"]] },
  { category: "flush", cards: [["2", "♠"], ["5", "♠"], ["9", "♠"], ["J", "♠"], ["K", "♠"]] },
  { category: "full_house", cards: [["Q", "♠"], ["Q", "♥"], ["Q", "♦"], ["3", "♣"], ["3", "♠"]] },
  { category: "four_of_a_kind", cards: [["8", "♠"], ["8", "♥"], ["8", "♦"], ["8", "♣"], ["A", "♠"]] },
  { category: "straight_flush", cards: [["4", "♥"], ["5", "♥"], ["6", "♥"], ["7", "♥"], ["8", "♥"]] },
];

describe("poker hand categories", () => {
  it("orders every category, worst first", () => {
    const ranked = ONE_OF_EACH.map((spec) => hand(spec.cards));
    expect(ranked.map((r) => r.category)).toEqual([...HAND_CATEGORIES]);

    for (let i = 0; i < ranked.length - 1; i++) {
      const worse = ranked[i]!;
      const better = ranked[i + 1]!;
      expect(compareHands(worse, better), `${worse.category} must lose to ${better.category}`).toBe(-1);
      expect(compareHands(better, worse), `${better.category} must beat ${worse.category}`).toBe(1);
      expect(compareHands(worse, worse), "a hand against itself is a draw").toBe(0);
    }
  });

  it("scores a royal flush as the highest straight flush, not a tenth category", () => {
    const royal = hand([["A", "♠"], ["K", "♠"], ["Q", "♠"], ["J", "♠"], ["10", "♠"]]);
    expect(royal.category).toBe("straight_flush");
    expect(royal.tiebreak).toEqual([RANKS.indexOf("A")]);

    const kingHigh = hand([["K", "♥"], ["Q", "♥"], ["J", "♥"], ["10", "♥"], ["9", "♥"]]);
    expect(compareHands(royal, kingHigh)).toBe(1);
    expect(handName(royal)).toBe("Straight Flush, A high");
  });
});

describe("straights", () => {
  it("ranks the wheel as the lowest straight, not the highest", () => {
    /**
     * The classic wrong answer: treating the ace as high in A-2-3-4-5 makes the
     * wheel beat every other straight, which no "is it a straight" test sees.
     */
    const wheel = hand([["A", "♠"], ["2", "♥"], ["3", "♦"], ["4", "♣"], ["5", "♠"]]);
    expect(wheel.category).toBe("straight");
    expect(wheel.tiebreak).toEqual([RANKS.indexOf("5")]);
    expect(handName(wheel)).toBe("Straight, 5 high");

    const sixHighStraight = hand([["2", "♠"], ["3", "♥"], ["4", "♦"], ["5", "♣"], ["6", "♠"]]);
    expect(sixHighStraight.category).toBe("straight");
    expect(compareHands(wheel, sixHighStraight)).toBe(-1);
    expect(compareHands(sixHighStraight, wheel)).toBe(1);
  });

  it("rejects a gapped run that only looks connected", () => {
    // A-2-3-4-6: one gap, so not a straight -- and specifically not a wheel
    expect(hand([["A", "♠"], ["2", "♥"], ["3", "♦"], ["4", "♣"], ["6", "♠"]]).category).not.toBe("straight");
    expect(hand([["A", "♠"], ["K", "♥"], ["Q", "♦"], ["J", "♣"], ["10", "♠"]]).category).toBe("straight");
  });
});

describe("kickers", () => {
  it("decides a pair by the kickers, in order", () => {
    const aceKicker = hand([["9", "♠"], ["9", "♥"], ["A", "♦"], ["7", "♣"], ["3", "♠"]]);
    const kingKicker = hand([["9", "♣"], ["9", "♦"], ["K", "♥"], ["7", "♠"], ["3", "♦"]]);
    expect(aceKicker.category).toBe("pair");
    expect(compareHands(aceKicker, kingKicker)).toBe(1);

    // same first kicker: the second one decides
    const secondKicker = hand([["9", "♣"], ["9", "♦"], ["A", "♥"], ["8", "♠"], ["3", "♦"]]);
    expect(compareHands(aceKicker, secondKicker)).toBe(-1);

    // and with all kickers equal the hands are indistinguishable
    const clone = hand([["9", "♦"], ["9", "♣"], ["A", "♣"], ["7", "♠"], ["3", "♥"]]);
    expect(compareHands(aceKicker, clone)).toBe(0);
  });

  it("decides two pair by the higher pair, then the lower, then the kicker", () => {
    const kingsUp = hand([["K", "♠"], ["K", "♥"], ["4", "♦"], ["4", "♣"], ["9", "♠"]]);
    const queensUp = hand([["Q", "♠"], ["Q", "♥"], ["4", "♦"], ["4", "♣"], ["A", "♠"]]);
    expect(compareHands(kingsUp, queensUp)).toBe(1);

    const lowKicker = hand([["K", "♣"], ["K", "♦"], ["4", "♥"], ["4", "♠"], ["2", "♦"]]);
    expect(compareHands(kingsUp, lowKicker)).toBe(1);

    // same higher pair, different lower pair: the lower pair decides, and it
    // beats the better kicker the other hand is holding
    const kingsAndTwos = hand([["K", "♣"], ["K", "♦"], ["2", "♥"], ["2", "♠"], ["A", "♦"]]);
    expect(compareHands(kingsUp, kingsAndTwos)).toBe(1);
  });

  it("decides a full house by the trips first", () => {
    const queensFull = hand([["Q", "♠"], ["Q", "♥"], ["Q", "♦"], ["3", "♣"], ["3", "♠"]]);
    const ninesFull = hand([["9", "♠"], ["9", "♥"], ["9", "♦"], ["A", "♣"], ["A", "♠"]]);
    expect(compareHands(queensFull, ninesFull)).toBe(1);

    // same trips, the pair decides
    const queensOverKings = hand([["Q", "♣"], ["Q", "♦"], ["Q", "♥"], ["K", "♣"], ["K", "♠"]]);
    expect(compareHands(queensFull, queensOverKings)).toBe(-1);
  });
});

describe("best five of seven", () => {
  it("takes the flush over a pair hiding in the same seven cards", () => {
    const seven = [
      card("A", "♠"), card("K", "♠"), card("9", "♠"), card("5", "♠"), card("2", "♠"),
      card("9", "♥"), card("4", "♦"),
    ];
    const ranked = evaluateHand(seven);
    expect(ranked.category).toBe("flush");
    expect(ranked.cards).toHaveLength(5);
    expect(ranked.cards.every((c) => Math.floor(c / 4) !== RANKS.indexOf("9") || c % 4 === SUITS.indexOf("♠"))).toBe(true);
    // the pair of nines is dead: a flush outranks it
    expect(ranked.cards.map((c) => RANKS[Math.floor(c / 4)]).sort()).toEqual(["2", "5", "9", "A", "K"].sort());
  });

  it("builds the full house out of trips plus a pair across seven cards", () => {
    const seven = [
      card("7", "♠"), card("7", "♥"), card("7", "♦"),
      card("K", "♣"), card("K", "♠"),
      card("2", "♥"), card("4", "♦"),
    ];
    const ranked = evaluateHand(seven);
    expect(ranked.category).toBe("full_house");
    expect(handName(ranked)).toBe("Full House, 7s full of Ks");
    // exactly the five cards that made it, not the seven dealt
    expect(new Set(ranked.cards).size).toBe(5);
    expect(seven).toEqual(expect.arrayContaining(ranked.cards));
  });

  it("prefers the straight flush it can make over the straight it could also make", () => {
    const seven = [
      card("4", "♥"), card("5", "♥"), card("6", "♥"), card("7", "♥"), card("8", "♥"),
      card("9", "♦"), card("3", "♣"),
    ];
    const ranked = evaluateHand(seven);
    expect(ranked.category).toBe("straight_flush");
    expect(ranked.cards.every((c) => c % 4 === SUITS.indexOf("♥"))).toBe(true);
  });

  it("scores a six-card hand as well as a seven-card one", () => {
    const six = [card("A", "♠"), card("A", "♥"), card("A", "♦"), card("K", "♣"), card("7", "♠"), card("2", "♦")];
    expect(evaluateHand(six).category).toBe("three_of_a_kind");
    expect(evaluateHand([card("A", "♠"), card("A", "♥"), card("A", "♦"), card("K", "♣"), card("K", "♠")]).category).toBe(
      "full_house",
    );
  });
});

describe("refusals", () => {
  it("will not score fewer than five cards or more than seven", () => {
    const five = [card("A", "♠"), card("K", "♥"), card("Q", "♦"), card("J", "♣"), card("10", "♠")];
    expect(() => evaluateHand(five.slice(0, 4))).toThrow(PokerRulesError);
    expect(() => evaluateHand([...five, card("2", "♥"), card("3", "♦"), card("4", "♣")])).toThrow(PokerRulesError);
    expect(() => evaluateHand([])).toThrow(PokerRulesError);
  });

  it("refuses the same card twice, which a real shoe cannot produce", () => {
    const dup = [card("A", "♠"), card("A", "♠"), card("Q", "♦"), card("J", "♣"), card("10", "♠")];
    expect(() => evaluateHand(dup)).toThrow(/cannot appear twice/);
  });

  it("refuses a card index outside the deck", () => {
    expect(() => evaluateHand([0, 1, 2, 3, 52])).toThrow(PokerRulesError);
    expect(() => evaluateHand([0, 1, 2, 3, -1])).toThrow(PokerRulesError);
    expect(() => evaluateHand([0, 1, 2, 3, 1.5])).toThrow(PokerRulesError);
  });
});

describe("the table shoe", () => {
  it("is a permutation of the deck, and identical for identical commitments", () => {
    const a = derivePokerShoe("server-seed-1", "player", 7);
    const b = derivePokerShoe("server-seed-1", "player", 7);
    expect(a).toEqual(b);
    expect(a).toHaveLength(52);
    expect([...a].sort((x, y) => x - y)).toEqual(Array.from({ length: 52 }, (_, i) => i));
    // a different nonce is a different hand
    expect(derivePokerShoe("server-seed-1", "player", 8)).not.toEqual(a);
  });

  it("scores a hand dealt straight off that shoe without throwing", () => {
    const shoe = derivePokerShoe("server-seed-1", "player", 7);
    for (let i = 0; i + 7 <= 20; i++) {
      const ranked = evaluateHand(shoe.slice(i, i + 7));
      expect(HAND_CATEGORIES).toContain(ranked.category);
      expect(ranked.cards).toHaveLength(5);
    }
  });
});

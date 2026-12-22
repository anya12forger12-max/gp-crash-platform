import { deriveDeck, RANKS, type Card, cardFromIndex } from "./blackjack.js";

/**
 * Poker hand ranking, as a pure rules module.
 *
 * Multiplayer poker is the one remaining casino game on the roadmap, and it is
 * a different shape again from blackjack: there is no single player's hand to
 * settle, there is a *table* -- several players, shared state, an order of
 * action, and a pot that belongs to whoever's five cards rank highest. None of
 * that can be expressed as a `GameEngine` (`timed` vs `instant` is still the
 * seam's only axis) and none of it is worth building until the ranking itself
 * is beyond doubt, so this file is only the ranking.
 *
 * Why it is written this way:
 *
 * - **Exhaustive, not clever.** A seven-card hand has exactly 21 five-card
 *   subsets, so the evaluator scores all of them and keeps the best. A
 *   hand-rolled seven-card evaluator is faster and much easier to get subtly
 *   wrong (kickers after a full house, wheel straights, a flush that also pairs
 *   are the classic failures). 21 subsets is nothing; correctness is the whole
 *   value here.
 * - **Tiebreaks are an ordered list of rank indices**, compared element-wise.
 *   That makes "same category, better kicker" fall out of the comparison
 *   instead of needing a special case per category, and it makes a draw exactly
 *   what it should be: identical category *and* identical kickers.
 * - **The deck encoding is shared with blackjack** (`index = rank * 4 + suit`,
 *   rank 0..12 = 2..A). One encoding for every card in the platform means a
 *   card that leaves one game cannot be misread by another, and the shoe is the
 *   same deterministic HMAC permutation, so a poker hand is replayable from the
 *   seed triple recorded against it just as a blackjack hand is.
 *
 * Deliberately *not* here: betting, blinds, side pots, and the room. Those are
 * multiplayer state and belong above this module; see `docs/DECISIONS.md`.
 */

/** Categories, worst first. The index in this array is the category's rank. */
export const HAND_CATEGORIES = [
  "high_card",
  "pair",
  "two_pair",
  "three_of_a_kind",
  "straight",
  "flush",
  "full_house",
  "four_of_a_kind",
  "straight_flush",
] as const;

export type HandCategory = (typeof HAND_CATEGORIES)[number];

export interface HandRank {
  category: HandCategory;
  /**
   * Rank indices (0 = "2" .. 12 = "A"), highest first, compared element-wise
   * within a category. For a straight this is a single entry: the rank of the
   * card that tops it, with the wheel (A-2-3-4-5) reported as 5-high.
   */
  tiebreak: number[];
  /** The five cards that produced this ranking, best-first within each rank. */
  cards: number[];
}

/** How many five-card subsets an n-card hand has: C(n, 5). */
const SUBSET_COUNTS: Record<number, number> = { 5: 1, 6: 6, 7: 21 };

export class PokerRulesError extends Error {}

/**
 * Rank index that tops a straight, or `null` when the cards do not make one.
 *
 * The wheel is the only irregularity: A-2-3-4-5 is a straight, and it is the
 * *lowest* one, so it reports its top card as the 5 rather than the ace. Getting
 * this backwards makes the wheel beat a six-high straight, which no test that
 * only checks "is it a straight" would catch.
 */
function straightHighRank(ranks: number[]): number | null {
  const uniq = [...new Set(ranks)].sort((a, b) => a - b);
  if (uniq.length !== 5) return null;
  if (uniq[4]! - uniq[0]! === 4) return uniq[4]!;
  if (uniq[0] === 0 && uniq[1] === 1 && uniq[2] === 2 && uniq[3] === 3 && uniq[4] === 12) return 3;
  return null;
}

/** Score exactly five cards. */
function scoreFive(cards: number[]): { category: HandCategory; tiebreak: number[] } {
  const ranks = cards.map((c) => Math.floor(c / 4));
  const suits = cards.map((c) => c % 4);

  // grouped by count, then by rank: [pair] before [kickers], [trips] before
  // [pair] before [kicker], and so on. That ordering *is* the tiebreak for
  // every category except straights.
  const counts = new Map<number, number>();
  for (const rank of ranks) counts.set(rank, (counts.get(rank) ?? 0) + 1);
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const ordered = groups.map(([rank]) => rank);

  const flush = suits.every((s) => s === suits[0]);
  const straightHigh = straightHighRank(ranks);

  if (flush && straightHigh !== null) return { category: "straight_flush", tiebreak: [straightHigh] };
  if (groups[0]![1] === 4) return { category: "four_of_a_kind", tiebreak: ordered };
  if (groups[0]![1] === 3 && groups[1]?.[1] === 2) return { category: "full_house", tiebreak: ordered };
  // a flush's ranks are necessarily distinct (same rank implies a different
  // suit), so the count ordering is also plain high-to-low
  if (flush) return { category: "flush", tiebreak: ordered };
  if (straightHigh !== null) return { category: "straight", tiebreak: [straightHigh] };
  if (groups[0]![1] === 3) return { category: "three_of_a_kind", tiebreak: ordered };
  if (groups[0]![1] === 2 && groups[1]?.[1] === 2) return { category: "two_pair", tiebreak: ordered };
  if (groups[0]![1] === 2) return { category: "pair", tiebreak: ordered };
  return { category: "high_card", tiebreak: ordered };
}

function categoryIndex(category: HandCategory): number {
  return HAND_CATEGORIES.indexOf(category);
}

/** Lexicographic comparison of two tiebreak lists: longer lists never trail. */
function compareTiebreak(a: number[], b: number[]): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const left = a[i] ?? -1;
    const right = b[i] ?? -1;
    if (left !== right) return left > right ? 1 : -1;
  }
  return 0;
}

/** Every way of choosing 5 items from `items`, as index lists. */
function combinations(n: number, k: number): number[][] {
  const out: number[][] = [];
  const pick: number[] = [];
  const walk = (start: number): void => {
    if (pick.length === k) {
      out.push([...pick]);
      return;
    }
    for (let i = start; i < n; i++) {
      pick.push(i);
      walk(i + 1);
      pick.pop();
    }
  };
  walk(0);
  return out;
}

/**
 * The best five-card hand from five, six or seven cards.
 *
 * Enumerates every five-card subset, scores each, and keeps the maximum. The
 * returned `cards` are the subset that won, so a caller can show a player the
 * five cards that actually beat them rather than all seven they were dealt.
 */
export function evaluateHand(cards: number[]): HandRank {
  if (!Array.isArray(cards) || cards.length < 5 || cards.length > 7) {
    throw new PokerRulesError(`poker: evaluateHand takes 5, 6 or 7 cards, got ${String(cards?.length)}`);
  }
  if (new Set(cards).size !== cards.length) {
    throw new PokerRulesError("poker: the same card cannot appear twice in a hand");
  }
  for (const card of cards) {
    if (!Number.isInteger(card) || card < 0 || card > 51) {
      throw new PokerRulesError(`poker: card index must be an integer 0-51, got ${String(card)}`);
    }
  }

  const expected = SUBSET_COUNTS[cards.length];
  let best: HandRank | null = null;
  for (const subset of combinations(cards.length, 5)) {
    const five = subset.map((i) => cards[i]!);
    const scored = scoreFive(five);
    if (
      best === null ||
      categoryIndex(scored.category) > categoryIndex(best.category) ||
      (categoryIndex(scored.category) === categoryIndex(best.category) &&
        compareTiebreak(scored.tiebreak, best.tiebreak) > 0)
    ) {
      best = { category: scored.category, tiebreak: scored.tiebreak, cards: five };
    }
  }
  /* c8 ignore next */
  if (!best || expected === undefined) throw new PokerRulesError("poker: could not score the hand");
  return best;
}

/** -1 when `a` loses, 1 when it wins, 0 when the two hands cannot be told apart. */
export function compareHands(a: HandRank, b: HandRank): number {
  const byCategory = categoryIndex(a.category) - categoryIndex(b.category);
  if (byCategory !== 0) return byCategory > 0 ? 1 : -1;
  return compareTiebreak(a.tiebreak, b.tiebreak);
}

const CATEGORY_NAMES: Record<HandCategory, string> = {
  high_card: "High Card",
  pair: "Pair",
  two_pair: "Two Pair",
  three_of_a_kind: "Three of a Kind",
  straight: "Straight",
  flush: "Flush",
  full_house: "Full House",
  four_of_a_kind: "Four of a Kind",
  straight_flush: "Straight Flush",
};

const plural = (rankIndex: number): string => `${RANKS[rankIndex]}s`;

/**
 * A player-facing name, e.g. "Full House, Qs full of 4s".
 *
 * The category alone ("Full House") is not enough at a table: two players can
 * both hold one and the difference is entirely in the ranks.
 */
export function handName(rank: HandRank): string {
  const [first, second] = rank.tiebreak;
  switch (rank.category) {
    case "high_card":
      return `${CATEGORY_NAMES.high_card}, ${RANKS[first!]!} high`;
    case "pair":
      return `${CATEGORY_NAMES.pair} of ${plural(first!)}`;
    case "two_pair":
      return `${CATEGORY_NAMES.two_pair}, ${plural(first!)} and ${plural(second!)}`;
    case "three_of_a_kind":
      return `${CATEGORY_NAMES.three_of_a_kind}, ${plural(first!)}`;
    case "straight":
      // the wheel tops out at the 5, and calling it "straight, A high" would
      // tell the table it beats a six-high straight
      return `${CATEGORY_NAMES.straight}, ${RANKS[first!]!} high`;
    case "flush":
      return `${CATEGORY_NAMES.flush}, ${RANKS[first!]!} high`;
    case "full_house":
      return `${CATEGORY_NAMES.full_house}, ${plural(first!)} full of ${plural(second!)}`;
    case "four_of_a_kind":
      return `${CATEGORY_NAMES.four_of_a_kind}, ${plural(first!)}`;
    case "straight_flush":
      return `${CATEGORY_NAMES.straight_flush}, ${RANKS[first!]!} high`;
  }
}

/** Five cards from a shoe position, for display. Re-exported for callers. */
export const pokerCard: (index: number) => Card = cardFromIndex;

/**
 * The table's shoe: the same deterministic permutation blackjack uses.
 *
 * Re-exported rather than reimplemented so a poker hand and a blackjack hand
 * drawn from the same commitment are drawn by the same code.
 */
export const derivePokerShoe = deriveDeck;

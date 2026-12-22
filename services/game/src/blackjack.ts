import { hmacSha256Hex } from "@gp/shared-types";

/**
 * Blackjack, as a pure rules module.
 *
 * Deliberately **not** a `GameEngine`. The engine seam's load-bearing axis is
 * `timed` vs `instant`: a crash round reveals itself over time and an instant
 * game settles inside the request that places the bet. Blackjack is a third,
 * stateful shape -- a hand is dealt, then the player acts more than once, then
 * the dealer acts. Expressing it as `resolveBet` would either have to invent the
 * player's decisions or settle the hand before they were made.
 *
 * What it *does* inherit is fairness. The shoe is a deterministic permutation of
 * a canonical 52-card deck derived from the same per-bet HMAC commitment the
 * crash, slot and roulette engines use (`HMAC(serverSeed, clientSeed:nonce:deck:n)`),
 * so a hand can be replayed from the seeds recorded against it. No card is ever
 * chosen at the moment it is dealt; the whole order is fixed before the first
 * card is shown.
 *
 * Rules implemented (v1): dealer stands on every 17 (including soft 17); a
 * natural pays 3:2; equal totals push; no split, double, insurance or surrender.
 * The house edge is therefore a property of the rules, not a percentage applied
 * to a payout -- applying the platform's 1% `houseEdge` on top would break the
 * canonical 3:2 and 1:1 prices a player is shown.
 */

export const DECK_SIZE = 52;

/** Rank index 0-12 maps to 2..10, J, Q, K, A. */
export const RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"] as const;
export const SUITS = ["♠", "♥", "♦", "♣"] as const;

export interface Card {
  rank: string;
  suit: string;
  /** 2-10 for pip cards, 10 for faces, 11 for an ace (before soft reduction). */
  value: number;
}

export interface HandValue {
  /** best total <= 21 where possible, otherwise the bust total */
  total: number;
  /** true when an ace is still being counted as 11 */
  soft: boolean;
}

export type BlackjackResult = "won" | "lost" | "push";

export interface HandResolution {
  result: BlackjackResult;
  /** total multiplier: 2.5 natural, 2 win, 1 push, 0 loss */
  multiplier: number;
}

/** A card index 0-51: rank * 4 + suit, so every card appears exactly once. */
export function cardFromIndex(index: number): Card {
  if (!Number.isInteger(index) || index < 0 || index >= DECK_SIZE) {
    throw new Error(`blackjack: card index must be an integer 0-51, got ${String(index)}`);
  }
  const rank = Math.floor(index / 4);
  const suit = index % 4;
  return {
    rank: RANKS[rank]!,
    suit: SUITS[suit]!,
    value: rankValue(rank),
  };
}

/** 2..10 for the pip ranks, 10 for J/Q/K, 11 for the ace. */
export function rankValue(rankIndex: number): number {
  if (rankIndex < 0 || rankIndex > 12) throw new Error(`blackjack: rank index out of range: ${rankIndex}`);
  if (rankIndex <= 8) return rankIndex + 2;
  if (rankIndex <= 11) return 10;
  return 11;
}

/**
 * The shuffled shoe, derived only from the published commitment.
 *
 * Fisher-Yates, with each index taken from a 32-bit window of an HMAC stream and
 * rejection-sampled so the modulo cannot bias the shuffle. A biased shoe is a
 * fairness bug that no hand-level test would notice, so it is avoided by
 * construction rather than measured. Each counter value produces a fresh 32-byte
 * digest; a 52-card shuffle consumes at most 51 u32 words, so ~7 digests.
 */
export function deriveDeck(serverSeed: string, clientSeed: string, nonce: number): number[] {
  const deck = Array.from({ length: DECK_SIZE }, (_, i) => i);
  let counter = 0;
  let buffer = Buffer.from(hmacSha256Hex(serverSeed, `${clientSeed}:${nonce}:deck:${counter}`), "hex");
  let offset = 0;

  const nextWord = (): number => {
    if (offset + 4 > buffer.length) {
      counter += 1;
      buffer = Buffer.from(hmacSha256Hex(serverSeed, `${clientSeed}:${nonce}:deck:${counter}`), "hex");
      offset = 0;
    }
    const word = buffer.readUInt32BE(offset);
    offset += 4;
    return word;
  };

  for (let i = deck.length - 1; i > 0; i--) {
    const n = i + 1;
    // largest multiple of n that fits in a u32; anything above it is discarded
    const limit = Math.floor(0x1_0000_0000 / n) * n;
    let word = nextWord();
    while (word >= limit) word = nextWord();
    const j = word % n;
    const swap = deck[i]!;
    deck[i] = deck[j]!;
    deck[j] = swap;
  }
  return deck;
}

/**
 * Best total for a hand, reducing aces from 11 to 1 only when needed.
 *
 * `soft` means at least one ace is still counted as 11 -- 17 from A+6 is soft 17,
 * which matters because the dealer stands on it.
 */
export function handValue(cards: number[]): HandValue {
  let total = 0;
  let aces = 0;
  for (const card of cards) {
    const rank = Math.floor(card / 4);
    if (rank === 12) {
      total += 11;
      aces += 1;
    } else {
      total += rank <= 8 ? rank + 2 : 10;
    }
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces -= 1;
  }
  return { total, soft: aces > 0 };
}

/** A two-card 21: an ace plus any ten-value card. */
export function isNatural(cards: number[]): boolean {
  return cards.length === 2 && handValue(cards).total === 21;
}

export interface InitialDeal {
  playerCards: number[];
  dealerCards: number[];
  /** how many cards of the shoe have been consumed */
  deckIndex: number;
}

/**
 * Deal the opening hands, alternating so the order is unambiguous.
 *
 * Player, dealer, player, dealer -- the classic deal. The order is fixed here
 * rather than derived per call, because a verification tool has to know which
 * card went where.
 */
export function dealInitialHands(deck: number[]): InitialDeal {
  if (deck.length < 4) throw new Error("blackjack: a deck must hold at least four cards");
  return {
    playerCards: [deck[0]!, deck[2]!],
    dealerCards: [deck[1]!, deck[3]!],
    deckIndex: 4,
  };
}

/**
 * The natural-vs-natural settlement, or `null` when neither hand is a natural.
 *
 * A natural is settled before the player acts: paying 3:2 on a hand the player is
 * then allowed to hit would let them take a certain win and keep playing it. When
 * the dealer also has a natural the hand pushes, which is the only case where a
 * natural does not win.
 */
export function resolveNatural(playerCards: number[], dealerCards: number[]): HandResolution | null {
  const playerNatural = isNatural(playerCards);
  const dealerNatural = isNatural(dealerCards);
  if (!playerNatural && !dealerNatural) return null;
  if (playerNatural && dealerNatural) return { result: "push", multiplier: 1 };
  if (playerNatural) return { result: "won", multiplier: 2.5 };
  return { result: "lost", multiplier: 0 };
}

/**
 * Let the dealer play: draw until standing on 17 or busting.
 *
 * Stands on *all* 17s, including soft 17 (A+6). Hitting soft 17 is a different
 * game with a different house edge; the choice is recorded here once rather than
 * being re-decided per call.
 */
export function playDealer(
  dealerCards: number[],
  deck: number[],
  deckIndex: number,
): { dealerCards: number[]; deckIndex: number } {
  const cards = [...dealerCards];
  let index = deckIndex;
  while (handValue(cards).total < 17) {
    const card = deck[index];
    if (card === undefined) throw new Error("blackjack: the shoe ran out while the dealer was drawing");
    cards.push(card);
    index += 1;
  }
  return { dealerCards: cards, deckIndex: index };
}

/**
 * Compare final totals. The player's hand is assumed not to be bust here; a bust
 * is settled on the hit that caused it, before the dealer acts at all.
 */
export function resolveStand(playerCards: number[], dealerCards: number[]): HandResolution {
  const player = handValue(playerCards).total;
  const dealer = handValue(dealerCards).total;
  if (player > 21) return { result: "lost", multiplier: 0 };
  if (dealer > 21) return { result: "won", multiplier: 2 };
  if (player > dealer) return { result: "won", multiplier: 2 };
  if (player < dealer) return { result: "lost", multiplier: 0 };
  return { result: "push", multiplier: 1 };
}

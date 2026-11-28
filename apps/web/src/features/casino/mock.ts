/**
 * Mock content for the premium Las Vegas casino landing experience.
 *
 * Everything here is fictional demo content: names, jackpots, RTP figures and
 * promos are stage dressing for the design. No route, balance or payout in this
 * module touches the real backend or real money.
 */

export interface CasinoGame {
  code: string;
  name: string;
  emoji: string;
  tagline: string;
  description: string;
  gradient: string;
  rtp: string;
}

export const CASINO_GAMES: readonly CasinoGame[] = [
  {
    code: "poker",
    name: "Royal Flush Poker",
    emoji: "♠️",
    tagline: "High-stakes Hold'em nights",
    description: "Seven-card tables with cinematic blinds and table-side dealers.",
    gradient: "linear-gradient(135deg, var(--casino-purple), var(--casino-red))",
    rtp: "96.8%",
  },
  {
    code: "blackjack",
    name: "Blackjack Vault",
    emoji: "🃏",
    tagline: "Six-deck shoe, golden dealer",
    description: "A vault-themed shoe with gold chips and insured payouts.",
    gradient: "linear-gradient(135deg, var(--casino-gold) 0%, var(--casino-red-deep) 100%)",
    rtp: "99.5%",
  },
  {
    code: "roulette",
    name: "Neon Roulette",
    emoji: "🎡",
    tagline: "Electric wheel, neon rail",
    description: "European wheel with a glowing rail and live croupier commentary.",
    gradient: "linear-gradient(135deg, var(--casino-red) 0%, var(--casino-purple) 100%)",
    rtp: "97.3%",
  },
  {
    code: "slots",
    name: "Slot Machines",
    emoji: "🎰",
    tagline: "Progressive jackpot reels",
    description: "Three-reel neon reels feeding one shared glittering jackpot.",
    gradient: "linear-gradient(135deg, var(--casino-gold) 0%, var(--casino-purple) 100%)",
    rtp: "94.1%",
  },
  {
    code: "baccarat",
    name: "Baccarat Royale",
    emoji: "♦️",
    tagline: "Private rooms, high roller tables",
    description: "Mini and standard tables for high-roller play in velvet rooms.",
    gradient: "linear-gradient(135deg, var(--casino-purple) 0%, var(--casino-velvet) 100%)",
    rtp: "98.8%",
  },
  {
    code: "wheel",
    name: "Lucky Wheel",
    emoji: "🎡",
    tagline: "Wheel of fortune finale",
    description: "A glowing wheel finale for last-man-standing showdowns.",
    gradient: "linear-gradient(135deg, var(--casino-red) 0%, var(--casino-gold) 100%)",
    rtp: "95.6%",
  },
];

export interface CasinoPromo {
  id: string;
  title: string;
  body: string;
  tag: string;
  emoji: string;
  gradient: string;
}

export const PROMOS: readonly CasinoPromo[] = [
  {
    id: "welcome",
    title: "Welcome Bonus",
    body: "Claim 1,000 fictional demo credits plus a free spin on your first visit in the City of Lights.",
    tag: "New player",
    emoji: "🎁",
    gradient: "linear-gradient(135deg, var(--casino-gold-bright) 0%, var(--casino-gold) 45%, var(--casino-gold-deep) 100%)",
  },
  {
    id: "daily",
    title: "Daily Rewards",
    body: "A fresh neon pack every local midnight. Streaks unlock bigger multipliers.",
    tag: "Every day",
    emoji: "🌅",
    gradient: "linear-gradient(135deg, color-mix(in srgb, var(--casino-red) 60%, var(--casino-ink)) 0%, var(--casino-red-deep) 100%)",
  },
  {
    id: "vip",
    title: "VIP Membership",
    body: "Gold-tier perks: priority tables, private rooms and dedicated host.",
    tag: "Loyalty",
    emoji: "👑",
    gradient: "linear-gradient(135deg, var(--casino-gold-bright) 0%, var(--casino-purple) 100%)",
  },
  {
    id: "lucky",
    title: "Lucky Spin",
    body: "One free spin daily on the wheel — every spin buys a second chance.",
    tag: "Free play",
    emoji: "🎡",
    gradient: "linear-gradient(135deg, var(--casino-gold) 0%, var(--info) 100%)",
  },
  {
    id: "neon",
    title: "Special Events",
    body: "Weekend-only double gold multipliers across every table in the house.",
    tag: "Limited time",
    emoji: "✨",
    gradient: "linear-gradient(135deg, var(--casino-red) 0%, var(--casino-purple) 100%)",
  },
];

export interface VipTier {
  name: string;
  emoji: string;
  price: string;
  headline: string;
  color: string;
  benefits: readonly string[];
}

export const VIP_TIERS: readonly VipTier[] = [
  {
    name: "Silver",
    emoji: "🥈",
    price: "$25 / month",
    headline: "The regular floor",
    color: "var(--casino-ink-soft)",
    benefits: ["Weekly cashback", "Standard tournaments"],
  },
  {
    name: "Gold",
    emoji: "🥇",
    price: "$99 / month",
    headline: "The gold card",
    color: "var(--casino-gold)",
    benefits: ["Monthly rakeback", "Private rooms", "Dedicated host"],
  },
  {
    name: "Platinum",
    emoji: "💠",
    price: "$299 / month",
    headline: "Platinum tier",
    color: "var(--casino-purple)",
    benefits: ["Weekly rakeback", "High roller tables", "Luxury suite"],
  },
  {
    name: "Diamond",
    emoji: "💎",
    price: "$999 / month",
    headline: "The penthouse",
    color: "var(--casino-gold)",
    benefits: ["Unlimited rakeback", "Penthouse suite", "Concierge service"],
  },
];

export interface LiveWin {
  id: string;
  player: string;
  game: string;
  multiplier: number;
  payout: string;
}

/** Fictional live-win feed for the marquee. */
export const LIVE_WINS: readonly LiveWin[] = [
  { id: "lw-1", player: "nova_pilot", game: "Royal Flush Poker", multiplier: 4.2, payout: "840.00" },
  { id: "lw-2", player: "skyline_sam", game: "Slot Machines", multiplier: 12.5, payout: "2,150.00" },
  { id: "lw-3", player: "violet_vip", game: "Blackjack Vault", multiplier: 3.1, payout: "310.00" },
  { id: "lw-4", player: "midnight_mara", game: "Neon Roulette", multiplier: 6.75, payout: "675.00" },
  { id: "lw-5", player: "gold_griffin", game: "Lucky Wheel", multiplier: 8.4, payout: "1,680.00" },
  { id: "lw-6", player: "emerald_eye", game: "Baccarat Royale", multiplier: 2.9, payout: "290.00" },
];

/** Animated jackpot pool the hero counter drifts around. */
export const JACKPOT_POOL = 2485953.12;

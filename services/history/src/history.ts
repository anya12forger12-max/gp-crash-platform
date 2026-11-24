import Decimal from "decimal.js";

/**
 * Bet lifecycle as recorded in the history read model.
 *
 * "placed" belongs here: the column, the shared `BetStatus` in @gp/shared-types,
 * and every query in the repository all know about it -- bets are recorded when
 * placed and updated when settled. This type omitted it, so a not-yet-settled
 * bet could not be recorded through the service's own typed API even though the
 * database and the analytics both expect those rows to exist. A narrower type
 * than the data is a lie that TypeScript then propagates into every caller.
 */
export type BetStatus = "placed" | "cashed_out" | "lost" | "cancelled";

export function isBetStatus(value: unknown): value is BetStatus {
  return (
    value === "placed" || value === "cashed_out" || value === "lost" || value === "cancelled"
  );
}

/**
 * Mask a username for the leaderboard (02_API.md: "masked username"). Keeps the
 * first and last character so players can still recognise themselves, and never
 * exposes a short name in full.
 *
 *   "alice"   -> "a***e"
 *   "ab"      -> "a*"
 *   "a"       -> "*"
 */
export function maskUsername(username: string | null | undefined): string {
  const name = (username ?? "").trim();
  if (name.length === 0) return "***";
  if (name.length === 1) return "*";
  if (name.length === 2) return `${name[0]}*`;
  return `${name[0]}${"*".repeat(Math.min(5, name.length - 2))}${name[name.length - 1]}`;
}

export type LeaderboardPeriod = "daily" | "weekly";

/**
 * UTC window for a period as a half-open range [from, to) covering whole UTC
 * days: `to` is the start of *tomorrow*, so the current day is included.
 *
 * Anchoring `to` at today's start (rather than tomorrow's) made a daily window
 * of [today, today) — empty, so the daily leaderboard could never return a row.
 */
export function periodWindow(period: LeaderboardPeriod, now: Date): { from: Date; to: Date } {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const days = period === "weekly" ? 7 : 1;
  const startOfToday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const to = new Date(startOfToday + DAY_MS);
  return { from: new Date(startOfToday - (days - 1) * DAY_MS), to };
}

export interface LeaderboardEntry {
  rank: number;
  /** Public boards never carry a raw user id: it is an account identifier. */
  username: string;
  totalPayout: string;
  bestMultiplier: string;
  /** server-computed from the caller's x-user-id, never supplied by the client */
  isSelf?: boolean;
  /** category-specific figures, present on the categorised board */
  totalWagered?: string;
  bets?: number;
  bestStreak?: number;
}

interface RankOptions {
  limit?: number;
  mask?: boolean;
  /** caller's user id, supplied by the gateway; used only to compute isSelf */
  viewerUserId?: string;
}

function withSelf(
  row: { userId: string },
  viewerUserId: string | undefined,
): { isSelf?: boolean } {
  // No viewer (anonymous request) means no isSelf field at all, rather than a
  // misleading `false` for every row.
  return viewerUserId ? { isSelf: row.userId === viewerUserId } : {};
}

/**
 * Rank winners by total payout. Ties are broken by best multiplier then by
 * userId so the ordering is deterministic — an unstable leaderboard makes the
 * "you are ranked Nth" label flicker between refreshes.
 */
export function rankWinners(
  rows: Array<{ userId: string; username: string | null; totalPayout: string; bestMultiplier: string | null }>,
  options: RankOptions = {},
): LeaderboardEntry[] {
  const toNum = (v: string | null | undefined): number => {
    if (v === null || v === undefined || v === "") return 0;
    try {
      const d = new Decimal(v);
      return d.isFinite() ? d.toNumber() : 0;
    } catch {
      return 0;
    }
  };

  const sorted = [...rows]
    .filter((r) => toNum(r.totalPayout) > 0)
    .sort((a, b) => {
      const byPayout = toNum(b.totalPayout) - toNum(a.totalPayout);
      if (byPayout !== 0) return byPayout;
      const byMultiplier = toNum(b.bestMultiplier) - toNum(a.bestMultiplier);
      if (byMultiplier !== 0) return byMultiplier;
      return a.userId.localeCompare(b.userId);
    })
    .slice(0, options.limit ?? 50);

  const mask = options.mask ?? true;
  return sorted.map((r, i) => ({
    rank: i + 1,
    ...withSelf(r, options.viewerUserId),
    username: mask ? maskUsername(r.username) : (r.username ?? "***"),
    totalPayout: r.totalPayout,
    bestMultiplier: r.bestMultiplier ?? "0.00",
  }));
}

/**
 * Mask a pre-ordered set of leaderboard rows WITHOUT re-sorting or filtering.
 *
 * `rankWinners` cannot be reused for a categorised board: it filters to
 * `totalPayout > 0` and re-sorts by payout, which silently overrides the
 * category the caller asked for -- a "most wagered" or "win streak" board would
 * come back ordered by winnings. Ordering is the query's job; masking is this
 * function's job.
 */
export function maskOrdered(
  rows: Array<{
    userId: string;
    username: string | null;
    totalPayout: string;
    bestMultiplier: string | null;
    totalWagered?: string;
    bets?: number;
    bestStreak?: number;
  }>,
  options: RankOptions = {},
): LeaderboardEntry[] {
  const mask = options.mask ?? true;
  return rows.map((r, i) => ({
    rank: i + 1,
    ...withSelf(r, options.viewerUserId),
    username: mask ? maskUsername(r.username) : (r.username ?? "***"),
    totalPayout: r.totalPayout,
    bestMultiplier: r.bestMultiplier ?? "0.00",
    ...(r.totalWagered === undefined ? {} : { totalWagered: r.totalWagered }),
    ...(r.bets === undefined ? {} : { bets: r.bets }),
    ...(r.bestStreak === undefined ? {} : { bestStreak: r.bestStreak }),
  }));
}

/** Net result across a set of bets: sum(payout) - sum(amount). */
export function summarise(rows: Array<{ amount: string; payout: string }>): {
  totalWagered: string;
  totalPayout: string;
  net: string;
} {
  let wagered = new Decimal(0);
  let payout = new Decimal(0);
  for (const row of rows) {
    try {
      wagered = wagered.plus(new Decimal(row.amount || "0"));
    } catch { /* skip malformed */ }
    try {
      payout = payout.plus(new Decimal(row.payout || "0"));
    } catch { /* skip malformed */ }
  }
  return {
    totalWagered: wagered.toFixed(8),
    totalPayout: payout.toFixed(8),
    net: payout.minus(wagered).toFixed(8),
  };
}

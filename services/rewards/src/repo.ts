import type { Pool } from "pg";
import type { MilestoneMetric, PlayerProgress, RewardDefinition, RewardKind } from "./eligibility.js";

/**
 * Persistence for the rewards programme.
 *
 * Two things are load-bearing here and both exist because the obvious version is
 * wrong under concurrency:
 *
 *   * `applyBetMetrics` claims the event-bus envelope id in the same transaction
 *     as the counter update. The bus is at-least-once, and a milestone is a
 *     liability: an unclaimed redelivery used to advance progress twice.
 *   * `insertClaim` is the idempotency boundary. The unique constraint on
 *     (user_id, reward_code, period_key) is what actually prevents double
 *     payment; the service checks first, but two concurrent taps can both pass a
 *     check, and only the database can settle that race.
 */

export interface BetMetricsEvent {
  /** event-bus envelope id; when present, replay is rejected atomically with the update */
  eventId?: string;
  userId: string;
  game: string;
  amount: string;
  payout: string;
  /** the game engine's own record of the best multiplier seen, if it sends one */
  bestMultiplier?: string;
  /** consecutive wins, from the engine, when available */
  bestStreak?: number;
  won: boolean;
  at: string;
}

export interface RewardClaimRow {
  id: string;
  userId: string;
  rewardCode: string;
  periodKey: string;
  kind: RewardKind;
  amount: string;
  walletReference: string | null;
  createdAt: string;
}

export interface RewardsRepository {
  listActiveRewards(): Promise<RewardDefinition[]>;
  findReward(code: string): Promise<RewardDefinition | null>;
  getProgress(userId: string): Promise<PlayerProgress>;
  /** returns true when the event advanced the player's figures */
  applyBetMetrics(event: BetMetricsEvent): Promise<boolean>;
  /** replace the distinct-games count with an authoritative one from history */
  syncDistinctGames(userId: string, count: number): Promise<void>;
  /** bump a counter not derived from bets, e.g. deposits or referrals */
  incrementMetric(userId: string, metric: "deposit_count" | "referrals", by?: number): Promise<void>;
  hasClaimed(userId: string, rewardCode: string, periodKey: string): Promise<boolean>;
  /**
   * Optional batched form of hasClaimed. The progress screen asks about every
   * active reward at once; one query beats one round trip per tile. Callers
   * must fall back to hasClaimed when a test double does not implement it.
   */
  claimedKeys?(userId: string): Promise<Set<string>>;
  /** false when the claim already existed, i.e. a replay rather than a new claim */
  insertClaim(input: {
    userId: string;
    rewardCode: string;
    periodKey: string;
    kind: RewardKind;
    amount: string;
    walletReference: string | null;
  }): Promise<boolean>;
  listClaims(userId: string, limit: number): Promise<RewardClaimRow[]>;
}

interface DefinitionRow {
  code: string;
  name: string;
  description: string | null;
  kind: RewardKind;
  metric: MilestoneMetric;
  target: string;
  amount: string | null;
  repeatable: boolean;
  active: boolean;
}

function toDefinition(row: DefinitionRow): RewardDefinition {
  return {
    code: row.code,
    name: row.name,
    description: row.description ?? "",
    kind: row.kind,
    metric: row.metric,
    target: row.target,
    ...(row.amount === null ? {} : { amount: row.amount }),
    repeatable: row.repeatable,
    active: row.active,
  };
}

const METRIC_COLUMNS: Record<MilestoneMetric, string> = {
  bets_placed: "bets_placed",
  total_wagered: "total_wagered",
  distinct_games: "distinct_games",
  winning_bets: "winning_bets",
  deposit_count: "deposit_count",
  referrals: "referrals",
  best_multiplier: "best_multiplier",
};

const DEFINITION_COLUMNS = `code, name, description, kind, metric, target::text AS target,
       amount::text AS amount, repeatable, active`;

export class PgRewardsRepository implements RewardsRepository {
  constructor(private readonly pool: Pool) {}

  async listActiveRewards(): Promise<RewardDefinition[]> {
    const res = await this.pool.query<DefinitionRow>(
      `SELECT ${DEFINITION_COLUMNS} FROM reward_definitions WHERE active ORDER BY code`,
    );
    return res.rows.map(toDefinition);
  }

  async findReward(code: string): Promise<RewardDefinition | null> {
    const res = await this.pool.query<DefinitionRow>(
      `SELECT ${DEFINITION_COLUMNS} FROM reward_definitions WHERE code = $1`,
      [code],
    );
    return res.rows[0] ? toDefinition(res.rows[0]) : null;
  }

  async getProgress(userId: string): Promise<PlayerProgress> {
    const res = await this.pool.query<{
      bets_placed: number;
      total_wagered: string;
      distinct_games: number;
      winning_bets: number;
      deposit_count: number;
      referrals: number;
      best_multiplier: string;
      best_streak: number;
    }>(
      `SELECT bets_placed, total_wagered::text, distinct_games, winning_bets,
              deposit_count, referrals, best_multiplier::text, best_streak
         FROM player_progress WHERE user_id = $1`,
      [userId],
    );
    const row = res.rows[0];
    if (!row) {
      return {
        userId,
        values: {
          bets_placed: "0",
          total_wagered: "0",
          distinct_games: "0",
          winning_bets: "0",
          deposit_count: "0",
          referrals: "0",
        },
        bestMultiplier: "0",
        bestStreak: 0,
      };
    }
    return {
      userId,
      values: {
        bets_placed: String(row.bets_placed),
        total_wagered: row.total_wagered,
        distinct_games: String(row.distinct_games),
        winning_bets: String(row.winning_bets),
        deposit_count: String(row.deposit_count),
        referrals: String(row.referrals),
      },
      bestMultiplier: row.best_multiplier,
      bestStreak: row.best_streak,
    };
  }

  /**
   * Fold one settled bet into the player's progress.
   *
   * Counters are incremented once per envelope id: the event bus is at-least-once,
   * so a redelivery must not advance a milestone twice. The best-of figures use
   * GREATEST so a stale event cannot lower them. `distinct_games` is the exception:
   * it needs the set of games a player has
   * touched, so a scalar column cannot express it. It is derived from the
   * history service's own record rather than guessed here -- see
   * `syncDistinctGames`, which is called with an authoritative count.
   */
  private async foldBetMetrics(q: { query(sql: string, values: unknown[]): Promise<{ rowCount: number | null }> }, event: BetMetricsEvent): Promise<boolean> {
    const res = await q.query(
      `INSERT INTO player_progress
         (user_id, bets_placed, total_wagered, winning_bets, best_multiplier, best_streak)
       VALUES ($1, 1, $2::numeric, $3, GREATEST($4, 0)::numeric, GREATEST($5, 0))
       ON CONFLICT (user_id) DO UPDATE SET
         bets_placed    = player_progress.bets_placed + 1,
         total_wagered  = player_progress.total_wagered + EXCLUDED.total_wagered,
         winning_bets   = player_progress.winning_bets + EXCLUDED.winning_bets,
         best_multiplier = GREATEST(player_progress.best_multiplier, EXCLUDED.best_multiplier),
         best_streak     = GREATEST(player_progress.best_streak, EXCLUDED.best_streak),
         updated_at      = now()
       RETURNING user_id`,
      [event.userId, event.amount, event.won ? 1 : 0, event.bestMultiplier ?? "0", event.bestStreak ?? 0],
    );
    return res.rowCount === 1;
  }

  async applyBetMetrics(event: BetMetricsEvent): Promise<boolean> {
    if (!event.eventId) return this.foldBetMetrics(this.pool, event);

    // The claim on the envelope id and the counter update must commit together:
    // a mark that lands first would lose the event on a crash, a mark that lands
    // last would pay twice. Both statements share one transaction.
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const claimed = await client.query(
        `INSERT INTO processed_bet_events (event_id) VALUES ($1)
         ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
        [event.eventId],
      );
      if (!claimed.rows[0]) {
        await client.query("ROLLBACK");
        return false;
      }
      const applied = await this.foldBetMetrics(client, event);
      await client.query("COMMIT");
      return applied;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Replace the distinct-games count with an authoritative one.
   *
   * Kept separate because only the history service knows which games a player
   * has actually settled a bet in; the game service cannot tell, and counting
   * distinct names of the events that happened to arrive would make the
   * "Well Rounded" milestone depend on delivery rather than on play.
   */
  async syncDistinctGames(userId: string, count: number): Promise<void> {
    await this.pool.query(
      `INSERT INTO player_progress (user_id, distinct_games) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE
         SET distinct_games = GREATEST(player_progress.distinct_games, EXCLUDED.distinct_games),
             updated_at = now()`,
      [userId, Math.max(0, Math.trunc(count))],
    );
  }

  /** Bump a counter that is not derived from bets, e.g. deposits or referrals. */
  async incrementMetric(userId: string, metric: "deposit_count" | "referrals", by = 1): Promise<void> {
    const column = METRIC_COLUMNS[metric];
    await this.pool.query(
      `INSERT INTO player_progress (user_id, ${column}) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE
         SET ${column} = player_progress.${column} + $2, updated_at = now()`,
      [userId, by],
    );
  }

  async hasClaimed(userId: string, rewardCode: string, periodKey: string): Promise<boolean> {
    const res = await this.pool.query(
      `SELECT 1 FROM reward_claims WHERE user_id = $1 AND reward_code = $2 AND period_key = $3`,
      [userId, rewardCode, periodKey],
    );
    return res.rowCount !== 0;
  }

  async claimedKeys(userId: string): Promise<Set<string>> {
    const res = await this.pool.query<{ reward_code: string; period_key: string }>(
      `SELECT reward_code, period_key FROM reward_claims WHERE user_id = $1`,
      [userId],
    );
    return new Set(res.rows.map((row) => `${row.reward_code}:${row.period_key}`));
  }

  /**
   * Insert a claim, or report that it already existed.
   *
   * ON CONFLICT DO NOTHING returning no row is the signal, so a double tap is
   * settled by the database rather than by a check that two requests can both
   * pass.
   */
  async insertClaim(input: {
    userId: string;
    rewardCode: string;
    periodKey: string;
    kind: RewardKind;
    amount: string;
    walletReference: string | null;
  }): Promise<boolean> {
    const res = await this.pool.query(
      `INSERT INTO reward_claims (user_id, reward_code, period_key, kind, amount, wallet_reference)
       VALUES ($1, $2, $3, $4, $5::numeric, $6)
       ON CONFLICT (user_id, reward_code, period_key) DO NOTHING
       RETURNING id`,
      [input.userId, input.rewardCode, input.periodKey, input.kind, input.amount, input.walletReference],
    );
    return res.rowCount === 1;
  }

  async listClaims(userId: string, limit: number): Promise<RewardClaimRow[]> {
    const res = await this.pool.query<{
      id: string;
      user_id: string;
      reward_code: string;
      period_key: string;
      kind: RewardKind;
      amount: string;
      wallet_reference: string | null;
      created_at: Date;
    }>(
      `SELECT id, user_id, reward_code, period_key, kind,
              amount::text, wallet_reference, created_at
         FROM reward_claims WHERE user_id = $1
        ORDER BY created_at DESC LIMIT $2`,
      [userId, limit],
    );
    return res.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      rewardCode: r.reward_code,
      periodKey: r.period_key,
      kind: r.kind,
      amount: r.amount,
      walletReference: r.wallet_reference,
      createdAt: r.created_at.toISOString(),
    }));
  }
}

import { createHmac } from "node:crypto";
import type { Pool } from "pg";
import { toStreamKey } from "@gp/event-bus";
import { rgDecisionCacheKey, rgGatewayCachePattern } from "@gp/config";

/**
 * Exclusions, limits and attestations.
 *
 * The single most important property here is that a control lives in ONE place
 * and is consulted by everything, rather than each service re-implementing
 * "is this player excluded?". A limit that one service forgot to check is not a
 * control. Read paths go through the gateway; the wallet re-checks independently
 * because it is where money moves.
 */

export type ExclusionType = "self_exclusion" | "cooling_off";

/** Runtime list and type from one source, so the write route can validate it. */
export const ATTESTATION_STATUSES = ["unverified", "pending", "verified", "rejected"] as const;
export type AttestationStatus = (typeof ATTESTATION_STATUSES)[number];

export interface Exclusion {
  id: string;
  userId: string;
  type: ExclusionType;
  reason: string | null;
  startsAt: string;
  /** null for a permanent self-exclusion */
  endsAt: string | null;
  /** who set it: the player, or an operator action (always recorded) */
  setBy: string;
  createdAt: string;
  /** only present on an erased suppression: a non-reversible token, not an id */
  erasedUserKey?: string | null;
}

export interface Limits {
  userId: string;
  /** rolling-window deposit cap, or null for "use the platform default" */
  depositLimit: string | null;
  /** rolling-window loss cap; reaching it stops further play */
  lossLimit: string | null;
  sessionLimitMinutes: number | null;
  updatedAt: string;
}

export interface Attestation {
  userId: string;
  ageStatus: AttestationStatus;
  /** the age band asserted, not the DOB: storing a DOB is a KYC data problem */
  ageBand: string | null;
  kycStatus: AttestationStatus;
  kycReference: string | null;
  updatedAt: string;
}

export interface ResponsibleGamingRepository {
  activeExclusion(userId: string, at: string): Promise<Exclusion | null>;
  createExclusion(input: {
    userId: string;
    type: ExclusionType;
    reason?: string | null;
    startsAt: string;
    endsAt: string | null;
    setBy: string;
  }): Promise<Exclusion>;
  listExclusions(userId: string): Promise<Exclusion[]>;
  /** Permanent self-exclusion must not be reversible by any code path. */
  endExclusion(id: string): Promise<boolean>;

  getLimits(userId: string): Promise<Limits | null>;
  upsertLimits(input: Partial<Omit<Limits, "userId" | "updatedAt">> & { userId: string }): Promise<Limits>;

  getAttestation(userId: string): Promise<Attestation | null>;
  setAttestation(input: Partial<Omit<Attestation, "userId" | "updatedAt">> & { userId: string }): Promise<Attestation>;

  /** sum of deposits inside the rolling window, for the limit check */
  depositedSince(userId: string, since: string): Promise<string>;
  /** net loss inside the rolling window */
  netLossSince(userId: string, since: string): Promise<string>;

  /** GDPR right-to-erasure: remove all responsible-gaming records for a user. */
  deleteUser(userId: string): Promise<void>;
}

const EXCLUSION_COLUMNS = `id, user_id AS "userId", exclusion_type AS type, reason, starts_at AS "startsAt",
                           ends_at AS "endsAt", set_by AS "setBy", created_at AS "createdAt"`;

/**
 * Erasure token for an account that must stay excluded after its identifiers
 * are deleted. Keyed by the service secret, so a bare user id cannot be turned
 * into the token by anyone who reads the suppression table.
 */
export function tokeniseUserKey(secret: string, userId: string): string {
  return `rg-erased:${createHmac("sha256", secret).update(userId).digest("hex")}`;
}

const LIMITS_COLUMNS = `user_id AS "userId", deposit_limit::text AS "depositLimit",
                        loss_limit::text AS "lossLimit", session_limit_minutes AS "sessionLimitMinutes",
                        updated_at AS "updatedAt"`;
const ATTESTATION_COLUMNS = `user_id AS "userId", age_status AS "ageStatus", age_band AS "ageBand",
                             kyc_status AS "kycStatus", kyc_reference AS "kycReference",
                             updated_at AS "updatedAt"`;

export class PgResponsibleGamingRepository implements ResponsibleGamingRepository {
  constructor(
    private readonly pool: Pool,
    private readonly erasureSecret: string = process.env.SERVICE_TOKEN ?? "local-rg-erasure-secret",
  ) {}

  async activeExclusion(userId: string, at: string): Promise<Exclusion | null> {
    const res = await this.pool.query<Exclusion>(
      `SELECT ${EXCLUSION_COLUMNS} FROM exclusions
       WHERE (user_id = $1 OR erased_user_key = $3)
         AND starts_at <= $2
         AND (ends_at IS NULL OR ends_at > $2)
       ORDER BY created_at DESC
       LIMIT 1`,
      [userId, at, tokeniseUserKey(this.erasureSecret, userId)],
    );
    return res.rows[0] ?? null;
  }

  async createExclusion(input: {
    userId: string;
    type: ExclusionType;
    reason?: string | null;
    startsAt: string;
    endsAt: string | null;
    setBy: string;
  }): Promise<Exclusion> {
    const res = await this.pool.query<Exclusion>(
      `INSERT INTO exclusions (user_id, exclusion_type, reason, starts_at, ends_at, set_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING ${EXCLUSION_COLUMNS}`,
      [input.userId, input.type, input.reason ?? null, input.startsAt, input.endsAt, input.setBy],
    );
    return res.rows[0]!;
  }

  async listExclusions(userId: string): Promise<Exclusion[]> {
    const res = await this.pool.query<Exclusion>(
      `SELECT ${EXCLUSION_COLUMNS} FROM exclusions
        WHERE user_id = $1 OR erased_user_key = $2
        ORDER BY created_at DESC`,
      [userId, tokeniseUserKey(this.erasureSecret, userId)],
    );
    return res.rows;
  }

  async endExclusion(id: string): Promise<boolean> {
    // setting ends_at on a PERMANENT self-exclusion is the one mutation that
    // must never be exposed: a permanent exclusion has a null ends_at and this
    // deliberately refuses to give it one.
    const res = await this.pool.query(
      `UPDATE exclusions SET ends_at = now()
       WHERE id = $1 AND exclusion_type = 'cooling_off' AND ends_at IS NOT NULL`,
      [id],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async getLimits(userId: string): Promise<Limits | null> {
    const res = await this.pool.query<Limits>(
      `SELECT ${LIMITS_COLUMNS} FROM limits WHERE user_id = $1`,
      [userId],
    );
    return res.rows[0] ?? null;
  }

  async upsertLimits(input: Partial<Omit<Limits, "userId" | "updatedAt">> & { userId: string }): Promise<Limits> {
    const res = await this.pool.query<Limits>(
      `INSERT INTO limits (user_id, deposit_limit, loss_limit, session_limit_minutes)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id) DO UPDATE SET
         deposit_limit = COALESCE(EXCLUDED.deposit_limit, limits.deposit_limit),
         loss_limit = COALESCE(EXCLUDED.loss_limit, limits.loss_limit),
         session_limit_minutes = COALESCE(EXCLUDED.session_limit_minutes, limits.session_limit_minutes),
         updated_at = now()
       RETURNING ${LIMITS_COLUMNS}`,
      [input.userId, input.depositLimit ?? null, input.lossLimit ?? null, input.sessionLimitMinutes ?? null],
    );
    return res.rows[0]!;
  }

  async getAttestation(userId: string): Promise<Attestation | null> {
    const res = await this.pool.query<Attestation>(
      `SELECT ${ATTESTATION_COLUMNS} FROM attestations WHERE user_id = $1`,
      [userId],
    );
    return res.rows[0] ?? null;
  }

  async setAttestation(
    input: Partial<Omit<Attestation, "userId" | "updatedAt">> & { userId: string },
  ): Promise<Attestation> {
    /**
     * Two constraints shape this statement, and the obvious version violated
     * both:
     *
     *  * `age_status` and `kyc_status` are NOT NULL with default 'unverified'
     *    (migration 001). Passing an explicit NULL for an unset field -- as the
     *    first version did -- overrides the column default on INSERT and the
     *    database rejects the row, so `POST /v1/internal/attestation` answered
     *    500 for every partial update (found live: attesting only `ageStatus`
     *    and `ageBand`).
     *  * the UPDATE must not read `EXCLUDED.<col>` for an unset field: a
     *    column omitted from the INSERT carries its DEFAULT into EXCLUDED, so
     *    'unverified' would overwrite a previously verified status.
     *
     * Referencing the parameter again on the conflict side gives the intended
     * meaning of "unset": keep what the row already has, and let the column
     * default fill what the row has never had. This is exactly what the fake
     * repository in this service's unit tests implements
     * (`input.x ?? prev?.x ?? "unverified"`), which is why the unit suite
     * stayed green while the real database refused the write.
     */
    const res = await this.pool.query<Attestation>(
      `INSERT INTO attestations (user_id, age_status, age_band, kyc_status, kyc_reference)
       VALUES ($1, COALESCE($2, 'unverified'), $3, COALESCE($4, 'unverified'), $5)
       ON CONFLICT (user_id) DO UPDATE SET
         age_status = COALESCE($2, attestations.age_status),
         age_band = COALESCE($3, attestations.age_band),
         kyc_status = COALESCE($4, attestations.kyc_status),
         kyc_reference = COALESCE($5, attestations.kyc_reference),
         updated_at = now()
       RETURNING ${ATTESTATION_COLUMNS}`,
      [input.userId, input.ageStatus ?? null, input.ageBand ?? null, input.kycStatus ?? null, input.kycReference ?? null],
    );
    return res.rows[0]!;
  }

  async depositedSince(userId: string, since: string): Promise<string> {
    const res = await this.pool.query<{ total: string | null }>(
      /**
       * Schema-qualified on purpose.
       *
       * `wallet_transactions` belongs to the wallet service's schema. This
       * service's own search_path is `responsible_gaming`, so the unqualified
       * name resolved to nothing and the query threw -- which meant
       * `gather()` threw, which meant `POST /v1/internal/check` returned 500,
       * which meant the gateway (correctly, fail-closed) refused EVERY
       * authenticated request. A total outage that looked like a working
       * security posture.
       *
       * The coupling to another service's table is deliberate: deposit and loss
       * figures are needed to enforce a loss limit, and routing them through an
       * HTTP call to the wallet would put the wallet's availability in front of
       * a player-safety control -- a control that has to keep working when the
       * thing it monitors does not. The cost of that choice is that this
       * schema name is now load-bearing, which is why it is stated rather than
       * implied.
       *
       * The join is equally load-bearing and equally easy to get wrong: the
       * transaction table is keyed by `wallet_id`, not by `user_id`, so a query
       * that filters on `user_id` fails with "column user_id does not exist" --
       * the same 500, from a second independent cause.
       */
      `SELECT COALESCE(SUM(t.amount), 0)::text AS total
         FROM wallet.wallet_transactions t
         JOIN wallet.wallets w ON w.id = t.wallet_id
        WHERE w.user_id = $1 AND t.type = 'deposit' AND t.created_at >= $2::timestamptz`,
      [userId, since],
    );
    return res.rows[0]?.total ?? "0";
  }

  async netLossSince(userId: string, since: string): Promise<string> {
    // Money is signed: bet/withdrawal are negative, payout/refund are positive.
    // A player who staked 100, won 200 and got a 100 refund has NOT lost 400 --
    // summing only |negative| amounts inflated the loss and locked legitimate
    // winners out of play. Sum the signed amounts and invert once in SQL so
    // credits reduce the loss.
    const res = await this.pool.query<{ total: string | null }>(
      /**
       * Schema-qualified on purpose.
       *
       * `wallet_transactions` belongs to the wallet service's schema. This
       * service's own search_path is `responsible_gaming`, so the unqualified
       * name resolved to nothing and the query threw -- which meant
       * `gather()` threw, which meant `POST /v1/internal/check` returned 500,
       * which meant the gateway (correctly, fail-closed) refused EVERY
       * authenticated request. A total outage that looked like a working
       * security posture.
       *
       * The coupling to another service's table is deliberate: deposit and loss
       * figures are needed to enforce a loss limit, and routing them through an
       * HTTP call to the wallet would put the wallet's availability in front of
       * a player-safety control -- a control that has to keep working when the
       * thing it monitors does not. The cost of that choice is that this
       * schema name is now load-bearing, which is why it is stated rather than
       * implied.
       *
       * The join is equally load-bearing and equally easy to get wrong: the
       * transaction table is keyed by `wallet_id`, not by `user_id`, so a query
       * that filters on `user_id` fails with "column user_id does not exist" --
       * the same 500, from a second independent cause.
       */
      `SELECT COALESCE(SUM(-t.amount), 0)::text AS total
         FROM wallet.wallet_transactions t
         JOIN wallet.wallets w ON w.id = t.wallet_id
        WHERE w.user_id = $1
          AND t.type IN ('bet', 'payout', 'withdrawal', 'bet_refund')
          AND t.created_at >= $2::timestamptz`,
      [userId, since],
    );
    return res.rows[0]?.total ?? "0";
  }

  async deleteUser(userId: string): Promise<void> {
    // A permanent self-exclusion is irreversible: erasing the account must not
    // give the player their gambling access back. Keep only the control state,
    // keyed by a token derived from the (now deleted) user id, and erase every
    // free-text field plus the identifier itself.
    await this.pool.query(
      `UPDATE responsible_gaming.exclusions
          SET user_id = NULL,
              erased_user_key = $2,
              reason = NULL,
              set_by = 'erased'
        WHERE user_id = $1
          AND exclusion_type = 'self_exclusion'
          AND ends_at IS NULL`,
      [userId, tokeniseUserKey(this.erasureSecret, userId)],
    );
    // Cooling-offs are temporary and carry no control state after erasure.
    await this.pool.query("DELETE FROM responsible_gaming.exclusions WHERE user_id = $1", [userId]);
    // Limits and attestations are deleted outright: neither is an irreversible
    // control, and the KYC reference may itself be personal data.
    await this.pool.query("DELETE FROM responsible_gaming.limits WHERE user_id = $1", [userId]);
    await this.pool.query("DELETE FROM responsible_gaming.attestations WHERE user_id = $1", [userId]);
  }
}

export interface DecisionCacheRedis {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
  /** ioredis uses SCAN so a large keyspace is never blocked by KEYS. */
  scanStream?(options: { match: string; count?: number }): NodeJS.ReadableStream;
  /** fallback for small clients / test doubles */
  keys?(pattern: string): Promise<string[]>;
}

async function scanCacheKeys(redis: DecisionCacheRedis, pattern: string): Promise<string[]> {
  if (!redis.scanStream) return redis.keys ? redis.keys(pattern) : [];
  const keys: string[] = [];
  const stream = redis.scanStream({ match: pattern, count: 100 });
  await new Promise<void>((resolve, reject) => {
    stream.on("data", (batch: string[]) => keys.push(...batch));
    stream.on("end", () => resolve());
    stream.on("error", (err: unknown) => reject(err));
  });
  return keys;
}

/**
 * Redis-backed decision cache.
 *
 * Caching is what makes enforcement affordable: a check on every request cannot
 * afford a database round trip, but a 15-second cache means a newly-excluded
 * player is stopped within 15 seconds rather than never. Cached negative and
 * positive decisions alike, because the expensive case is a hot account.
 *
 * The service's own key is kept for compatibility, but the KEYS THE GATEWAY
 * ACTUALLY READS are `rg:gw:{userId}:{action}[:{amount}]`. Invalidating only the
 * former let a just-excluded player keep acting on a cached allow.
 */
export class DecisionCache {
  constructor(
    private readonly redis: DecisionCacheRedis,
    private readonly ttlSeconds: number,
  ) {}

  async get(userId: string): Promise<Record<string, unknown> | null> {
    const raw = await this.redis.get(rgDecisionCacheKey(userId));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  async set(userId: string, decision: Record<string, unknown>): Promise<void> {
    await this.redis.set(rgDecisionCacheKey(userId), JSON.stringify(decision), "EX", this.ttlSeconds);
  }

  async invalidate(userId: string): Promise<void> {
    const keys = [...new Set([...(await scanCacheKeys(this.redis, rgGatewayCachePattern(userId))), rgDecisionCacheKey(userId)])];
    for (let i = 0; i < keys.length; i += 100) {
      await this.redis.del(...keys.slice(i, i + 100));
    }
  }
}

export { toStreamKey };

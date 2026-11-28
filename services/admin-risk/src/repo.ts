import { createHash, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { OperatorEventType, OperatorOutboxStatus } from "@gp/shared-types";
import type { AdminRole } from "./tokens.js";

export type { OperatorEventType, OperatorOutboxStatus } from "@gp/shared-types";

export interface AdminRow {
  id: string;
  email: string;
  passwordHash: string;
  role: AdminRole;
  totpSecret: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export type RiskFlagType = "multi_account" | "shared_device" | "shared_ip" | "abnormal_win";
export type RiskFlagStatus = "open" | "reviewed" | "dismissed";

export interface RiskFlagRow {
  id: string;
  userId: string;
  type: RiskFlagType;
  details: Record<string, unknown>;
  status: RiskFlagStatus;
  reviewedBy: string | null;
  createdAt: string;
}

export interface AuditLogRow {
  id: string;
  sequenceNumber: string;
  adminId: string;
  action: string;
  targetResource: string;
  targetId: string | null;
  beforeState: Record<string, unknown> | null;
  afterState: Record<string, unknown> | null;
  previousHash: string;
  currentHash: string;
  createdAt: string;
  /** Operator source address (from X-Forwarded-For) and User-Agent at action time. */
  ipAddress: string;
  userAgent: string;
}

export interface CreateAdminInput {
  id: string;
  email: string;
  passwordHash: string;
  role: AdminRole;
  totpSecret: string;
}

export interface OperatorOutboxEntry {
  id: string;
  betId: string;
  roundId: string;
  userId: string;
  type: OperatorEventType;
  amount: string;
  payload: Record<string, unknown>;
  status: OperatorOutboxStatus;
  attempts: number;
  nextAttemptAt: string;
  lastError: string | null;
  createdAt: string;
}

export interface OperatorOutboxInsert {
  id: string;
  betId: string;
  roundId: string;
  userId: string;
  type: OperatorEventType;
  amount: string;
  payload: Record<string, unknown>;
  idempotencyKey: string;
  nextAttemptAt?: string;
}

export interface OperatorOutboxList {
  items: OperatorOutboxEntry[];
  nextCursor: string | null;
}

export interface InsertAuditInput {
  adminId: string;
  ipAddress: string;
  userAgent: string;
  action: string;
  targetResource: string;
  targetId?: string;
  beforeState?: Record<string, unknown> | null;
  afterState?: Record<string, unknown> | null;
}

/**
 * Admin & Risk data-access contract. Implemented by PgAdminRiskRepository
 * (real Postgres) and the in-memory test fake. Timestamps are ISO strings.
 */
export interface AdminRiskRepository {
  // admins
  findByEmail(email: string): Promise<AdminRow | null>;
  findById(id: string): Promise<AdminRow | null>;
  createAdmin(input: CreateAdminInput): Promise<AdminRow>;
  setTotpSecret(id: string, secret: string): Promise<void>;
  setActive(id: string, active: boolean): Promise<void>;

  // risk flags
  createFlag(input: { id: string; userId: string; type: RiskFlagType; details: Record<string, unknown> }): Promise<RiskFlagRow>;
  listFlags(filter: { status?: RiskFlagStatus; type?: RiskFlagType; limit: number }): Promise<RiskFlagRow[]>;
  getFlag(id: string): Promise<RiskFlagRow | null>;
  setFlagStatus(id: string, status: "reviewed" | "dismissed", reviewedBy: string): Promise<RiskFlagRow | null>;

  // platform config
  getConfig(key: string): Promise<unknown | null>;
  listConfig(): Promise<Array<{ key: string; value: unknown }>>;
  setConfig(input: { key: string; value: unknown; updatedBy: string }): Promise<void>;

  // audit log (hash-chained)
  audit(input: InsertAuditInput): Promise<AuditLogRow>;
  listAudit(limit: number): Promise<AuditLogRow[]>;
  getLatestAuditHash(): Promise<string | null>;

  // opt-in operator settlement outbox (17_OPERATOR_INTEGRATION.md)
  enqueueOperatorCallback(input: OperatorOutboxInsert): Promise<OperatorOutboxEntry>;
  listOperatorOutbox(filter: { status?: OperatorOutboxStatus; cursor?: string; limit: number }): Promise<OperatorOutboxList>;
  claimOperatorCallbacks(limit: number, now: string): Promise<OperatorOutboxEntry[]>;
  markOperatorCallback(input: {
    id: string;
    status: OperatorOutboxStatus;
    attempts: number;
    nextAttemptAt: string;
    lastError: string | null;
  }): Promise<OperatorOutboxEntry | null>;
}

const NULL_HASH = "0".repeat(64);

/**
 * Advisory lock guarding audit-chain appends. Arbitrary but fixed: every process
 * appending to the admin audit log must take the same one, so it only has to be
 * unique within this service, not globally.
 */
const AUDIT_CHAIN_LOCK = 8_002_600_001;

/** Every stored column an auditor relies on, in the order the hash commits to it. */
export interface AuditHashFields {
  id: string;
  previousHash: string;
  adminId: string;
  ipAddress: string;
  userAgent: string;
  action: string;
  targetResource: string;
  targetId: string | null;
  beforeState: Record<string, unknown> | null;
  afterState: Record<string, unknown> | null;
  createdAt: string;
}

/**
 * Hash-chained log entry: SHA256 of the canonical JSON of the whole row plus
 * its parent. Hashing only action/payload left targetId, ipAddress and userAgent
 * mutable without breaking the chain -- exactly the attribution an investigation
 * needs. JSON array encoding also removes the delimiter ambiguity of a joined
 * string (a value containing NUL used to be able to masquerade as two fields).
 */
export function auditHash(fields: AuditHashFields): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        fields.previousHash,
        fields.id,
        fields.adminId,
        fields.ipAddress,
        fields.userAgent,
        fields.action,
        fields.targetResource,
        fields.targetId,
        fields.beforeState,
        fields.afterState,
        fields.createdAt,
      ]),
    )
    .digest("hex");
}

/**
 * The exact payload committed to by the chain hash.
 *
 * `target_id`, `ip_address` and `user_agent` are stored in their own columns,
 * so the original three-field payload left the most important attribution
 * questions -- which record was changed, and by whom, from where -- outside
 * the hash. An operator with database write access could rewrite the target
 * of a balance adjustment without breaking a single link. Every stored
 * attribution field is therefore folded into the payload that is hashed.
 */
export function auditPayload(
  input: Pick<InsertAuditInput, "targetResource" | "targetId" | "ipAddress" | "userAgent" | "beforeState" | "afterState">,
): string {
  return JSON.stringify({
    targetResource: input.targetResource,
    targetId: input.targetId ?? null,
    ipAddress: input.ipAddress,
    userAgent: input.userAgent,
    before: input.beforeState ?? null,
    after: input.afterState ?? null,
  });
}

export class PgAdminRiskRepository implements AdminRiskRepository {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  private async one<T>(query: string, params: unknown[]): Promise<T | null> {
    const res = await this.pool.query(query, params);
    return (res.rows[0] as T) ?? null;
  }

  async findByEmail(email: string): Promise<AdminRow | null> {
    return this.one<AdminRow>(
      `SELECT id, email, password_hash AS "passwordHash", role, totp_secret AS "totpSecret", active,
              created_at AS "createdAt", updated_at AS "updatedAt"
       FROM admins WHERE email = $1`,
      [email],
    );
  }

  async findById(id: string): Promise<AdminRow | null> {
    return this.one<AdminRow>(
      `SELECT id, email, password_hash AS "passwordHash", role, totp_secret AS "totpSecret", active,
              created_at AS "createdAt", updated_at AS "updatedAt"
       FROM admins WHERE id = $1`,
      [id],
    );
  }

  async createAdmin(input: CreateAdminInput): Promise<AdminRow> {
    const row = await this.one<AdminRow>(
      `INSERT INTO admins (id, email, password_hash, role, totp_secret, active)
       VALUES ($1, $2, $3, $4, $5, true)
       RETURNING id, email, password_hash AS "passwordHash", role, totp_secret AS "totpSecret", active,
                 created_at AS "createdAt", updated_at AS "updatedAt"`,
      [input.id, input.email, input.passwordHash, input.role, input.totpSecret],
    );
    if (!row) throw new Error("createAdmin returned no row");
    return row;
  }

  async setTotpSecret(id: string, secret: string): Promise<void> {
    await this.pool.query(`UPDATE admins SET totp_secret = $2, updated_at = now() WHERE id = $1`, [id, secret]);
  }

  async setActive(id: string, active: boolean): Promise<void> {
    await this.pool.query(`UPDATE admins SET active = $2, updated_at = now() WHERE id = $1`, [id, active]);
  }

  async createFlag(input: {
    id: string;
    userId: string;
    type: RiskFlagType;
    details: Record<string, unknown>;
  }): Promise<RiskFlagRow> {
    const row = await this.one<RiskFlagRow>(
      `INSERT INTO risk_flags (id, user_id, type, details, status)
       VALUES ($1, $2, $3, $4, 'open')
       RETURNING id, user_id AS "userId", type, details, status, reviewed_by AS "reviewedBy", created_at AS "createdAt"`,
      [input.id, input.userId, input.type, JSON.stringify(input.details)],
    );
    if (!row) throw new Error("createFlag returned no row");
    return row;
  }

  async listFlags(filter: { status?: RiskFlagStatus; type?: RiskFlagType; limit: number }): Promise<RiskFlagRow[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.status) {
      params.push(filter.status);
      where.push(`status = $${params.length}`);
    }
    if (filter.type) {
      params.push(filter.type);
      where.push(`type = $${params.length}`);
    }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    params.push(filter.limit);
    const res = await this.pool.query<RiskFlagRow>(
      `SELECT id, user_id AS "userId", type, details, status, reviewed_by AS "reviewedBy", created_at AS "createdAt"
       FROM risk_flags ${whereSql} ORDER BY created_at DESC LIMIT $${params.length}`,
      params,
    );
    return res.rows;
  }

  async getFlag(id: string): Promise<RiskFlagRow | null> {
    return this.one<RiskFlagRow>(
      `SELECT id, user_id AS "userId", type, details, status, reviewed_by AS "reviewedBy", created_at AS "createdAt"
       FROM risk_flags WHERE id = $1`,
      [id],
    );
  }

  async setFlagStatus(id: string, status: "reviewed" | "dismissed", reviewedBy: string): Promise<RiskFlagRow | null> {
    await this.pool.query(`UPDATE risk_flags SET status = $2, reviewed_by = $3 WHERE id = $1`, [id, status, reviewedBy]);
    return this.getFlag(id);
  }

  async getConfig(key: string): Promise<unknown | null> {
    const row = await this.one<{ value: unknown }>("SELECT value FROM platform_config WHERE key = $1", [key]);
    return row?.value ?? null;
  }

  async listConfig(): Promise<Array<{ key: string; value: unknown }>> {
    const res = await this.pool.query<{ key: string; value: unknown }>("SELECT key, value FROM platform_config ORDER BY key");
    return res.rows;
  }

  async setConfig(input: { key: string; value: unknown; updatedBy: string }): Promise<void> {
    await this.pool.query(
      `INSERT INTO platform_config (key, value, updated_by) VALUES ($1, $2, $3)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [input.key, JSON.stringify(input.value), input.updatedBy],
    );
  }

  async audit(input: InsertAuditInput): Promise<AuditLogRow> {
    /**
     * The chain is a linked list, so appending one entry requires knowing what the
     * current tail is -- and "read the tail, then insert a child of it" is a
     * read-modify-write. Without a lock around it, two admins acting at the same
     * moment both read the same parent, both hash against it, and both insert. The
     * log then has two roots and two lineages, neither leading to the other.
     *
     * That failure is invisible and it is precisely the one that matters. Each
     * branch is internally well-formed, so nothing looks tampered with: a verifier
     * walking previous_hash -> current_hash finds two chains and silently follows
     * one, and the action recorded on the other branch simply does not appear to
     * have happened. An operator doing a bulk enforcement sweep or an incident
     * response is exactly who acts concurrently, so the actions most likely to be
     * questioned later are the ones most likely to go missing from the trail.
     *
     * A transaction-scoped advisory lock makes the read and the insert indivisible
     * with respect to each other. It releases automatically if the transaction
     * aborts, so a failed append cannot wedge the log -- unlike a session-level
     * lock, which would need explicit cleanup on every error path.
     */
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock($1)", [AUDIT_CHAIN_LOCK]);
      const prev = await client.query<{ current_hash: string }>(
        `SELECT current_hash FROM audit_logs ORDER BY sequence_number DESC LIMIT 1`,
      );
      const previousHash = prev.rows[0]?.current_hash ?? NULL_HASH;
      const createdAt = new Date().toISOString();
      const id = randomUUID();
      const beforeState = input.beforeState ?? null;
      const afterState = input.afterState ?? null;
      const targetId = input.targetId ?? null;
      const currentHash = auditHash({
        id,
        previousHash,
        adminId: input.adminId,
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
        action: input.action,
        targetResource: input.targetResource,
        targetId,
        beforeState,
        afterState,
        createdAt,
      });

      const res = await client.query(
        `INSERT INTO audit_logs
           (id, admin_id, ip_address, user_agent, action, target_resource, target_id, before_state, after_state, previous_hash, current_hash, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING id, sequence_number AS "sequenceNumber", admin_id AS "adminId", action,
                   target_resource AS "targetResource", target_id AS "targetId",
                   before_state AS "beforeState", after_state AS "afterState",
                   previous_hash AS "previousHash", current_hash AS "currentHash", created_at AS "createdAt",
                   host(ip_address) AS "ipAddress", user_agent AS "userAgent"`,
        [
          id,
          input.adminId,
          input.ipAddress,
          input.userAgent,
          input.action,
          input.targetResource,
          targetId,
          beforeState === null ? null : JSON.stringify(beforeState),
          afterState === null ? null : JSON.stringify(afterState),
          previousHash,
          currentHash,
          createdAt,
        ],
      );
      await client.query("COMMIT");
      const row = res.rows[0] as AuditLogRow | undefined;
      if (!row) throw new Error("audit insert returned no row");
      return row;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listAudit(limit: number): Promise<AuditLogRow[]> {
    const res = await this.pool.query<AuditLogRow>(
      `SELECT id, sequence_number AS "sequenceNumber", admin_id AS "adminId", action,
              target_resource AS "targetResource", target_id AS "targetId",
              before_state AS "beforeState", after_state AS "afterState",
              previous_hash AS "previousHash", current_hash AS "currentHash", created_at AS "createdAt",
              host(ip_address) AS "ipAddress", user_agent AS "userAgent"
       FROM audit_logs ORDER BY sequence_number DESC LIMIT $1`,
      [limit],
    );
    return res.rows;
  }

  async getLatestAuditHash(): Promise<string | null> {
    const row = await this.one<{ currentHash: string }>(
      `SELECT current_hash AS "currentHash" FROM audit_logs ORDER BY sequence_number DESC LIMIT 1`,
      [],
    );
    return row?.currentHash ?? null;
  }

  async enqueueOperatorCallback(input: OperatorOutboxInsert): Promise<OperatorOutboxEntry> {
    const inserted = await this.one<OperatorOutboxEntry>(
      `INSERT INTO operator_outbox
         (id, bet_id, round_id, user_id, type, amount, payload, idempotency_key, next_attempt_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9, now()))
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING id, bet_id AS "betId", round_id AS "roundId", user_id AS "userId", type,
                 amount::text AS amount, payload, status, attempts,
                 next_attempt_at::text AS "nextAttemptAt", last_error AS "lastError", created_at::text AS "createdAt"`,
      [
        input.id,
        input.betId,
        input.roundId,
        input.userId,
        input.type,
        input.amount,
        JSON.stringify(input.payload),
        input.idempotencyKey,
        input.nextAttemptAt ?? null,
      ],
    );
    if (inserted) return inserted;
    const existing = await this.one<OperatorOutboxEntry>(
      `SELECT id, bet_id AS "betId", round_id AS "roundId", user_id AS "userId", type,
              amount::text AS amount, payload, status, attempts,
              next_attempt_at::text AS "nextAttemptAt", last_error AS "lastError", created_at::text AS "createdAt"
       FROM operator_outbox WHERE idempotency_key = $1`,
      [input.idempotencyKey],
    );
    if (!existing) throw new Error("operator outbox insert returned no row");
    return existing;
  }

  async listOperatorOutbox(filter: { status?: OperatorOutboxStatus; cursor?: string; limit: number }): Promise<OperatorOutboxList> {
    let cursorCreatedAt: string | null = null;
    if (filter.cursor) {
      const cursor = await this.one<{ createdAt: string }>(
        `SELECT created_at::text AS "createdAt" FROM operator_outbox WHERE id = $1`,
        [filter.cursor],
      );
      if (!cursor) return { items: [], nextCursor: null };
      cursorCreatedAt = cursor.createdAt;
    }
    const res = await this.pool.query<OperatorOutboxEntry>(
      `SELECT id, bet_id AS "betId", round_id AS "roundId", user_id AS "userId", type,
              amount::text AS amount, payload, status, attempts,
              next_attempt_at::text AS "nextAttemptAt", last_error AS "lastError", created_at::text AS "createdAt"
       FROM operator_outbox
       WHERE ($1::text IS NULL OR status = $1)
         AND ($2::timestamptz IS NULL OR created_at < $2::timestamptz
              OR (created_at = $2::timestamptz AND id < $3::uuid))
       ORDER BY created_at DESC, id DESC LIMIT $4`,
      [filter.status ?? null, cursorCreatedAt, filter.cursor ?? null, filter.limit + 1],
    );
    const rows = res.rows;
    const hasMore = rows.length > filter.limit;
    return {
      items: hasMore ? rows.slice(0, filter.limit) : rows,
      nextCursor: hasMore ? rows[filter.limit - 1]!.id : null,
    };
  }

  async claimOperatorCallbacks(limit: number, now: string): Promise<OperatorOutboxEntry[]> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const claimed = await client.query<OperatorOutboxEntry>(
        `SELECT id, bet_id AS "betId", round_id AS "roundId", user_id AS "userId", type,
                amount::text AS amount, payload, status, attempts,
                next_attempt_at::text AS "nextAttemptAt", last_error AS "lastError", created_at::text AS "createdAt"
         FROM operator_outbox
         WHERE status = 'pending' AND next_attempt_at <= $1::timestamptz
         ORDER BY next_attempt_at ASC LIMIT $2
         FOR UPDATE SKIP LOCKED`,
        [now, limit],
      );
      if (claimed.rows.length > 0) {
        const ids = claimed.rows.map((r) => r.id);
        // Short lease: a crashed dispatcher becomes eligible again on restart.
        await client.query(
          `UPDATE operator_outbox SET next_attempt_at = $1::timestamptz + interval '60 seconds', updated_at = now()
           WHERE id = ANY($2::uuid[])`,
          [now, ids],
        );
      }
      await client.query("COMMIT");
      return claimed.rows;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async markOperatorCallback(input: {
    id: string;
    status: OperatorOutboxStatus;
    attempts: number;
    nextAttemptAt: string;
    lastError: string | null;
  }): Promise<OperatorOutboxEntry | null> {
    return this.one<OperatorOutboxEntry>(
      `UPDATE operator_outbox
       SET status = $2, attempts = $3, next_attempt_at = $4::timestamptz, last_error = $5, updated_at = now()
       WHERE id = $1
       RETURNING id, bet_id AS "betId", round_id AS "roundId", user_id AS "userId", type,
                 amount::text AS amount, payload, status, attempts,
                 next_attempt_at::text AS "nextAttemptAt", last_error AS "lastError", created_at::text AS "createdAt"`,
      [input.id, input.status, input.attempts, input.nextAttemptAt, input.lastError],
    );
  }
}
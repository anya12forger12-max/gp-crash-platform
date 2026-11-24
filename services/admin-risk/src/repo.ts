import { createHash, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { AdminRole } from "./tokens.js";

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
  /** Walk the whole chain and prove no entry was edited, reordered or removed. */
  verifyAuditChain(): Promise<AuditChainVerification>;
}

export interface AuditChainFailure {
  sequenceNumber: string;
  reason: "gap" | "link" | "hash";
  detail: string;
}

export interface AuditChainVerification {
  ok: boolean;
  checked: number;
  failure?: AuditChainFailure;
}

/**
 * Pure chain verification, shared by Postgres and the in-memory fake.
 *
 * An append-only trigger stops UPDATE/DELETE, but it cannot detect a row that
 * was inserted with a forged hash, a restored database snapshot with entries
 * missing, or a compromised process that wrote through the maintenance
 * escape hatch. Walking the chain recomputes every hash from the committed
 * row and checks that each entry points at its immediate predecessor and that
 * no sequence number is missing.
 */
export function verifyAuditChainRows(rows: AuditLogRow[]): AuditChainVerification {
  const ordered = [...rows].sort((a, b) => Number(a.sequenceNumber) - Number(b.sequenceNumber));
  let expectedSequence = 1;
  let expectedPrevious = NULL_HASH;
  for (const row of ordered) {
    const sequence = Number(row.sequenceNumber);
    if (!Number.isSafeInteger(sequence) || sequence !== expectedSequence) {
      return {
        ok: false, checked: expectedSequence - 1,
        failure: { sequenceNumber: row.sequenceNumber, reason: "gap", detail: `expected sequence ${expectedSequence}` },
      };
    }
    if (row.previousHash !== expectedPrevious) {
      return {
        ok: false, checked: sequence,
        failure: { sequenceNumber: row.sequenceNumber, reason: "link", detail: "previous_hash does not match the preceding entry" },
      };
    }
    const rawCreatedAt = row.createdAt as unknown;
    const createdAt = typeof rawCreatedAt === "string" ? rawCreatedAt : (rawCreatedAt as Date).toISOString();
    const recomputed = auditHash({
      id: row.id,
      previousHash: row.previousHash,
      adminId: row.adminId,
      ipAddress: row.ipAddress,
      userAgent: row.userAgent,
      action: row.action,
      targetResource: row.targetResource,
      targetId: row.targetId,
      beforeState: row.beforeState,
      afterState: row.afterState,
      createdAt,
    });
    if (recomputed !== row.currentHash) {
      return {
        ok: false, checked: sequence,
        failure: { sequenceNumber: row.sequenceNumber, reason: "hash", detail: "stored hash does not match the canonical row" },
      };
    }
    expectedSequence += 1;
    expectedPrevious = row.currentHash;
  }
  return { ok: true, checked: ordered.length };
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

  async verifyAuditChain(): Promise<AuditChainVerification> {
    const res = await this.pool.query<AuditLogRow>(
      `SELECT id, sequence_number AS "sequenceNumber", admin_id AS "adminId", action,
              target_resource AS "targetResource", target_id AS "targetId",
              before_state AS "beforeState", after_state AS "afterState",
              previous_hash AS "previousHash", current_hash AS "currentHash", created_at AS "createdAt",
              host(ip_address) AS "ipAddress", user_agent AS "userAgent"
         FROM audit_logs ORDER BY sequence_number ASC`,
    );
    return verifyAuditChainRows(res.rows);
  }
}
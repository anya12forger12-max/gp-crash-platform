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
}

const NULL_HASH = "0".repeat(64);

/** Hash-chained log entry: SHA256(prevHash || adminId || action || payload || timestamp). */
export function auditHash(prevHash: string, adminId: string, action: string, payload: string, timestamp: string): string {
  return createHash("sha256").update([prevHash, adminId, action, payload, timestamp].join("\0")).digest("hex");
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
    const prev = await this.getLatestAuditHash();
    const previousHash = prev ?? NULL_HASH;
    const createdAt = new Date().toISOString();
    const payload = JSON.stringify({ targetResource: input.targetResource, before: input.beforeState ?? null, after: input.afterState ?? null });
    const currentHash = auditHash(previousHash, input.adminId, input.action, payload, createdAt);
    const row = await this.one<AuditLogRow>(
      `INSERT INTO audit_logs
         (id, admin_id, ip_address, user_agent, action, target_resource, target_id, before_state, after_state, previous_hash, current_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING id, sequence_number AS "sequenceNumber", admin_id AS "adminId", action,
                 target_resource AS "targetResource", target_id AS "targetId",
                 before_state AS "beforeState", after_state AS "afterState",
                 previous_hash AS "previousHash", current_hash AS "currentHash", created_at AS "createdAt"`,
      [
        randomUUID(),
        input.adminId,
        input.ipAddress,
        input.userAgent,
        input.action,
        input.targetResource,
        input.targetId ?? null,
        input.beforeState ? JSON.stringify(input.beforeState) : null,
        input.afterState ? JSON.stringify(input.afterState) : null,
        previousHash,
        currentHash,
        createdAt,
      ],
    );
    if (!row) throw new Error("audit returned no row");
    return row;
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
}
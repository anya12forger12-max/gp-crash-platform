import type {
  AdminRiskRepository,
  AdminRow,
  AuditLogRow,
  CreateAdminInput,
  InsertAuditInput,
  OperatorOutboxEntry,
  OperatorOutboxInsert,
  OperatorOutboxList,
  OperatorOutboxStatus,
  RiskFlagRow,
  RiskFlagStatus,
  RiskFlagType,
} from "../src/repo.js";
import { auditHash } from "../src/repo.js";
import { randomUUID } from "node:crypto";

const NULL_HASH = "0".repeat(64);

export class FakeAdminRiskRepository implements AdminRiskRepository {
  admins: AdminRow[] = [];
  flags: RiskFlagRow[] = [];
  config = new Map<string, unknown>();
  auditLog: AuditLogRow[] = [];
  operatorOutbox: OperatorOutboxEntry[] = [];

  async findByEmail(email: string): Promise<AdminRow | null> {
    return this.admins.find((a) => a.email === email) ?? null;
  }

  async findById(id: string): Promise<AdminRow | null> {
    return this.admins.find((a) => a.id === id) ?? null;
  }

  async createAdmin(input: CreateAdminInput): Promise<AdminRow> {
    const now = new Date().toISOString();
    const row: AdminRow = {
      id: input.id,
      email: input.email,
      passwordHash: input.passwordHash,
      role: input.role,
      totpSecret: input.totpSecret,
      active: true,
      createdAt: now,
      updatedAt: now,
    };
    this.admins.push(row);
    return row;
  }

  async setTotpSecret(id: string, secret: string): Promise<void> {
    const a = this.admins.find((x) => x.id === id);
    if (a) a.totpSecret = secret;
  }

  async setActive(id: string, active: boolean): Promise<void> {
    const a = this.admins.find((x) => x.id === id);
    if (a) a.active = active;
  }

  async createFlag(input: { id: string; userId: string; type: RiskFlagType; details: Record<string, unknown> }): Promise<RiskFlagRow> {
    const row: RiskFlagRow = {
      id: input.id,
      userId: input.userId,
      type: input.type,
      details: input.details,
      status: "open",
      reviewedBy: null,
      createdAt: new Date().toISOString(),
    };
    this.flags.push(row);
    return row;
  }

  async listFlags(filter: { status?: RiskFlagStatus; type?: RiskFlagType; limit: number }): Promise<RiskFlagRow[]> {
    let rows = this.flags;
    if (filter.status) rows = rows.filter((f) => f.status === filter.status);
    if (filter.type) rows = rows.filter((f) => f.type === filter.type);
    return [...rows].reverse().slice(0, filter.limit);
  }

  async getFlag(id: string): Promise<RiskFlagRow | null> {
    return this.flags.find((f) => f.id === id) ?? null;
  }

  async setFlagStatus(id: string, status: "reviewed" | "dismissed", reviewedBy: string): Promise<RiskFlagRow | null> {
    const f = this.flags.find((x) => x.id === id);
    if (!f) return null;
    f.status = status;
    f.reviewedBy = reviewedBy;
    return f;
  }

  async getConfig(key: string): Promise<unknown | null> {
    return this.config.has(key) ? this.config.get(key)! : null;
  }

  async listConfig(): Promise<Array<{ key: string; value: unknown }>> {
    return [...this.config.entries()].map(([key, value]) => ({ key, value }));
  }

  async setConfig(input: { key: string; value: unknown; updatedBy: string }): Promise<void> {
    this.config.set(input.key, input.value);
  }

  async audit(input: InsertAuditInput): Promise<AuditLogRow> {
    const prev = this.auditLog.length > 0 ? this.auditLog[this.auditLog.length - 1]!.currentHash : NULL_HASH;
    const createdAt = new Date().toISOString();
    const id = randomUUID();
    const beforeState = input.beforeState ?? null;
    const afterState = input.afterState ?? null;
    const targetId = input.targetId ?? null;
    const currentHash = auditHash({
      id,
      previousHash: prev,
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

    const row: AuditLogRow = {
      id,
      sequenceNumber: String(this.auditLog.length + 1),
      adminId: input.adminId,
      action: input.action,
      targetResource: input.targetResource,
      targetId,
      beforeState,
      afterState,
      previousHash: prev,
      currentHash,
      createdAt,
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
    };
    this.auditLog.push(row);
    return row;
  }

  async listAudit(limit: number): Promise<AuditLogRow[]> {
    return [...this.auditLog].reverse().slice(0, limit);
  }

  async getLatestAuditHash(): Promise<string | null> {
    return this.auditLog.length > 0 ? this.auditLog[this.auditLog.length - 1]!.currentHash : null;
  }

  async enqueueOperatorCallback(input: OperatorOutboxInsert): Promise<OperatorOutboxEntry> {
    const existing = this.operatorOutbox.find((r) => r.id === input.id || (r as OperatorOutboxEntry & { idempotencyKey?: string }).idempotencyKey === input.idempotencyKey);
    if (existing) return { ...existing };
    const row: OperatorOutboxEntry = {
      id: input.id,
      betId: input.betId,
      roundId: input.roundId,
      userId: input.userId,
      type: input.type,
      amount: input.amount,
      payload: input.payload,
      status: "pending",
      attempts: 0,
      nextAttemptAt: input.nextAttemptAt ?? new Date().toISOString(),
      lastError: null,
      createdAt: new Date().toISOString(),
    };
    Object.assign(row, { idempotencyKey: input.idempotencyKey });
    this.operatorOutbox.push(row);
    return { ...row };
  }

  async listOperatorOutbox(filter: { status?: OperatorOutboxStatus; cursor?: string; limit: number }): Promise<OperatorOutboxList> {
    let rows = [...this.operatorOutbox];
    if (filter.status) rows = rows.filter((r) => r.status === filter.status);
    rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    if (filter.cursor) {
      const cursor = this.operatorOutbox.find((r) => r.id === filter.cursor);
      if (!cursor) return { items: [], nextCursor: null };
      rows = rows.filter((r) => r.createdAt < cursor.createdAt || (r.createdAt === cursor.createdAt && r.id < cursor.id));
    }
    const hasMore = rows.length > filter.limit;
    const items = (hasMore ? rows.slice(0, filter.limit) : rows).map((r) => ({ ...r }));
    return { items, nextCursor: hasMore && items.length > 0 ? items[items.length - 1]!.id : null };
  }

  async claimOperatorCallbacks(limit: number, now: string): Promise<OperatorOutboxEntry[]> {
    const nowMs = Date.parse(now);
    const claimed = this.operatorOutbox
      .filter((r) => r.status === "pending" && Date.parse(r.nextAttemptAt) <= nowMs)
      .sort((a, b) => a.nextAttemptAt.localeCompare(b.nextAttemptAt))
      .slice(0, limit);
    const lease = new Date(nowMs + 60_000).toISOString();
    for (const row of claimed) row.nextAttemptAt = lease;
    return claimed.map((r) => ({ ...r }));
  }

  async markOperatorCallback(input: {
    id: string;
    status: OperatorOutboxStatus;
    attempts: number;
    nextAttemptAt: string;
    lastError: string | null;
  }): Promise<OperatorOutboxEntry | null> {
    const row = this.operatorOutbox.find((r) => r.id === input.id);
    if (!row) return null;
    row.status = input.status;
    row.attempts = input.attempts;
    row.nextAttemptAt = input.nextAttemptAt;
    row.lastError = input.lastError;
    return { ...row };
  }
}
import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import type {
  CommissionRow,
  CreditAttempt,
  InsertCommissionInput,
  ReferralCodeRow,
  ReferralRepository,
  RelationRow,
  TierStats,
} from "../src/repo.js";
import { generateCode } from "../src/referral.js";

/** In-memory ReferralRepository, mirroring the UNIQUE constraints the SQL enforces. */
export class FakeReferralRepository implements ReferralRepository {
  codes: ReferralCodeRow[] = [];
  relations: RelationRow[] = [];
  commissions: CommissionRow[] = [];
  attempts: CreditAttempt[] = [];
  /** Test hook: simulates another pod inserting a commission as the lock is taken. */
  onBeforeCreditLock?: (referrerId: string) => Promise<void> | void;

  async withReferrerLock<T>(referrerId: string, task: () => Promise<T>): Promise<T> {
    await this.onBeforeCreditLock?.(referrerId);
    return task();
  }

  async getOrCreateCode(userId: string): Promise<ReferralCodeRow> {
    const existing = this.codes.find((c) => c.userId === userId);
    if (existing) return existing;
    let code = generateCode(() => new Uint8Array(8).map(() => Math.floor(Math.random() * 256)));
    // the SQL has UNIQUE(code); mirror it so tests cannot collide
    while (this.codes.some((c) => c.code === code)) {
      code = generateCode(() => new Uint8Array(8).map(() => Math.floor(Math.random() * 256)));
    }
    const row: ReferralCodeRow = { userId, code, createdAt: new Date().toISOString() };
    this.codes.push(row);
    return row;
  }

  async findUserByCode(code: string): Promise<string | null> {
    return this.codes.find((c) => c.code === code)?.userId ?? null;
  }

  async listRelations(referredId: string): Promise<RelationRow[]> {
    return this.relations
      .filter((r) => r.referredId === referredId)
      .sort((a, b) => a.tierLevel - b.tierLevel)
      .map((r) => ({ ...r }));
  }

  async insertRelations(rows: Array<Omit<RelationRow, "id" | "createdAt">>): Promise<RelationRow[]> {
    const out: RelationRow[] = [];
    for (const row of rows) {
      // referred_id is UNIQUE in SQL: never remap an already-referred user
      if (this.relations.some((r) => r.referredId === row.referredId)) continue;
      const inserted: RelationRow = { ...row, id: randomUUID(), createdAt: new Date().toISOString() };
      this.relations.push(inserted);
      out.push({ ...inserted });
    }
    return out;
  }

  async listReferrersOf(referredId: string): Promise<RelationRow[]> {
    return this.listRelations(referredId);
  }

  async listRelationsFor(referrerId: string): Promise<RelationRow[]> {
    return this.relations.filter((r) => r.referrerId === referrerId).map((r) => ({ ...r }));
  }

  async tierStatsFor(referrerId: string): Promise<TierStats[]> {
    // Decimal accumulators: the real repo returns exact Postgres NUMERIC sums
    // (::text), so a float accumulate here would let HTTP tests assert the
    // bug's own contract instead of the contract the service actually ships.
    const byTier = new Map<number, { count: number; percent: string; earned: Decimal }>();
    for (const rel of this.relations.filter((r) => r.referrerId === referrerId)) {
      const entry = byTier.get(rel.tierLevel) ?? { count: 0, percent: rel.commissionPercent, earned: new Decimal(0) };
      entry.count += 1;
      byTier.set(rel.tierLevel, entry);
    }
    for (const c of this.commissions.filter((c) => c.referrerId === referrerId)) {
      const rel = this.relations.find((r) => r.referrerId === referrerId && r.tierLevel === c.tierLevel);
      const entry = byTier.get(c.tierLevel);
      if (entry && rel) entry.earned = entry.earned.plus(c.amount);
    }
    return [...byTier.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([tierLevel, v]) => ({
        tierLevel,
        count: v.count,
        commissionPercent: v.percent,
        earned: v.earned.toFixed(8),
      }));
  }

  async insertCommission(input: InsertCommissionInput): Promise<CommissionRow | null> {
    // UNIQUE(bet_id, referrer_id) — the at-least-once redelivery guard
    if (this.commissions.some((c) => c.betId === input.betId && c.referrerId === input.referrerId)) return null;
    const row: CommissionRow = { ...input, id: randomUUID(), credited: false, createdAt: new Date().toISOString() };
    this.commissions.push(row);
    return { ...row };
  }

  async listUncredited(limit: number): Promise<CommissionRow[]> {
    return this.commissions.filter((c) => !c.credited).slice(0, limit).map((c) => ({ ...c }));
  }

  async listUncreditedForReferrer(referrerId: string, limit: number): Promise<CommissionRow[]> {
    return this.commissions
      .filter((c) => c.referrerId === referrerId && !c.credited)
      .slice(0, limit)
      .map((c) => ({ ...c }));
  }

  async getPendingAttempt(referrerId: string): Promise<CreditAttempt | null> {
    const attempt = this.attempts.find((a) => a.referrerId === referrerId && a.status === "pending");
    return attempt ? { ...attempt, commissionIds: [...attempt.commissionIds] } : null;
  }

  async createAttempt(input: {
    referrerId: string;
    idempotencyKey: string;
    commissionIds: string[];
    amount: string;
  }): Promise<CreditAttempt | null> {
    // Mirrors UNIQUE(idempotency_key) and the one-pending-per-referrer index.
    if (this.attempts.some((a) => a.idempotencyKey === input.idempotencyKey)) return null;
    if (this.attempts.some((a) => a.referrerId === input.referrerId && a.status === "pending")) return null;
    const attempt: CreditAttempt = {
      id: randomUUID(),
      referrerId: input.referrerId,
      idempotencyKey: input.idempotencyKey,
      commissionIds: [...input.commissionIds],
      amount: input.amount,
      status: "pending",
      createdAt: new Date().toISOString(),
    };
    this.attempts.push(attempt);
    return { ...attempt, commissionIds: [...attempt.commissionIds] };
  }

  async markAttemptSettled(id: string): Promise<void> {
    const attempt = this.attempts.find((a) => a.id === id);
    if (attempt && attempt.status === "pending") attempt.status = "settled";
  }

  async markCredited(ids: string[]): Promise<void> {
    for (const c of this.commissions) if (ids.includes(c.id)) c.credited = true;
  }

  async sumUncredited(referrerId: string): Promise<string> {
    // the real repo sums NUMERIC in Postgres and returns exact ::text;
    // mirror it with Decimal so pendingClaim cannot round the wrong way
    const total = this.commissions
      .filter((c) => c.referrerId === referrerId && !c.credited)
      .reduce((acc, c) => acc.plus(c.amount), new Decimal(0));
    return total.toFixed(8);
  }

  async listCommissions(referrerId: string, limit: number, offset: number): Promise<CommissionRow[]> {
    return this.commissions
      .filter((c) => c.referrerId === referrerId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(offset, offset + limit)
      .map((c) => ({ ...c }));
  }

  async countCommissions(referrerId: string): Promise<number> {
    return this.commissions.filter((c) => c.referrerId === referrerId).length;
  }

  async deleteUserData(userId: string): Promise<void> {
    this.relations = this.relations.filter((r) => r.referrerId !== userId && r.referredId !== userId);
    this.codes = this.codes.filter((c) => c.userId !== userId);
  }
}

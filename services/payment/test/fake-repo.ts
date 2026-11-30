import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import {
  RISK_DEPOSIT_STATUSES,
  RISK_WITHDRAWAL_STATUSES,
  type CreatePaymentInput,
  type EnqueueReversalInput,
  type PaymentRepository,
  type PaymentRow,
  type ReversalJob,
  type WithdrawalRiskStats,
} from "../src/repo.js";
import type { PaymentStatus } from "../src/payment.js";
import { idempotencyFingerprint } from "../src/idempotency.js";

/** In-memory PaymentRepository mirroring the SQL constraints. */
export class FakePaymentRepository implements PaymentRepository {
  payments: PaymentRow[] = [];
  addresses: Array<{ userId: string; coin: string; network: string; address: string; derivationIndex: number }> = [];
  webhookEvents = new Set<string>();
  processedWebhooks = new Set<string>();
  reversals: ReversalJob[] = [];
  /** Test seam: make the next `create` fail before any money leg is attempted. */
  createError: Error | null = null;

  async create(input: CreatePaymentInput): Promise<PaymentRow> {
    if (this.createError) {
      const err = this.createError;
      this.createError = null;
      throw err;
    }
    // UNIQUE(idempotency_key)
    if (input.idempotencyKey) {
      const existing = this.payments.find((p) => p.idempotencyKey === input.idempotencyKey);
      if (existing) return { ...existing };
    }
    const now = new Date().toISOString();
    const row: PaymentRow = {
      id: input.id ?? randomUUID(),
      userId: input.userId,
      direction: input.direction,
      method: input.method,
      currency: input.currency,
      amount: input.amount,
      status: input.status,
      provider: input.provider,
      providerRef: input.providerRef ?? null,
      cryptoAddress: input.cryptoAddress ?? null,
      txHash: null,
      confirmations: 0,
      destination: input.destination ?? null,
      reviewedBy: null,
      firstApproverId: null,
      secondApproverId: null,
      idempotencyKey: input.idempotencyKey ?? null,
      idempotencyFingerprint: input.idempotencyKey
        ? input.idempotencyFingerprint ??
          idempotencyFingerprint({
            userId: input.userId,
            direction: input.direction,
            method: input.method,
            currency: input.currency,
            amount: input.amount,
            provider: input.provider,
            destination: input.destination ?? null,
          })
        : null,
      createdAt: now,
      updatedAt: now,
    };
    this.payments.push(row);
    return { ...row };
  }

  async findById(id: string): Promise<PaymentRow | null> {
    const found = this.payments.find((p) => p.id === id);
    return found ? { ...found } : null;
  }

  async findByIdempotencyKey(key: string): Promise<PaymentRow | null> {
    const found = this.payments.find((p) => p.idempotencyKey === key);
    return found ? { ...found } : null;
  }

  async listByUser(userId: string, limit: number, offset: number): Promise<PaymentRow[]> {
    return this.payments
      .filter((p) => p.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(offset, offset + limit)
      .map((p) => ({ ...p }));
  }

  async listByStatus(status: PaymentStatus, limit: number): Promise<PaymentRow[]> {
    return this.listByStatuses([status], limit);
  }

  async listByStatuses(statuses: PaymentStatus[], limit: number): Promise<PaymentRow[]> {
    return this.payments
      .filter((p) => p.direction === "withdrawal" && statuses.includes(p.status))
      .slice(0, limit)
      .map((p) => ({ ...p }));
  }

  async setStatus(
    id: string,
    status: PaymentStatus,
    extra: { txHash?: string; confirmations?: number; providerRef?: string } = {},
  ): Promise<PaymentRow | null> {
    const row = this.payments.find((p) => p.id === id);
    if (!row) return null;
    row.status = status;
    if (extra.txHash) row.txHash = extra.txHash;
    if (extra.confirmations !== undefined) row.confirmations = extra.confirmations;
    if (extra.providerRef) row.providerRef = extra.providerRef;
    row.updatedAt = new Date().toISOString();
    return { ...row };
  }

  async advanceDeposit(
    id: string,
    input: { status: PaymentStatus; amount?: string; txHash?: string; confirmations?: number; providerRef?: string },
  ): Promise<PaymentRow | null> {
    const row = this.payments.find((p) => p.id === id);
    if (!row || row.direction !== "deposit") return null;
    if (["confirmed", "completed", "failed", "rejected"].includes(row.status)) return null;
    if (input.confirmations !== undefined && row.confirmations > input.confirmations) return null;
    row.status = input.status;
    if (input.amount) row.amount = input.amount;
    if (input.txHash) row.txHash = input.txHash;
    if (input.confirmations !== undefined) row.confirmations = Math.max(row.confirmations, input.confirmations);
    if (input.providerRef) row.providerRef = input.providerRef;
    row.updatedAt = new Date().toISOString();
    return { ...row };
  }

  async claimWithdrawalReview(
    id: string,
    expected: PaymentStatus,
    next: PaymentStatus,
    adminId: string,
    approver: "first" | "second",
  ): Promise<PaymentRow | null> {
    const row = this.payments.find((p) => p.id === id);
    if (!row || row.direction !== "withdrawal" || row.status !== expected) return null;
    row.status = next;
    if (approver === "first") row.firstApproverId = adminId;
    else row.secondApproverId = adminId;
    row.reviewedBy ??= adminId;
    row.updatedAt = new Date().toISOString();
    return { ...row };
  }

  async releaseWithdrawalClaim(id: string, status: PaymentStatus, approver: "first" | "second"): Promise<void> {
    const row = this.payments.find((p) => p.id === id);
    if (!row) return;
    row.status = status;
    if (approver === "first") row.firstApproverId = null;
    else row.secondApproverId = null;
    row.updatedAt = new Date().toISOString();
  }

  async rejectWithdrawal(id: string, expected: PaymentStatus, adminId: string): Promise<PaymentRow | null> {
    const row = this.payments.find((p) => p.id === id);
    if (!row || row.direction !== "withdrawal" || row.status !== expected) return null;
    row.status = "rejected";
    row.reviewedBy = adminId;
    row.providerRef = "rejected";
    row.updatedAt = new Date().toISOString();
    return { ...row };
  }

  async setReviewedBy(id: string, adminId: string): Promise<void> {
    const row = this.payments.find((p) => p.id === id);
    if (row) row.reviewedBy = adminId;
  }

  async setFirstApprover(id: string, adminId: string): Promise<void> {
    const row = this.payments.find((p) => p.id === id);
    if (row) row.firstApproverId = adminId;
  }

  async setSecondApprover(id: string, adminId: string): Promise<void> {
    const row = this.payments.find((p) => p.id === id);
    if (row) row.secondApproverId = adminId;
  }

  async allocateAddress(
    input: { userId: string; coin: string; network: string },
    derive: (index: number) => string,
  ): Promise<{ index: number; address: string }> {
    const index = await this.countAddressForUser(input.userId, input.coin, input.network);
    const address = derive(index);
    if (this.addresses.some((a) => a.address === address)) {
      // the database has a unique constraint here; a fake that did not would be
      // more forgiving than production and could not catch this class of bug
      throw new Error("duplicate deposit address");
    }
    this.addresses.push({
      userId: input.userId, coin: input.coin, network: input.network,
      address, derivationIndex: index,
    });
    return { index, address };
  }

  async countAddressForUser(userId: string, coin: string, network: string): Promise<number> {
    return this.addresses.filter((a) => a.userId === userId && a.coin === coin && a.network === network).length;
  }

  async addAddress(input: { userId: string; coin: string; network: string; address: string; derivationIndex: number }): Promise<void> {
    this.addresses.push({ ...input });
  }

  async recordWebhook(input: { provider: string; eventId: string; payload: Record<string, unknown> }): Promise<boolean> {
    if (this.processedWebhooks.has(input.eventId)) return false;
    this.webhookEvents.add(input.eventId);
    return true;
  }

  async markWebhookProcessed(eventId: string): Promise<void> {
    this.processedWebhooks.add(eventId);
  }

  async findByTxHash(txHash: string): Promise<PaymentRow | null> {
    const found = this.payments.find((p) => p.txHash === txHash);
    return found ? { ...found } : null;
  }

  async findByProviderRef(providerRef: string): Promise<PaymentRow | null> {
    const found = this.payments.find((p) => p.providerRef === providerRef);
    return found ? { ...found } : null;
  }

  async enqueueReversal(input: EnqueueReversalInput): Promise<ReversalJob> {
    const existing = this.reversals.find((j) => j.idempotencyKey === input.idempotencyKey);
    if (existing) return { ...existing };
    const job: ReversalJob = {
      id: randomUUID(),
      paymentId: input.paymentId,
      userId: input.userId,
      amount: input.amount,
      idempotencyKey: input.idempotencyKey,
      status: "pending",
      attempts: 0,
      nextAttemptAt: new Date().toISOString(),
      lastError: null,
      createdAt: new Date().toISOString(),
    };
    this.reversals.push(job);
    return { ...job };
  }

  async claimDueReversals(limit: number): Promise<ReversalJob[]> {
    const now = Date.now();
    const due = this.reversals
      .filter((j) => j.status === "pending" && Date.parse(j.nextAttemptAt) <= now)
      .slice(0, limit);
    for (const job of due) {
      job.attempts += 1;
      job.nextAttemptAt = new Date(now + 30_000).toISOString();
    }
    return due.map((j) => ({ ...j }));
  }

  async completeReversal(id: string): Promise<string | null> {
    const job = this.reversals.find((j) => j.id === id);
    if (!job || job.status !== "pending") return null;
    job.status = "done";
    const row = this.payments.find((p) => p.id === job.paymentId);
    if (row && row.direction === "withdrawal" && ["pending", "approved"].includes(row.status)) {
      row.status = "failed";
    }
    return job.paymentId;
  }

  async recordReversalFailure(id: string, error: string): Promise<void> {
    const job = this.reversals.find((j) => j.id === id);
    if (job && job.status === "pending") job.lastError = error.slice(0, 512);
  }

  async getWithdrawalRiskStats(userId: string, currency: string): Promise<WithdrawalRiskStats> {
    // Mirror PgPaymentRepository's windows/statuses so tests catch the same signals.
    const now = Date.now();
    const within = (row: PaymentRow, hours: number) =>
      now - Date.parse(row.createdAt) <= hours * 60 * 60 * 1000;
    const scoped = (rows: PaymentRow[]) => rows.filter((p) => p.currency === currency);
    const recentWithdrawals = scoped(this.payments).filter(
      (p) => p.userId === userId && p.direction === "withdrawal"
        && RISK_WITHDRAWAL_STATUSES.includes(p.status) && within(p, 24),
    );
    const recentDeposits = scoped(this.payments).filter(
      (p) => p.userId === userId && p.direction === "deposit"
        && RISK_DEPOSIT_STATUSES.includes(p.status) && within(p, 24 * 30),
    );
    const sum = (rows: PaymentRow[]) => rows.reduce((acc, p) => acc.plus(p.amount), new Decimal(0)).toFixed(8);
    return {
      withdrawalsLast24h: recentWithdrawals.length,
      withdrawnLast24h: sum(recentWithdrawals),
      depositedLast30d: sum(recentDeposits),
    };
  }
}

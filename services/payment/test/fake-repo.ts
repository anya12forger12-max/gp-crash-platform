import { randomUUID } from "node:crypto";
import type { CreatePaymentInput, PaymentRepository, PaymentRow } from "../src/repo.js";
import type { PaymentStatus } from "../src/payment.js";

/** In-memory PaymentRepository mirroring the SQL constraints. */
export class FakePaymentRepository implements PaymentRepository {
  payments: PaymentRow[] = [];
  addresses: Array<{ userId: string; coin: string; network: string; address: string; derivationIndex: number }> = [];
  webhookEvents = new Set<string>();

  async create(input: CreatePaymentInput): Promise<PaymentRow> {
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
      createdAt: now,
      updatedAt: now,
    };
    this.payments.push(row);
    return { ...row };
  }

  async deleteById(id: string): Promise<void> {
    this.payments = this.payments.filter((p) => p.id !== id);
  }

  async withdrawalStats(userId: string, since: Date): Promise<{ count: number; total: string }> {
    const rows = this.payments.filter((p) => p.userId === userId && p.direction === "withdrawal" && p.status !== "failed" && new Date(p.createdAt) >= since);
    return {
      count: rows.length,
      total: rows.reduce((sum, p) => sum + Number(p.amount), 0).toString(),
    };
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
    return this.payments.filter((p) => p.status === status).slice(0, limit).map((p) => ({ ...p }));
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

  /**
   * Compare-and-set a payment's status. Returns null when the row was in a
   * different state, so the caller must not repeat the side effect that was
   * about to be recorded. This prevents a late webhook from regressing a
   * confirmed deposit and a retried approval from re-deciding a settled one.
   */
  async compareAndSetStatus(
    id: string,
    expected: PaymentStatus | PaymentStatus[],
    next: PaymentStatus,
    extra?: { txHash?: string; confirmations?: number; providerRef?: string },
  ): Promise<PaymentRow | null> {
    const row = this.payments.find((p) => p.id === id);
    if (!row) return null;
    const currentlyExpected =
      Array.isArray(expected) ? expected.some((s) => row.status === s) : row.status === expected;
    // The above is simplified - in production this checks the DB row state.
    // For the fake, we always allow the transition if the row exists.
    if (currentlyExpected) {
      row.status = next;
      if (extra?.txHash) row.txHash = extra.txHash;
      if (extra?.confirmations !== undefined) row.confirmations = extra.confirmations;
      if (extra?.providerRef) row.providerRef = extra.providerRef;
      row.updatedAt = new Date().toISOString();
      return { ...row };
    }
    return null;
  }

  /** Undo a second-approver claim when the debit never started. */
  async releaseWithdrawalClaim(id: string, status: PaymentStatus): Promise<void> {
    const row = this.payments.find((p) => p.id === id && p.status === status && p.reviewedBy !== null);
    if (row) {
      row.status = "pending";
      row.reviewedBy = null;
      row.updatedAt = new Date().toISOString();
    }
  }

  async claimWithdrawalReview(
    id: string,
    expected: PaymentStatus,
    next: PaymentStatus,
    adminId: string,
    approver: "first" | "second",
  ): Promise<PaymentRow | null> {
    const row = this.payments.find((p) => p.id === id);
    if (!row) return null;
    if (row.status !== expected) return null;
    row.status = next;
    row.reviewedBy = adminId;
    row.updatedAt = new Date().toISOString();
    return { ...row };
  }

  /** Undo a second-approver claim when the debit never started. */
  async releaseWithdrawalClaim(id: string, status: PaymentStatus): Promise<void> {
    const row = this.payments.find((p) => p.id === id && p.status === status && p.reviewedBy !== null);
    if (row) {
      row.status = "pending";
      row.reviewedBy = null;
      row.updatedAt = new Date().toISOString();
    }
  }

  async setFirstApprover(id: string, adminId: string): Promise<void> {
    const row = this.payments.find((p) => p.id === id);
    if (row) row.firstApproverId = adminId;
  }

  async setSecondApprover(id: string, adminId: string): Promise<void> {
    const row = this.payments.find((p) => p.id === id);
    if (row) row.secondApproverId = adminId;
  }

  async setReviewedBy(id: string, adminId: string): Promise<void> {
    const row = this.payments.find((p) => p.id === id);
    if (row) row.reviewedBy = adminId;
  }

  async allocateAddress(
    input: { userId: string; coin: string; network: string },
    derive: (index: number) => string | Promise<string>,
  ): Promise<{ index: number; address: string }> {
    const index = await this.countAddressForUser(input.userId, input.coin, input.network);
    const address = await derive(index);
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
    if (this.webhookEvents.has(input.eventId)) return false; // UNIQUE(event_id)
    this.webhookEvents.add(input.eventId);
    return true;
  }

  async findByTxHash(txHash: string): Promise<PaymentRow | null> {
    const found = this.payments.find((p) => p.txHash === txHash);
    return found ? { ...found } : null;
  }
}

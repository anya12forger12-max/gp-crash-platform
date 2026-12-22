import { randomUUID } from "node:crypto";
import type { CreatePaymentInput, PaymentRepository, PaymentRow } from "../src/repo.js";
import { normaliseAmount, type PaymentStatus } from "../src/payment.js";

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

  async withdrawalStats(userId: string, since: string): Promise<{ count: number; total: string }> {
    const sinceMs = Date.parse(since);
    const rows = this.payments.filter(
      (p) => p.userId === userId && p.direction === "withdrawal" && Date.parse(p.createdAt) >= sinceMs && (p.status === "approved" || p.status === "awaiting_approval" || p.status === "awaiting_second_approval" || p.status === "completed"),
    );
    return { count: rows.length, total: rows.reduce((sum, p) => sum + Number(p.amount), 0).toFixed(8) };
  }

  async depositedSince(userId: string, since: string): Promise<string> {
    const sinceMs = Date.parse(since);
    const rows = this.payments.filter((p) => p.userId === userId && p.direction === "deposit" && p.status === "confirmed" && Date.parse(p.createdAt) >= sinceMs);
    return rows.reduce((sum, p) => sum + Number(p.amount), 0).toFixed(8);
  }

  async setStatus(
    id: string,
    status: PaymentStatus,
    extra: { txHash?: string; confirmations?: number; providerRef?: string; amount?: string } = {},
  ): Promise<PaymentRow | null> {
    const row = this.payments.find((p) => p.id === id);
    if (!row) return null;
    row.status = status;
    if (extra.txHash) row.txHash = extra.txHash;
    if (extra.confirmations !== undefined) row.confirmations = extra.confirmations;
    if (extra.providerRef) row.providerRef = extra.providerRef;
    if (extra.amount !== undefined) row.amount = normaliseAmount(extra.amount);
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

  async claimFirstApproval(id: string, adminId: string): Promise<PaymentRow | null> {
    const row = this.payments.find((p) => p.id === id);
    if (!row || row.status !== "awaiting_approval" || row.firstApproverId) return null;
    row.firstApproverId = adminId;
    row.reviewedBy = adminId;
    row.status = "awaiting_second_approval";
    row.updatedAt = new Date().toISOString();
    return { ...row };
  }

  async claimSecondApproval(id: string, adminId: string): Promise<PaymentRow | null> {
    const row = this.payments.find((p) => p.id === id);
    if (!row || row.status !== "awaiting_second_approval" || row.firstApproverId === adminId || row.secondApproverId) return null;
    row.secondApproverId = adminId;
    row.updatedAt = new Date().toISOString();
    return { ...row };
  }

  async releaseSecondApproval(id: string, _adminId: string): Promise<void> {
    const row = this.payments.find((p) => p.id === id);
    if (row) row.secondApproverId = null;
  }

  async claimRejection(id: string, _adminId: string | null): Promise<PaymentRow | null> {
    const row = this.payments.find((p) => p.id === id);
    if (!row || (row.status !== "awaiting_approval" && row.status !== "awaiting_second_approval") || row.secondApproverId) return null;
    row.status = "rejected";
    row.reviewedBy = _adminId;
    row.updatedAt = new Date().toISOString();
    return { ...row };
  }

  async finalizeApproval(id: string, adminId: string): Promise<PaymentRow | null> {
    const row = this.payments.find((p) => p.id === id);
    if (!row || row.status !== "awaiting_second_approval" || row.secondApproverId !== adminId) return null;
    row.status = "approved";
    row.updatedAt = new Date().toISOString();
    return { ...row };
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
    if (this.webhookEvents.has(input.eventId)) return false; // UNIQUE(event_id)
    this.webhookEvents.add(input.eventId);
    return true;
  }

  async findByTxHash(txHash: string): Promise<PaymentRow | null> {
    const found = this.payments.find((p) => p.txHash === txHash);
    return found ? { ...found } : null;
  }
}

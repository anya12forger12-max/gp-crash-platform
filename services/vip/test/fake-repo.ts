import { randomUUID } from "node:crypto";
import type { RakebackClaim, TierChange, VipRepository } from "../src/repo.js";
import type { ProgressRow, TierRow } from "../src/vip.js";
import { defaultTiers } from "../src/tiers.js";

/** The configured ladder, not a hand-written copy, so tests match production. */
export const DEFAULT_TIERS: TierRow[] = defaultTiers();

export class FakeVipRepository implements VipRepository {
  tiers: TierRow[] = [...DEFAULT_TIERS];
  progress = new Map<string, ProgressRow>();
  claims: RakebackClaim[] = [];
  history: TierChange[] = [];
  processedEvents = new Set<string>();

  private row(userId: string): ProgressRow | undefined {
    return this.progress.get(userId);
  }

  async listTiers(): Promise<TierRow[]> {
    return [...this.tiers].sort((a, b) => a.level - b.level);
  }

  async getProgress(userId: string): Promise<ProgressRow | null> {
    return this.progress.get(userId) ?? null;
  }

  async ensureProgress(userId: string, baseTierId: number): Promise<ProgressRow> {
    const existing = this.progress.get(userId);
    if (existing) return existing;
    const row: ProgressRow = {
      userId,
      tierId: baseTierId,
      totalWagered: "0.00000000",
      rakebackAccrued: "0.00000000",
      loyaltyCoins: "0.00000000",
    };
    this.progress.set(userId, row);
    return { ...row };
  }

  private bump(userId: string, key: "totalWagered" | "rakebackAccrued" | "loyaltyCoins", amount: string, add: boolean) {
    const row = this.progress.get(userId)!;
    const current = Number(row[key]);
    const next = add ? current + Number(amount) : Number(amount);
    row[key] = next.toFixed(8);
    return { ...row };
  }

  async addWagered(userId: string, amount: string) {
    return this.bump(userId, "totalWagered", amount, true);
  }
  async addRakeback(userId: string, amount: string) {
    return this.bump(userId, "rakebackAccrued", amount, true);
  }
  async accrueSettledBet(input: {
    eventId: string; userId: string; amount: string; rakeback: string; baseTierId: number;
  }): Promise<boolean> {
    if (this.processedEvents.has(input.eventId)) return false;
    this.processedEvents.add(input.eventId);
    await this.ensureProgress(input.userId, input.baseTierId);
    await this.bump(input.userId, "totalWagered", input.amount, true);
    await this.bump(input.userId, "rakebackAccrued", input.rakeback, true);
    return true;
  }

  async subtractRakebackAccrued(userId: string, amount: string) {
    const row = this.progress.get(userId)!;
    const next = Math.max(0, Number(row.rakebackAccrued) - Number(amount));
    row.rakebackAccrued = next.toFixed(8);
    return { ...row };
  }
  async addLoyaltyCoins(userId: string, amount: string) {
    return this.bump(userId, "loyaltyCoins", amount, true);
  }

  /**
   * Counts real rows in the fake, rather than returning a constant, so a test that
   * claims twice exercises the same per-claim key sequence the service will see.
   */
  async countClaims(userId: string): Promise<number> {
    return this.claims.filter((c) => c.userId === userId).length;
  }

  async createClaim(input: {
    userId: string; amount: string; loyaltyCoins: string; walletIdempotencyKey: string;
  }): Promise<RakebackClaim | null> {
    // UNIQUE(wallet_idempotency_key)
    if (this.claims.some((c) => c.walletIdempotencyKey === input.walletIdempotencyKey)) return null;
    // Partial unique index ON (user_id) WHERE status='pending'
    if (this.claims.some((c) => c.userId === input.userId && c.status === "pending")) return null;
    const claim: RakebackClaim = {
      id: randomUUID(),
      userId: input.userId,
      amount: input.amount,
      loyaltyCoins: input.loyaltyCoins,
      walletIdempotencyKey: input.walletIdempotencyKey,
      status: "pending",
      createdAt: new Date().toISOString(),
    };
    this.claims.push(claim);
    return { ...claim };
  }

  async findPendingClaim(userId: string): Promise<RakebackClaim | null> {
    const claim = this.claims.find((c) => c.userId === userId && c.status === "pending");
    return claim ? { ...claim } : null;
  }

  async markClaimCredited(id: string): Promise<void> {
    const claim = this.claims.find((c) => c.id === id);
    if (claim && claim.status === "pending") claim.status = "credited";
  }

  async settleClaim(input: { id: string; userId: string }): Promise<boolean> {
    const claim = this.claims.find((c) => c.id === input.id && c.userId === input.userId);
    if (!claim || claim.status !== "pending") return false;
    // All three updates commit together, mirroring the Pg transaction.
    claim.status = "credited";
    await this.subtractRakebackAccrued(input.userId, claim.amount);
    await this.addLoyaltyCoins(input.userId, claim.loyaltyCoins);
    return true;
  }

  async applyTierChange(input: {
    userId: string;
    toTierId: number;
    totalWagered: string;
  }): Promise<TierChange | null> {
    const current = this.progress.get(input.userId);
    if (current && current.tierId === input.toTierId) return null;
    const change: TierChange = {
      userId: input.userId,
      fromTierId: current?.tierId ?? null,
      toTierId: input.toTierId,
      totalWagered: input.totalWagered,
      changedAt: new Date(0).toISOString(),
    };
    this.history.push(change);
    const updated = current
      ? { ...current, tierId: input.toTierId, totalWagered: input.totalWagered }
      : { userId: input.userId, tierId: input.toTierId, totalWagered: input.totalWagered,
          rakebackAccrued: "0", loyaltyCoins: "0" };
    this.progress.set(input.userId, updated);
    return change;
  }

  async listTierHistory(userId: string, limit = 20): Promise<TierChange[]> {
    return this.history.filter((h) => h.userId === userId).slice(-limit).reverse();
  }
}

import { randomUUID } from "node:crypto";
import type { RakebackClaim, VipRepository } from "../src/repo.js";
import type { ProgressRow, TierRow } from "../src/vip.js";

export const DEFAULT_TIERS: TierRow[] = [
  { id: 1, name: "Bronze", level: 1, minWager: "0", rakebackPercent: "1.00", loyaltyCoinRate: "0.10" },
  { id: 2, name: "Silver", level: 2, minWager: "1000", rakebackPercent: "2.00", loyaltyCoinRate: "0.20" },
  { id: 3, name: "Gold", level: 3, minWager: "10000", rakebackPercent: "3.00", loyaltyCoinRate: "0.30" },
  { id: 4, name: "Platinum", level: 4, minWager: "100000", rakebackPercent: "5.00", loyaltyCoinRate: "0.50" },
];

export class FakeVipRepository implements VipRepository {
  tiers: TierRow[] = [...DEFAULT_TIERS];
  progress = new Map<string, ProgressRow>();
  claims: RakebackClaim[] = [];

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
  async setRakebackAccrued(userId: string, amount: string) {
    return this.bump(userId, "rakebackAccrued", amount, false);
  }
  async addLoyaltyCoins(userId: string, amount: string) {
    return this.bump(userId, "loyaltyCoins", amount, true);
  }

  async createClaim(input: {
    userId: string; amount: string; loyaltyCoins: string; walletIdempotencyKey: string;
  }): Promise<RakebackClaim | null> {
    // UNIQUE(wallet_idempotency_key)
    if (this.claims.some((c) => c.walletIdempotencyKey === input.walletIdempotencyKey)) return null;
    const claim: RakebackClaim = {
      id: randomUUID(),
      userId: input.userId,
      amount: input.amount,
      loyaltyCoins: input.loyaltyCoins,
      walletIdempotencyKey: input.walletIdempotencyKey,
      createdAt: new Date().toISOString(),
    };
    this.claims.push(claim);
    return { ...claim };
  }
}

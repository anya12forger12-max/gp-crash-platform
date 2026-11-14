import { randomUUID } from "node:crypto";

export type PromotionType = "deposit_bonus" | "free_bet" | "cashback";
export type PromotionStatus = "active" | "expired" | "claimed";

export interface Promotion {
  id: string;
  code: string;
  type: PromotionType;
  title: string;
  description: string;
  bonusAmount: string; // decimal string
  wageringRequirement: number; // multiplier, e.g. 5 means 5x
  maxClaims: number;
  claimsCount: number;
  startsAt: string;
  expiresAt: string;
  active: boolean;
}

export interface Claim {
  id: string;
  promotionId: string;
  userId: string;
  claimedAt: string;
  bonusAmount: string;
  wageringProgress: string;
  wageringTarget: string;
  status: "active" | "completed" | "expired";
}

export interface PromotionsRepository {
  listActive(now: string): Promise<Promotion[]>;
  findByCode(code: string): Promise<Promotion | null>;
  findById(id: string): Promise<Promotion | null>;
  createClaim(claim: Omit<Claim, "id">): Promise<Claim>;
  findClaimByUserAndPromo(userId: string, promotionId: string): Promise<Claim | null>;
  listClaimsByUser(userId: string): Promise<Claim[]>;
  updateClaimProgress(claimId: string, progress: string): Promise<void>;
  completeClaim(claimId: string): Promise<void>;
}

export class InMemoryPromotionsRepository implements PromotionsRepository {
  private promotions: Promotion[] = [];
  private claims: Claim[] = [];

  seed(promos: Promotion[]) {
    this.promotions = promos;
  }

  async listActive(now: string): Promise<Promotion[]> {
    return this.promotions.filter((p) => p.active && p.startsAt <= now && p.expiresAt >= now);
  }

  async findByCode(code: string): Promise<Promotion | null> {
    return this.promotions.find((p) => p.code === code) ?? null;
  }

  async findById(id: string): Promise<Promotion | null> {
    return this.promotions.find((p) => p.id === id) ?? null;
  }

  async createClaim(claim: Omit<Claim, "id">): Promise<Claim> {
    const c: Claim = { id: randomUUID(), ...claim };
    this.claims.push(c);
    const p = this.promotions.find((x) => x.id === claim.promotionId);
    if (p) p.claimsCount += 1;
    return c;
  }

  async findClaimByUserAndPromo(userId: string, promotionId: string): Promise<Claim | null> {
    return this.claims.find((c) => c.userId === userId && c.promotionId === promotionId) ?? null;
  }

  async listClaimsByUser(userId: string): Promise<Claim[]> {
    return this.claims.filter((c) => c.userId === userId);
  }

  async updateClaimProgress(claimId: string, progress: string): Promise<void> {
    const c = this.claims.find((x) => x.id === claimId);
    if (c) c.wageringProgress = progress;
  }

  async completeClaim(claimId: string): Promise<void> {
    const c = this.claims.find((x) => x.id === claimId);
    if (c) c.status = "completed";
  }
}

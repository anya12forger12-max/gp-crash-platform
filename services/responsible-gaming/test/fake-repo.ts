import { randomUUID } from "node:crypto";
import { tokeniseUserKey, type Attestation, type Exclusion, type Limits, type ResponsibleGamingRepository } from "../src/repo.js";

/** Fixed secret so erased suppressions are matchable within a test process. */
const FAKE_ERASURE_SECRET = "fake-rg-erasure-secret";

export type { Attestation, Exclusion, Limits };
export type RakebackLike = { userId: string };

/**
 * In-memory repository. Uses the REAL interface, not a mock: a method missing
 * from the implementation must be a hard failure here, which a permissive mock
 * would paper over by fabricating it.
 */
export class FakeResponsibleGamingRepository implements ResponsibleGamingRepository {
  exclusions: Exclusion[] = [];
  limitsRows = new Map<string, Limits>();
  attestations = new Map<string, Attestation>();
  deposited = new Map<string, string>();
  losses = new Map<string, string>();
  /** the one thing this fake must enforce for real */
  endableCalls: string[] = [];

  private owns(row: Exclusion, userId: string): boolean {
    return row.userId === userId || row.erasedUserKey === tokeniseUserKey(FAKE_ERASURE_SECRET, userId);
  }

  async activeExclusion(userId: string, at: string): Promise<Exclusion | null> {
    return (
      this.exclusions.find(
        (e) => this.owns(e, userId) && e.startsAt <= at && (e.endsAt === null || e.endsAt > at),
      ) ?? null
    );
  }

  async createExclusion(input: {
    userId: string;
    type: Exclusion["type"];
    reason?: string | null;
    startsAt: string;
    endsAt: string | null;
    setBy: string;
  }): Promise<Exclusion> {
    const row: Exclusion = {
      id: randomUUID(),
      userId: input.userId,
      type: input.type,
      reason: input.reason ?? null,
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      setBy: input.setBy,
      createdAt: input.startsAt,
    };
    this.exclusions.push(row);
    return row;
  }

  async listExclusions(userId: string): Promise<Exclusion[]> {
    return this.exclusions.filter((e) => this.owns(e, userId));
  }

  async endExclusion(id: string): Promise<boolean> {
    this.endableCalls.push(id);
    const row = this.exclusions.find((e) => e.id === id);
    // a permanent self-exclusion is never endable, in the fake as in the SQL
    if (!row || row.type !== "cooling_off" || row.endsAt === null) return false;
    row.endsAt = new Date(0).toISOString();
    return true;
  }

  async getLimits(userId: string): Promise<Limits | null> {
    return this.limitsRows.get(userId) ?? null;
  }

  async upsertLimits(input: Partial<Omit<Limits, "userId" | "updatedAt">> & { userId: string }): Promise<Limits> {
    const prev = this.limitsRows.get(input.userId);
    const row: Limits = {
      userId: input.userId,
      depositLimit: input.depositLimit ?? prev?.depositLimit ?? null,
      lossLimit: input.lossLimit ?? prev?.lossLimit ?? null,
      sessionLimitMinutes: input.sessionLimitMinutes ?? prev?.sessionLimitMinutes ?? null,
      updatedAt: new Date(0).toISOString(),
    };
    this.limitsRows.set(input.userId, row);
    return row;
  }

  async getAttestation(userId: string): Promise<Attestation | null> {
    return this.attestations.get(userId) ?? null;
  }

  async setAttestation(
    input: Partial<Omit<Attestation, "userId" | "updatedAt">> & { userId: string },
  ): Promise<Attestation> {
    const prev = this.attestations.get(input.userId);
    const row: Attestation = {
      userId: input.userId,
      ageStatus: input.ageStatus ?? prev?.ageStatus ?? "unverified",
      ageBand: input.ageBand ?? prev?.ageBand ?? null,
      kycStatus: input.kycStatus ?? prev?.kycStatus ?? "unverified",
      kycReference: input.kycReference ?? prev?.kycReference ?? null,
      updatedAt: new Date(0).toISOString(),
    };
    this.attestations.set(input.userId, row);
    return row;
  }

  async depositedSince(userId: string): Promise<string> {
    return this.deposited.get(userId) ?? "0";
  }

  async netLossSince(userId: string): Promise<string> {
    return this.losses.get(userId) ?? "0";
  }

  async deleteUser(userId: string): Promise<void> {
    // mirror the SQL: permanent self-exclusions survive as token-only rows
    const token = tokeniseUserKey(FAKE_ERASURE_SECRET, userId);
    for (const row of this.exclusions) {
      if (row.userId !== userId) continue;
      if (row.type === "self_exclusion" && row.endsAt === null) {
        row.userId = token;
        row.erasedUserKey = token;
        row.reason = null;
        row.setBy = "erased";
      }
    }
    this.exclusions = this.exclusions.filter((e) => e.userId !== userId);
    this.limitsRows.delete(userId);
    this.attestations.delete(userId);
  }
}

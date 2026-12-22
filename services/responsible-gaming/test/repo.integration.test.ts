import { describe, it, expect } from "vitest";
import pg from "pg";
import { PgResponsibleGamingRepository } from "../src/repo.js";

// Integration test: run only when a real Postgres is reachable.
//   DATABASE_URL=postgres://gp:gp_dev_password@localhost:5432/gp?options=-csearch_path%3Dresponsible_gaming pnpm test
const DATABASE_URL = process.env.DATABASE_URL;
const enabled = Boolean(DATABASE_URL);

describe.skipIf(!enabled)("responsible-gaming repo (integration)", () => {
  /**
   * The attestation columns are NOT NULL with default 'unverified', and the
   * write is partial by design: an operator records the outcome of an age
   * check without touching KYC, or the reverse. The first implementation passed
   * explicit NULLs for the unset fields, which overrides a column default on
   * INSERT, so `POST /v1/internal/attestation` answered 500 for every partial
   * update -- found on the live stack, and invisible to the unit suite because
   * the fake repository models "unset" as `?? "unverified"` rather than as the
   * constraint the real database enforces.
   *
   * This asserts both halves of the fix: a partial write must commit, and an
   * unset field must not clobber what the row already holds.
   */
  it("commits a partial attestation and preserves fields the write did not mention", async () => {
    const pool = new pg.Pool({ connectionString: DATABASE_URL });
    const repo = new PgResponsibleGamingRepository(pool);
    const userId = (await pool.query<{ id: string }>("SELECT gen_random_uuid() AS id")).rows[0]!.id;

    try {
      // age-only write: kyc_status/kyc_reference are not mentioned at all
      const first = await repo.setAttestation({ userId, ageStatus: "verified", ageBand: "18+" });
      expect(first.ageStatus).toBe("verified");
      expect(first.ageBand).toBe("18+");
      // the column default fills what the write never set, instead of NULL
      // violating the constraint
      expect(first.kycStatus).toBe("unverified");
      expect(first.kycReference).toBeNull();

      // a later write that mentions only kyc must not reset the age status
      // back to its default
      const second = await repo.setAttestation({ userId, kycStatus: "verified", kycReference: "ref-1" });
      expect(second.kycStatus).toBe("verified");
      expect(second.kycReference).toBe("ref-1");
      expect(second.ageStatus).toBe("verified");
      expect(second.ageBand).toBe("18+");

      const read = await repo.getAttestation(userId);
      expect(read?.ageStatus).toBe("verified");
      expect(read?.kycStatus).toBe("verified");
    } finally {
      await pool.query("DELETE FROM attestations WHERE user_id = $1", [userId]);
      await pool.end();
    }
  });

  /**
   * Wallet amounts are signed: a bet is -20 and a winning payout is +50. The
   * old query summed only negative rows, so the win made the player look like
   * they had lost 20 instead of won 30. Withdrawals and their reversals move
   * already-settled money and must not be counted as wagering either.
   */
  it("nets signed wagering amounts, excluding deposits, bonuses and withdrawals", async () => {
    const pool = new pg.Pool({ connectionString: DATABASE_URL });
    const repo = new PgResponsibleGamingRepository(pool);
    const userId = (await pool.query<{ id: string }>("SELECT gen_random_uuid() AS id")).rows[0]!.id;
    const tag = Math.random().toString(36).slice(2, 10);

    try {
      const wallet = (await pool.query<{ id: string }>(
        "INSERT INTO wallet.wallets (id, user_id, balance) VALUES (gen_random_uuid(), $1, 0) RETURNING id",
        [userId],
      )).rows[0]!;
      const movement = (type: string, amount: string, key: string) =>
        pool.query(
          `INSERT INTO wallet.wallet_transactions
             (id, wallet_id, type, amount, balance_after, idempotency_key, created_at)
           VALUES (gen_random_uuid(), $1, $2, $3, 0, $4, now())`,
          [wallet.id, type, amount, `${tag}-${key}`],
        );

      await movement("deposit", "100", "deposit");       // excluded
      await movement("bet", "-20", "bet");               // wagering debit
      await movement("payout", "50", "payout");          // wagering credit, larger than the bet
      await movement("rakeback", "2", "rakeback");       // excluded bonus credit
      await movement("withdrawal", "-10", "withdrawal"); // excluded: settled money
      await movement("withdrawal_reversal", "5", "reversal"); // excluded with it

      const since = new Date(Date.now() - 60_000).toISOString();
      // -(-20 + 50) = -30, clamped to 0: a net win consumes no loss allowance.
      expect(Number(await repo.netLossSince(userId, since))).toBe(0);
    } finally {
      await pool.query("DELETE FROM wallet.wallets WHERE user_id = $1", [userId]);
      await pool.end();
    }
  });
});

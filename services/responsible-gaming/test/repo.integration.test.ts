import { describe, it, expect } from "vitest";
import pg from "pg";
import { buildResponsibleGamingService } from "../src/app.js";
import { responsibleGamingEnvSchema } from "../src/env.js";
import { PgResponsibleGamingRepository, tokeniseUserKey } from "../src/repo.js";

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
   * Erasure must remove the person, not the protection. The old deleteUser()
   * removed permanent self-exclusions along with every other row, so a player
   * could "right to be forgotten" their way back into the casino.
   */
  it("keeps a token-only self-exclusion suppression after erasure and erases all free text", async () => {
    const pool = new pg.Pool({ connectionString: DATABASE_URL });
    const secret = "integration-erasure-secret";
    const repo = new PgResponsibleGamingRepository(pool, secret);
    const userId = (await pool.query<{ id: string }>("SELECT gen_random_uuid() AS id")).rows[0]!.id;
    const token = tokeniseUserKey(secret, userId);
    const pii = ["private self-harm note", "operator-jane-doe", "passport-XYZ123"];

    try {
      await repo.createExclusion({
        userId,
        type: "self_exclusion",
        reason: pii[0]!,
        startsAt: new Date(Date.now() - 60_000).toISOString(),
        endsAt: null,
        setBy: pii[1]!,
      });
      await repo.upsertLimits({ userId, depositLimit: "100" });
      await repo.setAttestation({ userId, kycStatus: "verified", kycReference: pii[2]! });

      await repo.deleteUser(userId);

      // the original id still resolves to the suppression via its HMAC token
      const active = await repo.activeExclusion(userId, new Date().toISOString());
      expect(active?.type).toBe("self_exclusion");
      expect(active?.reason).toBeNull();
      expect(active?.setBy).toBe("erased");
      expect(active?.userId).toBeNull();
      expect((await repo.listExclusions(userId)).map((e) => e.type)).toEqual(["self_exclusion"]);

      // The enforcement endpoint must still refuse the erased account, not
      // merely expose a suppressed row to repository callers.
      const env = responsibleGamingEnvSchema.parse({
        NODE_ENV: "test",
        DATABASE_URL,
        REDIS_URL: "redis://localhost:6379",
        SERVICE_TOKEN: "integration-service-token-0123456789",
        LOG_LEVEL: "silent",
      });
      const { app } = await buildResponsibleGamingService({
        env,
        repo,
        now: () => new Date(),
      });
      try {
        const check = await app.inject({
          method: "POST",
          url: "/v1/internal/check",
          headers: { "x-service-token": env.SERVICE_TOKEN },
          payload: { userId, action: "play" },
        });
        expect(check.statusCode).toBe(200);
        expect(check.json().data.decision).toMatchObject({ allowed: false, code: "SELF_EXCLUDED" });
      } finally {
        await app.close();
      }

      const raw = await pool.query(
        `SELECT user_id::text AS "userId", erased_user_key AS "erasedUserKey", reason,
                set_by AS "setBy", exclusion_type AS "type"
           FROM responsible_gaming.exclusions WHERE erased_user_key = $1`,
        [token],
      );
      expect(raw.rows).toHaveLength(1);
      expect(raw.rows[0]).toMatchObject({ erasedUserKey: token, type: "self_exclusion", setBy: "erased" });
      // no free-text PII survives anywhere in RG storage for this account
      const serialized = JSON.stringify(raw.rows);
      for (const value of pii) expect(serialized).not.toContain(value);
      for (const table of ["exclusions", "limits", "attestations"]) {
        const left = await pool.query(`SELECT 1 FROM responsible_gaming.${table} WHERE user_id = $1`, [userId]);
        expect(left.rowCount, table).toBe(0);
      }
      expect(await repo.getLimits(userId)).toBeNull();
      expect(await repo.getAttestation(userId)).toBeNull();
    } finally {
      await pool.query("DELETE FROM responsible_gaming.exclusions WHERE erased_user_key = $1", [token]);
      await pool.query("DELETE FROM responsible_gaming.exclusions WHERE user_id = $1", [userId]);
      await pool.query("DELETE FROM responsible_gaming.limits WHERE user_id = $1", [userId]);
      await pool.query("DELETE FROM responsible_gaming.attestations WHERE user_id = $1", [userId]);
      await pool.end();
    }
  });

  /**
   * Signed convention: bet/withdrawal are negative; payout/refund are positive.
   * Summing only negative amounts made a winning player look like a 400 loss.
   */
  it("subtracts wins and refunds from net loss using signed amounts", async () => {
    const pool = new pg.Pool({ connectionString: DATABASE_URL });
    const repo = new PgResponsibleGamingRepository(pool);
    const userId = (await pool.query<{ id: string }>("SELECT gen_random_uuid() AS id")).rows[0]!.id;
    const walletId = (await pool.query<{ id: string }>("SELECT gen_random_uuid() AS id")).rows[0]!.id;

    try {
      await pool.query("INSERT INTO wallet.wallets (id, user_id) VALUES ($1, $2)", [walletId, userId]);
      const tx = async (type: string, amount: string) => {
        const id = (await pool.query<{ id: string }>("SELECT gen_random_uuid() AS id")).rows[0]!.id;
        await pool.query(
          `INSERT INTO wallet.wallet_transactions (id, wallet_id, type, amount, balance_after, idempotency_key)
           VALUES ($1, $2, $3, $4, '0', $5)`,
          [id, walletId, type, amount, `${id}-key`],
        );
      };
      await tx("bet", "-100");
      await tx("payout", "200");
      await tx("bet_refund", "100");

      const since = new Date(Date.now() - 60_000).toISOString();
      // -(-100) - 200 - 100 = -200: a net win of 200 reduces the loss limit
      expect(Number(await repo.netLossSince(userId, since))).toBe(-200);
    } finally {
      await pool.query("DELETE FROM wallet.wallets WHERE id = $1", [walletId]);
      await pool.end();
    }
  });
});

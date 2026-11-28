import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";

import { PgAdminRiskRepository, auditHash, auditPayload } from "../../services/admin-risk/src/repo.js";

/**
 * The admin audit trail, against a real database.
 *
 * This log is the answer to "who did this, and can they have changed the record".
 * Its whole guarantee is the hash chain: entry N's hash commits to entry N-1's
 * hash, so removing or editing an entry breaks every hash after it. That guarantee
 * is a claim about *ordering*, and ordering is the one thing an in-memory fake
 * cannot supply -- a fake Map returns whichever entry it was given and has no
 * notion of two writers arriving together.
 *
 * `audit()` reads the latest hash, then inserts. Read-then-write, with no
 * transaction and no lock around it. Two admins acting at the same moment both
 * read the same parent, both hash against it, and both insert -- so the chain
 * forks, with two entries sharing a previous_hash and neither leading to the
 * other.
 *
 * That is not a cosmetic ordering artifact. Concurrent admin actions are exactly
 * when an operator is doing something that will later need explaining: a bulk
 * enforcement sweep, an incident response, a refund batch. And a fork is not
 * detectable as tampering, because each branch is internally well-formed. A
 * verifier that walks previous_hash -> current_hash finds two lineages, and the
 * second admin action is absent from whichever lineage it follows. An action can
 * leave no trace of having happened, with nothing altered.
 */

const BASE_IT_URL = process.env.IT_DATABASE_URL ?? "";
const DATABASE_URL = BASE_IT_URL ? `${BASE_IT_URL.split("?")[0]}?options=-csearch_path%3Dadmin` : "";
const NULL_HASH = "0".repeat(64);

if (!DATABASE_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

let pool: Pool;
let repo: PgAdminRiskRepository;

/** Read the chain back the way an auditor or an SIEM would. */
async function chain() {
  const { rows } = await pool.query<{
    id: string; sequenceNumber: string; adminId: string; action: string;
    ipAddress: string; userAgent: string;
    targetResource: string; targetId: string | null;
    beforeState: Record<string, unknown> | null; afterState: Record<string, unknown> | null;
    previousHash: string; currentHash: string; createdAt: Date;
  }>(
    `SELECT id, sequence_number AS "sequenceNumber", admin_id AS "adminId", action,
            host(ip_address) AS "ipAddress", user_agent AS "userAgent",
            target_resource AS "targetResource", target_id AS "targetId",
            before_state AS "beforeState", after_state AS "afterState",
            previous_hash AS "previousHash", current_hash AS "currentHash", created_at AS "createdAt"

       FROM audit_logs ORDER BY sequence_number ASC`,
  );
  return rows;
}

/** The hash the entry should carry, recomputed from what is actually stored. */
const recompute = (e: Omit<Parameters<typeof auditHash>[0], "createdAt"> & { createdAt: Date }): string =>
  auditHash({ ...e, createdAt: new Date(e.createdAt).toISOString() });


async function makeAdmin(suffix: string): Promise<string> {
  const id = randomUUID();
  const email = `aud-${suffix}-${randomUUID().slice(0, 8)}@example.test`;
  // the interface requires both: an admin id, and a TOTP secret (TOTP is mandatory
  // for admin accounts, which is why the column is notNull on the schema side)
  await repo.createAdmin({ id, email, passwordHash: "x".repeat(64), role: "risk", totpSecret: "JBSWY3DPEHPK3PXP" });
  const { rows } = await pool.query<{ id: string }>("SELECT id FROM admins WHERE email = $1", [email]);
  return rows[0]!.id;
}

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 8 });
  repo = new PgAdminRiskRepository(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  // Fixture cleanup is the one legitimate bulk delete. Production code never
  // sets this; the migration's triggers otherwise reject TRUNCATE outright.
  // Keep SET and TRUNCATE on the same connection: a pool may hand each query a
  // different backend, where the session flag would not be visible.
  const client = await pool.connect();
  try {
    await client.query("SET gp.audit_maintenance = on");
    await client.query("TRUNCATE audit_logs");
    await client.query("RESET gp.audit_maintenance");
  } finally {
    client.release();
  }
  await pool.query("DELETE FROM admins");
  await pool.query("DELETE FROM platform_config");
});

describe("the admin audit chain, read back the way an auditor would", () => {
  it("links every entry to the one before it", async () => {
    const admin = await makeAdmin("solo");
    await repo.audit({ adminId: admin, action: "flag.set", targetResource: "user/1", ipAddress: "10.0.0.1", userAgent: "t" });
    await repo.audit({ adminId: admin, action: "flag.clear", targetResource: "user/1", ipAddress: "10.0.0.1", userAgent: "t" });

    const entries = await chain();
    expect(entries).toHaveLength(2);
    expect(entries[0]!.previousHash).toBe(NULL_HASH);
    expect(entries[1]!.previousHash).toBe(entries[0]!.currentHash);
  });

  it("does not fork when two admins act at the same moment", async () => {
    /**
     * The defect. Twenty concurrent writes, all racing to read the same parent.
     */
    const a = await makeAdmin("a");
    const b = await makeAdmin("b");

    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        repo.audit({
          adminId: i % 2 === 0 ? a : b,
          action: `flag.set.${i}`,
          targetResource: `user/${i}`,
          ipAddress: "10.0.0.1",
          userAgent: "t",
        }),
      ),
    );

    const entries = await chain();
    expect(entries).toHaveLength(20);

    // one root
    const roots = entries.filter((e) => e.previousHash === NULL_HASH);
    expect(roots).toHaveLength(1);

    // and a single unbroken lineage: every entry's previous_hash is the
    // immediately preceding entry's current_hash
    const forks: Array<{ index: number }> = [];
    for (let i = 1; i < entries.length; i++) {
      if (entries[i]!.previousHash !== entries[i - 1]!.currentHash) forks.push({ index: i });
    }
    expect(forks).toEqual([]);

    // no two entries may claim the same parent, which is the same defect stated
    // independently of ordering
    const parents = entries.map((e) => e.previousHash);
    expect(new Set(parents).size).toBe(parents.length);
  });

  it("hashes each entry over what is actually stored, not what was passed in", async () => {
    const admin = await makeAdmin("hash");
    await repo.audit({
      adminId: admin,
      action: "limit.set",
      targetResource: "user/9",
      ipAddress: "10.0.0.1",
      userAgent: "t",
      beforeState: { daily: 10 },
      afterState: { daily: 100 },
    });

    const [entry] = await chain();
    // recomputing from the persisted row reproduces the stored hash, so the
    // chain can be verified by anyone holding the database
    expect(recompute(entry!)).toBe(entry!.currentHash);
  });

  it("refuses updates and deletes at the database boundary", async () => {
    const admin = await makeAdmin("immutable");
    await repo.audit({ adminId: admin, action: "user.freeze", targetResource: "user/1", ipAddress: "10.0.0.1", userAgent: "t" });

    await expect(
      pool.query("UPDATE audit_logs SET after_state = '{}'::jsonb"),
    ).rejects.toThrow(/append-only/);
    await expect(pool.query("DELETE FROM audit_logs")).rejects.toThrow(/append-only/);
    await expect(pool.query("TRUNCATE audit_logs")).rejects.toThrow(/append-only/);
    expect(await chain()).toHaveLength(1);
  });

  it("shows an edited entry as broken rather than silently valid", async () => {
    /**
     * Even with the maintenance escape hatch used to bypass the append-only
     * trigger, a rewritten payload leaves a hash that no longer verifies.
     */
    const admin = await makeAdmin("tamper");
    await repo.audit({ adminId: admin, action: "user.freeze", targetResource: "user/1", ipAddress: "10.0.0.1", userAgent: "t" });
    await repo.audit({ adminId: admin, action: "user.unfreeze", targetResource: "user/1", ipAddress: "10.0.0.1", userAgent: "t" });

    const client = await pool.connect();
    try {
      await client.query("SET gp.audit_maintenance = on");
      const edited = await client.query(
        "UPDATE audit_logs SET after_state = '{\"frozen\":false}'::jsonb WHERE action = 'user.freeze' RETURNING id",
      );
      expect(edited.rowCount).toBe(1);
      await client.query("RESET gp.audit_maintenance");
    } finally {
      client.release();
    }

    const entries = await chain();
    const tampered = entries.find((e) => e.action === "user.freeze")!;
    expect(recompute(tampered)).not.toBe(tampered.currentHash);
  });

  it("keeps risk flags and platform config in the database", async () => {
    const admin = await makeAdmin("cfg");
    const flagId = randomUUID();
    const flaggedUser = randomUUID();
    await repo.createFlag({ id: flagId, userId: flaggedUser, type: "velocity", details: { count: 1 } });
    const flag = await repo.getFlag(flagId);
    expect(flag?.details).toEqual({ count: 1 });
    // a flag is born open, so it is visibly outstanding until an admin triages it
    expect(flag?.status).toBe("open");

    const reviewed = await repo.setFlagStatus(flagId, "reviewed", admin);
    expect(reviewed?.status).toBe("reviewed");

    const open = await repo.listFlags({ status: "open", limit: 10 });
    expect(open.some((f) => f.id === flagId)).toBe(false);
    expect((await repo.getConfig("withdrawal.cooldown"))).toBe(null);

    await repo.setConfig({ key: "withdrawal.cooldown", value: { seconds: 900 }, updatedBy: admin });
    const { rows } = await pool.query<{ value: unknown }>("SELECT value FROM platform_config WHERE key = $1", ["withdrawal.cooldown"]);
    expect(rows[0]!.value).toEqual({ seconds: 900 });
  });
});
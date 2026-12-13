import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { PgAdminRiskRepository } from "../src/repo.js";

/**
 * Real-Postgres coverage for the audit trail.
 *
 * The in-memory `FakeAdminRiskRepository` cannot enforce column types, so a
 * value Postgres rejects (e.g. a non-uuid `target_id` such as a config key)
 * passes every unit test while the real insert fails at runtime and the action
 * completes unrecorded. These tests only run when a migrated DATABASE_URL is
 * provided; they are skipped otherwise so `pnpm -r test` stays hermetic.
 *
 * Run with the admin schema migrated, e.g.
 *   DATABASE_URL='postgres://gp:gp@localhost:5432/gp?options=-csearch_path%3Dadmin' pnpm test
 */
const connectionString = process.env.ADMIN_RISK_TEST_DATABASE_URL;
const describePg = connectionString ? describe : describe.skip;

describePg("admin-risk repository (real postgres)", () => {
  const pool = new pg.Pool({ connectionString, max: 2 });
  const repo = new PgAdminRiskRepository(pool);
  const created: { adminId: string }[] = [];

  beforeAll(async () => {
    await pool.query("select 1");
  });

  afterAll(async () => {
    const client = await pool.connect();
    try {
      // Append-only protects production audit rows. Cleanup in a throwaway
      // database uses the migration's explicitly documented maintenance mode;
      // it does not weaken the trigger for application connections.
      await client.query("SET gp.audit_maintenance = 'on'");
      for (const { adminId } of created) {
        await client.query("delete from audit_logs where admin_id = $1", [adminId]);
        await client.query("delete from admins where id = $1", [adminId]);
      }
    } finally {
      await client.query("RESET gp.audit_maintenance").catch(() => undefined);
      client.release();
      await pool.end();
    }
  });

  async function newAdmin() {
    const admin = await repo.createAdmin({
      id: randomUUID(),
      email: `pg-${randomUUID().slice(0, 8)}@gp.local`,
      passwordHash: "not-a-real-hash",
      role: "superadmin",
      totpSecret: "JBSWY3DPEHPK3PXP",
    });
    created.push({ adminId: admin.id });
    return admin;
  }

  it("stores an audited action whose target id is not a uuid (config keys are not uuids)", async () => {
    const admin = await newAdmin();
    // regression: target_id was `uuid`, so a CONFIG_CHANGE audit insert failed
    // with 22P02 and the config change was applied with no audit record.
    const row = await repo.audit({
      adminId: admin.id,
      action: "CONFIG_CHANGE",
      targetResource: "config",
      targetId: "house_edge",
      beforeState: { value: 0.99 },
      afterState: { value: 0.98 },
      ipAddress: "203.0.113.9",
      userAgent: "Mozilla/5.0 (operator-laptop)",
    });
    expect(row.targetId).toBe("house_edge");

    const listed = await repo.listAudit(10);
    const found = listed.find((r) => r.currentHash === row.currentHash);
    expect(found).toBeDefined();
    expect(found?.action).toBe("CONFIG_CHANGE");
    expect(found?.targetResource).toBe("config");
  });

  it("records the operator's ip as a bare address (no /32 mask) and the user-agent", async () => {
    const admin = await newAdmin();
    await repo.audit({
      adminId: admin.id,
      action: "USER_BAN",
      targetResource: "user",
      targetId: randomUUID(),
      ipAddress: "203.0.113.9",
      userAgent: "Mozilla/5.0 (operator-laptop)",
    });
    const listed = await repo.listAudit(10);
    const found = listed.find((r) => r.action === "USER_BAN");
    expect(found?.ipAddress).toBe("203.0.113.9");
    expect(found?.userAgent).toBe("Mozilla/5.0 (operator-laptop)");
  });

  it("keeps the hash chain verifiable across sequential writes", async () => {
    const admin = await newAdmin();
    // the chain is global (one chain over every admin action, which is what makes
    // it tamper-evident across admins), so the first row here links onto whatever
    // was written last rather than onto the genesis hash.
    const tipBefore = await repo.getLatestAuditHash();
    const first = await repo.audit({
      adminId: admin.id, action: "CONFIG_VIEW", targetResource: "config",
      ipAddress: "203.0.113.9", userAgent: "vitest",
    });
    const second = await repo.audit({
      adminId: admin.id, action: "CONFIG_CHANGE", targetResource: "config", targetId: "min_bet",
      afterState: { value: 2 }, ipAddress: "203.0.113.9", userAgent: "vitest",
    });
    expect(first.previousHash).toBe(tipBefore ?? "0".repeat(64));
    expect(first.currentHash).toHaveLength(64);
    expect(second.previousHash).toBe(first.currentHash);
    expect(second.currentHash).not.toBe(first.currentHash);

    const listed = await repo.listAudit(50);
    const idxNew = listed.findIndex((r) => r.currentHash === second.currentHash);
    const idxOld = listed.findIndex((r) => r.currentHash === first.currentHash);
    expect(idxNew).toBeGreaterThanOrEqual(0);
    // listing is newest-first, so the parent sits directly after the child
    expect(idxOld).toBe(idxNew + 1);
    const child = listed[idxNew]!;
    const parent = listed[idxOld]!;
    expect(child.previousHash).toBe(parent.currentHash);
  });

  it("refuses an audit row for an unknown admin (FK integrity)", async () => {
    await expect(
      repo.audit({
        adminId: randomUUID(),
        action: "CONFIG_CHANGE",
        targetResource: "config",
        targetId: "min_bet",
        ipAddress: "203.0.113.9",
        userAgent: "vitest",
      }),
    ).rejects.toThrow();
  });
});

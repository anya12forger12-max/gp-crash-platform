import { describe, it, expect } from "vitest";
import { MULTI_ACCOUNT_CLUSTER_THRESHOLD, detectMultiAccountCluster } from "../src/cluster.js";
import { FakeAdminRiskRepository } from "./fake-repo.js";

function deps(users: string[], threshold?: number) {
  const repo = new FakeAdminRiskRepository();
  const logs: string[] = [];
  let n = 0;
  return {
    repo,
    logs,
    deps: {
      repo,
      usersForDevice: async () => users,
      newId: () => `flag-${++n}`,
      threshold,
      log: (m: string) => logs.push(m),
    },
  };
}

describe("multi-account cluster detection", () => {
  it("uses the prompt threshold: a cluster is more than 2 linked accounts", () => {
    expect(MULTI_ACCOUNT_CLUSTER_THRESHOLD).toBe(2);
  });

  it("does not flag two accounts on one device (shared family phone is not a cluster)", async () => {
    const { repo, deps: d } = deps(["u1", "u2"]);
    const res = await detectMultiAccountCluster("dev-1", d);
    expect(res.clustered).toBe(false);
    expect(res.flagged).toEqual([]);
    expect(await repo.listFlags({ limit: 50 })).toHaveLength(0);
  });

  it("flags every linked account once the threshold is exceeded", async () => {
    const users = ["u1", "u2", "u3"];
    const { repo, deps: d, logs } = deps(users);
    const res = await detectMultiAccountCluster("dev-1", d);
    expect(res.clustered).toBe(true);
    // all three, not just the account whose event triggered the scan
    expect(res.flagged).toEqual(users);

    const flags = await repo.listFlags({ limit: 50 });
    expect(flags).toHaveLength(3);
    expect(flags.map((f) => f.userId).sort()).toEqual(["u1", "u2", "u3"]);
    for (const flag of flags) {
      expect(flag.type).toBe("shared_device");
      expect(flag.status).toBe("open");
      expect(flag.details).toMatchObject({ deviceId: "dev-1", count: 3, threshold: 2 });
    }
    expect(logs[0]).toMatch(/multi-account cluster: 3 users on device dev-1/);
  });

  it("flags each account exactly once per scan and tolerates redelivery", async () => {
    const { repo, deps: d } = deps(["u1", "u2", "u3"]);
    await detectMultiAccountCluster("dev-1", d);
    await detectMultiAccountCluster("dev-1", d);
    // the event bus is at-least-once, so a repeat scan legitimately re-flags;
    // what must hold is that a single scan never double-flags one account
    const flags = await repo.listFlags({ limit: 50 });
    expect(flags).toHaveLength(6);
    for (const scan of [flags.slice(0, 3), flags.slice(3)]) {
      expect(new Set(scan.map((f) => f.userId)).size).toBe(3);
    }
  });

  it("ignores events with no device id", async () => {
    const { repo, deps: d } = deps(["u1", "u2", "u3"]);
    expect((await detectMultiAccountCluster(undefined, d)).clustered).toBe(false);
    expect((await detectMultiAccountCluster("", d)).clustered).toBe(false);
    expect(await repo.listFlags({ limit: 50 })).toHaveLength(0);
  });

  it("propagates a flag-write failure so the bus retries instead of losing the alert", async () => {
    const { deps: d } = deps(["u1", "u2", "u3"]);
    const boom = new Error("db down");
    const failing = { ...d, repo: { createFlag: async () => { throw boom; } } };
    await expect(detectMultiAccountCluster("dev-1", failing)).rejects.toThrow(boom);
  });

  it("honours an injected threshold", async () => {
    const { repo, deps: d } = deps(["u1", "u2"], 1);
    expect((await detectMultiAccountCluster("dev-1", d)).clustered).toBe(true);
    expect(await repo.listFlags({ limit: 50 })).toHaveLength(2);
  });
});

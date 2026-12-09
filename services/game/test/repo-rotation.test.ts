import { describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { serverSeedHash } from "@gp/shared-types";
import { PgGameRepository, type ServerSeedRow } from "../src/repo.js";

function seedRow(seed: string, revealed = false): ServerSeedRow {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    seed,
    seedHash: serverSeedHash(seed),
    revealed,
    revealedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function recordingPool(input: { previous: ServerSeedRow | null; insertFails?: boolean }) {
  const queries: string[] = [];
  const previous = input.previous;
  const next = seedRow("next-seed");
  const client = {
    async query(sql: string) {
      queries.push(sql.trim().split(/\s+/).slice(0, 3).join(" "));
      if (sql.includes("pg_advisory_xact_lock")) return { rows: [] };
      if (sql.includes("FROM server_seeds WHERE revealed = false")) {
        return { rows: previous ? [previous] : [] };
      }
      if (sql.includes("INSERT INTO server_seeds")) {
        if (input.insertFails) throw new Error("simulated insert failure");
        return { rows: [next] };
      }
      return { rows: [] };
    },
    release() {},
  };
  return {
    queries,
    pool: { connect: async () => client } as unknown as Pool,
    next,
  };
}

describe("PgGameRepository.rotateServerSeed", () => {
  it("installs the successor before revealing the predecessor in one transaction", async () => {
    const previous = seedRow("old-seed");
    const { pool, queries, next } = recordingPool({ previous });
    const repo = new PgGameRepository(pool);

    const rotated = await repo.rotateServerSeed("new-seed");

    expect(rotated).toEqual({ previous, next });
    expect(queries[0]).toBe("BEGIN");
    expect(queries.at(-1)).toBe("COMMIT");
    const insert = queries.findIndex((q) => q.startsWith("INSERT INTO server_seeds"));
    const reveal = queries.findIndex((q) => q.startsWith("UPDATE server_seeds"));
    expect(insert).toBeGreaterThan(-1);
    expect(reveal).toBeGreaterThan(insert);
  });

  it("rolls back without revealing the old seed when the successor cannot be inserted", async () => {
    const previous = seedRow("old-seed");
    const { pool, queries } = recordingPool({ previous, insertFails: true });
    const repo = new PgGameRepository(pool);

    await expect(repo.rotateServerSeed("new-seed")).rejects.toThrow("simulated insert failure");

    expect(queries).toContain("ROLLBACK");
    expect(queries.some((q) => q.startsWith("UPDATE server_seeds"))).toBe(false);
    expect(queries).not.toContain("COMMIT");
  });

  it("creates the first seed without attempting to reveal a predecessor", async () => {
    const { pool, queries, next } = recordingPool({ previous: null });
    const repo = new PgGameRepository(pool);

    await expect(repo.rotateServerSeed("new-seed")).resolves.toEqual({ previous: null, next });
    expect(queries.some((q) => q.startsWith("UPDATE server_seeds"))).toBe(false);
  });
});

import { Readable } from "node:stream";
import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { rgDecisionCacheKey, rgGatewayCacheKey } from "@gp/config";
import { responsibleGamingEnvSchema, type ResponsibleGamingEnv } from "../src/env.js";
import { buildResponsibleGamingService } from "../src/app.js";
import { DecisionCache } from "../src/repo.js";
import { FakeResponsibleGamingRepository } from "./fake-repo.js";

const env: ResponsibleGamingEnv = responsibleGamingEnvSchema.parse({
  NODE_ENV: "test",
  DATABASE_URL: "postgres://gp:gp@localhost:5432/gp",
  REDIS_URL: "redis://localhost:6379",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  LOG_LEVEL: "silent",
});

/** Minimal Redis double that exercises the SCAN branch of DecisionCache.invalidate. */
class ScanRedis {
  values = new Map<string, string>();
  keysCalls = 0;

  private matches(pattern: string): string[] {
    const re = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
    return [...this.values.keys()].filter((k) => re.test(k));
  }

  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }
  async set(key: string, value: string, _mode: "EX", _seconds: number): Promise<void> {
    this.values.set(key, value);
  }
  async del(...keys: string[]): Promise<number> {
    let deleted = 0;
    for (const key of keys) deleted += this.values.delete(key) ? 1 : 0;
    return deleted;
  }
  scanStream({ match }: { match: string; count?: number }): NodeJS.ReadableStream {
    return Readable.from([this.matches(match)]);
  }
  async keys(pattern: string): Promise<string[]> {
    this.keysCalls += 1;
    return this.matches(pattern);
  }
}

describe("responsible-gaming mutations invalidate the gateway decision cache", () => {
  let repo: FakeResponsibleGamingRepository;
  let redis: ScanRedis;
  let app: Awaited<ReturnType<typeof buildResponsibleGamingService>>["app"];
  const userId = randomUUID();
  const viewer = { "x-user-id": userId };
  const service = { "x-service-token": env.SERVICE_TOKEN };

  const gatewayKeys = () => [
    rgGatewayCacheKey(userId, "read"),
    rgGatewayCacheKey(userId, "play"),
    rgGatewayCacheKey(userId, "deposit", "50"),
    rgGatewayCacheKey(userId, "withdraw"),
    rgDecisionCacheKey(userId),
  ];

  beforeEach(async () => {
    repo = new FakeResponsibleGamingRepository();
    redis = new ScanRedis();
    ({ app } = await buildResponsibleGamingService({
      env,
      repo,
      cache: new DecisionCache(redis, 15),
      now: () => new Date("2026-09-20T12:00:00.000Z"),
      // Exclusions now fail closed when Auth cannot revoke sessions, so the
      // tests that exercise cache invalidation need a successful Auth hop.
      fetchImpl: (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch,
    }));
    for (const key of gatewayKeys()) await redis.set(key, JSON.stringify({ allowed: true }), "EX", 15);
  });

  it("drops every action-scoped gateway key when a player self-excludes", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/player/exclusions",
      headers: viewer,
      payload: { type: "self_exclusion", reason: "private" },
    });
    expect(res.statusCode).toBe(201);
    expect([...redis.values.keys()]).toEqual([]);
    expect(redis.keysCalls).toBe(0); // SCAN path was used, not KEYS
    await app.close();
  });

  it("drops gateway decisions when a player lowers a limit", async () => {
    const res = await app.inject({
      method: "PUT",
      url: "/v1/player/limits",
      headers: viewer,
      payload: { depositLimit: "200" },
    });
    expect(res.statusCode).toBe(200);
    expect([...redis.values.keys()]).toEqual([]);
    await app.close();
  });

  it("drops gateway decisions when an attestation is recorded", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/internal/attestation",
      headers: service,
      payload: { userId, ageStatus: "verified" },
    });
    expect(res.statusCode).toBe(200);
    expect([...redis.values.keys()]).toEqual([]);
    await app.close();
  });
});

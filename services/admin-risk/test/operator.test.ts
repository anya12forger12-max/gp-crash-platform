import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import RedisMock from "ioredis-mock";
import type TypeRedis from "ioredis";
import {
  deterministicOperatorEventId,
  verifyLaunchToken,
  verifyOperatorSignature,
} from "@gp/shared-types";
import { adminRiskEnvSchema, type AdminRiskEnv } from "../src/env.js";
import { buildAdminService } from "../src/app.js";
import {
  createOperatorLaunch,
  dispatchOperatorCallbacks,
  enqueueOperatorCallbackForEvent,
  type OperatorAuditInput,
} from "../src/operator.js";
import { FakeAdminRiskRepository } from "./fake-repo.js";
import { mintAdminToken } from "../src/tokens.js";

const USER = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const BET = "4d3b9d0e-1a2f-4c8e-9f31-7c1b2a3d4e5f";
const ROUND = "a1b2c3d4-0000-4000-8000-000000000001";
const AUDIT_ADMIN = "3f776887-af78-4c41-841a-95f1304e248d";
const NOW = "2026-11-28T00:00:00.000Z";
const NOW_MS = Date.parse(NOW);

const baseEnv = {
  NODE_ENV: "test",
  DATABASE_URL: "postgres://gp:gp@localhost:5432/gp",
  REDIS_URL: "redis://localhost:6379",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  ADMIN_JWT_SECRET: "0123456789abcdef1234567890",
  ADMIN_JWT_TTL_MS: 900000,
  AUTH_URL: "http://localhost:3001",
};

const disabledEnv: AdminRiskEnv = adminRiskEnvSchema.parse(baseEnv);
const enabledEnv: AdminRiskEnv = adminRiskEnvSchema.parse({
  ...baseEnv,
  OPERATOR_INTEGRATION_ENABLED: "true",
  OPERATOR_ID: "operator-1",
  OPERATOR_CALLBACK_BASE_URL: "https://operator.example.com/settlement",
  OPERATOR_LAUNCH_SECRET: "l".repeat(32),
  OPERATOR_CALLBACK_SECRET: "c".repeat(32),
  OPERATOR_LAUNCH_URL: "https://operator.example.com/launch",
  OPERATOR_LAUNCH_RETURN_URL: "https://player.example.com/return",
  OPERATOR_AUDIT_ADMIN_ID: AUDIT_ADMIN,
});

function fakeRedis(result: string | null = "OK"): { redis: TypeRedis; calls: unknown[][] } {
  const calls: unknown[][] = [];
  const redis = {
    set: async (...args: unknown[]) => {
      calls.push(args);
      return result;
    },
  } as unknown as TypeRedis;
  return { redis, calls };
}

function fakeFetch(handler: (url: string, init: RequestInit) => { status: number }): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const response = handler(String(url), init ?? {});
    return { status: response.status, ok: response.status >= 200 && response.status < 300 } as Response;
  }) as unknown as typeof fetch;
}

function headersOf(init: RequestInit): Record<string, string> {
  return init.headers as Record<string, string>;
}

describe("operator launch", () => {
  const body = { userId: USER, returnUrl: enabledEnv.OPERATOR_LAUNCH_RETURN_URL!, sessionId: ROUND };

  it("is fail-closed when disabled", async () => {
    const { redis, calls } = fakeRedis();
    expect(await createOperatorLaunch({ env: disabledEnv, redis }, body, NOW_MS)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("signs a short-lived token in the launch URL fragment", async () => {
    const { redis, calls } = fakeRedis();
    const result = await createOperatorLaunch({ env: enabledEnv, redis }, body, NOW_MS);
    expect(result).not.toBeNull();
    expect(result!.expiresAt).toBe(new Date(NOW_MS + 60_000).toISOString());
    expect(result!.launchUrl).toContain(`#launch=${result!.launchToken}`);
    expect(result!.launchUrl).not.toContain("?launch=");
    expect(verifyLaunchToken(result!.launchToken, enabledEnv.OPERATOR_LAUNCH_SECRET!, "operator-1", Math.floor(NOW_MS / 1000) + 1))
      .toMatchObject({ sub: USER, operatorId: "operator-1", returnUrl: body.returnUrl, sessionId: ROUND });
    expect(calls[0]).toEqual([`operator:launch:${verifyLaunchToken(result!.launchToken, enabledEnv.OPERATOR_LAUNCH_SECRET!, "operator-1", Math.floor(NOW_MS / 1000) + 1)!.jti}`, "1", "EX", 60, "NX"]);
  });

  it("refuses an unexpected return URL or a replayed jti", async () => {
    const { redis } = fakeRedis();
    expect(await createOperatorLaunch({ env: enabledEnv, redis }, { ...body, returnUrl: "https://evil.example.com" }, NOW_MS)).toBeNull();
    const replay = fakeRedis(null);
    expect(await createOperatorLaunch({ env: enabledEnv, redis: replay.redis }, body, NOW_MS)).toBeNull();
  });

  it("rejects unauthenticated launch calls and serves the canonical envelope", async () => {
    const app = await buildAdminService({ env: enabledEnv, repo: new FakeAdminRiskRepository(), redis: new RedisMock() as unknown as TypeRedis });
    const unauth = await app.inject({ method: "POST", url: "/v1/operator/launch", payload: body });
    expect(unauth.statusCode).toBe(401);
    expect(unauth.json().error.code).toBe("UNAUTHORIZED");

    const ok = await app.inject({
      method: "POST",
      url: "/v1/operator/launch",
      headers: { "x-service-token": enabledEnv.SERVICE_TOKEN },
      payload: body,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.launchUrl).toContain("#launch=");

    const bad = await app.inject({
      method: "POST",
      url: "/v1/operator/launch",
      headers: { "x-service-token": enabledEnv.SERVICE_TOKEN },
      payload: { userId: USER, returnUrl: "https://evil.example.com" },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe("VALIDATION_ERROR");
    await app.close();
  });

  it("returns SERVICE_UNAVAILABLE from the route when disabled", async () => {
    const app = await buildAdminService({ env: disabledEnv, repo: new FakeAdminRiskRepository(), redis: new RedisMock() as unknown as TypeRedis });
    const res = await app.inject({
      method: "POST",
      url: "/v1/operator/launch",
      headers: { "x-service-token": disabledEnv.SERVICE_TOKEN },
      payload: body,
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe("SERVICE_UNAVAILABLE");
    await app.close();
  });
});

describe("operator settlement outbox", () => {
  const placed = {
    betId: BET,
    userId: USER,
    roundId: ROUND,
    amount: "10.00000000",
  };

  it("mirrors committed game events once with a stable UUID event id", async () => {
    const repo = new FakeAdminRiskRepository();
    const event = { type: "bet.placed", payload: { ...placed, username: "ignored" } };
    const first = await enqueueOperatorCallbackForEvent({ env: enabledEnv, repo }, event, NOW);
    await enqueueOperatorCallbackForEvent({ env: enabledEnv, repo }, event, NOW);
    expect(first).not.toBeNull();
    expect(repo.operatorOutbox).toHaveLength(1);
    expect(repo.operatorOutbox[0]).toMatchObject({
      id: deterministicOperatorEventId({ type: "debit", betId: BET, roundId: ROUND }),
      type: "debit",
      amount: "10.00000000",
      status: "pending",
      attempts: 0,
    });
    expect(JSON.stringify(repo.operatorOutbox[0]!.payload)).toContain("10.00000000");
  });

  it("maps cash-out to credit, cancellation to rollback, and ignores losses", async () => {
    const repo = new FakeAdminRiskRepository();
    const base = { ...placed, payout: "25.00000000" };
    await enqueueOperatorCallbackForEvent({ env: enabledEnv, repo }, { type: "bet.settled", payload: { ...base, status: "cashed_out" } }, NOW);
    await enqueueOperatorCallbackForEvent({ env: enabledEnv, repo }, { type: "bet.settled", payload: { ...base, status: "cancelled" } }, NOW);
    await enqueueOperatorCallbackForEvent({ env: enabledEnv, repo }, { type: "bet.settled", payload: { ...base, payout: "0.00000000", status: "lost" } }, NOW);
    expect(repo.operatorOutbox.map((r) => [r.type, r.amount])).toEqual([
      ["credit", "25.00000000"],
      ["rollback", "10.00000000"],
    ]);
  });

  it("pads short game amounts to the 8dp operator wire form", async () => {
    const repo = new FakeAdminRiskRepository();
    const short = { ...placed, amount: "10", payout: "25" };
    expect(await enqueueOperatorCallbackForEvent({ env: enabledEnv, repo }, { type: "bet.placed", payload: short }, NOW)).not.toBeNull();
    expect(await enqueueOperatorCallbackForEvent({ env: enabledEnv, repo }, { type: "bet.settled", payload: { ...short, status: "cashed_out" } }, NOW)).not.toBeNull();
    expect(await enqueueOperatorCallbackForEvent({ env: enabledEnv, repo }, { type: "bet.settled", payload: { ...short, status: "cancelled" } }, NOW)).not.toBeNull();
    expect(repo.operatorOutbox.map((r) => [r.type, r.amount])).toEqual([
      ["debit", "10.00000000"],
      ["credit", "25.00000000"],
      ["rollback", "10.00000000"],
    ]);
    expect(repo.operatorOutbox.every((r) => typeof r.payload.amount === "string" && /^\d+\.\d{8}$/.test(r.payload.amount))).toBe(true);
  });

  it("does not enqueue anything when disabled or on malformed events", async () => {
    const repo = new FakeAdminRiskRepository();
    expect(await enqueueOperatorCallbackForEvent({ env: disabledEnv, repo }, { type: "bet.placed", payload: placed }, NOW)).toBeNull();
    expect(await enqueueOperatorCallbackForEvent({ env: enabledEnv, repo }, { type: "bet.placed", payload: { ...placed, amount: 10 } }, NOW)).toBeNull();
    expect(await enqueueOperatorCallbackForEvent({ env: enabledEnv, repo }, { type: "round.crashed", payload: {} }, NOW)).toBeNull();
    expect(repo.operatorOutbox).toHaveLength(0);
  });

  it("delivers signed callbacks and marks the row delivered", async () => {
    const repo = new FakeAdminRiskRepository();
    const entry = await repo.enqueueOperatorCallback({
      id: deterministicOperatorEventId({ type: "debit", betId: BET, roundId: ROUND }),
      betId: BET,
      roundId: ROUND,
      userId: USER,
      type: "debit",
      amount: "10.00000000",
      payload: {
        type: "debit",
        eventId: deterministicOperatorEventId({ type: "debit", betId: BET, roundId: ROUND }),
        betId: BET,
        roundId: ROUND,
        userId: USER,
        amount: "10.00000000",
        occurredAt: NOW,
      },
      idempotencyKey: deterministicOperatorEventId({ type: "debit", betId: BET, roundId: ROUND }),
      nextAttemptAt: NOW,
    });
    let seen: { url: string; init: RequestInit } | null = null;
    const result = await dispatchOperatorCallbacks({
      env: enabledEnv,
      repo,
      now: () => new Date(NOW_MS),
      fetchImpl: fakeFetch((url, init) => {
        seen = { url, init };
        return { status: 200 };
      }),
      audit: async () => { throw new Error("audit must not run on success"); },
    });
    expect(result).toMatchObject({ entries: 1, delivered: 1, retried: 0, dead: 0 });
    expect(repo.operatorOutbox[0]).toMatchObject({ id: entry.id, status: "delivered", attempts: 1, lastError: null });
    expect(seen!.url).toBe("https://operator.example.com/settlement/wallet/debit");
    expect(headersOf(seen!.init)).toMatchObject({ "Idempotency-Key": entry.id, "X-Operator-Event-Id": entry.id });
    expect(verifyOperatorSignature(String(seen!.init.body), headersOf(seen!.init)["X-Operator-Signature"]!, enabledEnv.OPERATOR_CALLBACK_SECRET!, 300, Math.floor(NOW_MS / 1000))).toBe(true);
    expect(JSON.parse(String(seen!.init.body)).amount).toBe("10.00000000");
  });

  it("retries transport/5xx failures and dead-letters deterministic 4xx with an audit row", async () => {
    const setup = async () => {
      const repo = new FakeAdminRiskRepository();
      await repo.enqueueOperatorCallback({
        id: randomUUID(),
        betId: BET,
        roundId: ROUND,
        userId: USER,
        type: "credit",
        amount: "25.00000000",
        payload: { type: "credit", amount: "25.00000000" },
        idempotencyKey: randomUUID(),
        nextAttemptAt: NOW,
      });
      return repo;
    };
    const audits: OperatorAuditInput[] = [];
    const audit = async (input: OperatorAuditInput) => { audits.push(input); };

    const retryRepo = await setup();
    const retry = await dispatchOperatorCallbacks({
      env: enabledEnv,
      repo: retryRepo,
      now: () => new Date(NOW_MS),
      fetchImpl: fakeFetch(() => ({ status: 503 })),
      audit,
    });
    expect(retry).toMatchObject({ retried: 1, dead: 0 });
    expect(retryRepo.operatorOutbox[0]).toMatchObject({ status: "pending", attempts: 1, nextAttemptAt: new Date(NOW_MS + 1000).toISOString() });
    expect(audits).toHaveLength(1);

    const deadRepo = await setup();
    const dead = await dispatchOperatorCallbacks({
      env: enabledEnv,
      repo: deadRepo,
      now: () => new Date(NOW_MS),
      fetchImpl: fakeFetch(() => ({ status: 400 })),
      audit,
    });
    expect(dead).toMatchObject({ retried: 0, dead: 1 });
    expect(deadRepo.operatorOutbox[0]).toMatchObject({ status: "dead", attempts: 1, lastError: "HTTP 400" });
    expect(audits).toHaveLength(2);
    expect(audits[1]!.entry.type).toBe("credit");
  });

  it("never touches the network or outbox when disabled", async () => {
    const repo = new FakeAdminRiskRepository();
    const result = await dispatchOperatorCallbacks({
      env: disabledEnv,
      repo,
      now: () => new Date(NOW_MS),
      fetchImpl: fakeFetch(() => { throw new Error("network must not be called"); }),
      audit: async () => { throw new Error("audit must not be called"); },
    });
    expect(result).toEqual({ delivered: 0, retried: 0, dead: 0, entries: 0 });
    expect(repo.operatorOutbox).toHaveLength(0);
  });

  it("exposes read-only outbox rows to finance with the canonical envelope", async () => {
    const repo = new FakeAdminRiskRepository();
    await repo.createAdmin({
      id: AUDIT_ADMIN,
      email: "finance@gp.local",
      passwordHash: "unused",
      role: "finance",
      totpSecret: "unused",
    });
    await repo.enqueueOperatorCallback({
      id: randomUUID(),
      betId: BET,
      roundId: ROUND,
      userId: USER,
      type: "debit",
      amount: "10.00000000",
      payload: { internal: "hidden" },
      idempotencyKey: randomUUID(),
      nextAttemptAt: NOW,
    });
    const app = await buildAdminService({ env: enabledEnv, repo, redis: new RedisMock() as unknown as TypeRedis });
    const token = mintAdminToken(enabledEnv.ADMIN_JWT_SECRET, {
      adminId: AUDIT_ADMIN,
      role: "finance",
      ip: "127.0.0.1",
      userAgent: "lightMyRequest",
    }, enabledEnv.ADMIN_JWT_TTL_MS);
    const res = await app.inject({
      method: "GET",
      url: "/v1/admin/operator/outbox?status=pending&limit=10",
      headers: { authorization: `Bearer ${token}`, "user-agent": "lightMyRequest" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({
      items: [expect.objectContaining({ type: "debit", amount: "10.00000000", status: "pending" })],
      nextCursor: null,
    });
    expect(res.json().data.items[0]).not.toHaveProperty("payload");
    await app.close();
  });

  it("refuses the outbox route when support calls it or the bridge is disabled", async () => {
    const repo = new FakeAdminRiskRepository();
    const supportId = randomUUID();
    await repo.createAdmin({ id: supportId, email: "support@gp.local", passwordHash: "unused", role: "support", totpSecret: "unused" });
    const token = mintAdminToken(enabledEnv.ADMIN_JWT_SECRET, {
      adminId: supportId,
      role: "support",
      ip: "127.0.0.1",
      userAgent: "lightMyRequest",
    }, enabledEnv.ADMIN_JWT_TTL_MS);
    const app = await buildAdminService({ env: enabledEnv, repo, redis: new RedisMock() as unknown as TypeRedis });
    const forbidden = await app.inject({
      method: "GET",
      url: "/v1/admin/operator/outbox",
      headers: { authorization: `Bearer ${token}`, "user-agent": "lightMyRequest" },
    });
    expect(forbidden.statusCode).toBe(403);
    await app.close();

    await repo.createAdmin({ id: AUDIT_ADMIN, email: "root@gp.local", passwordHash: "unused", role: "superadmin", totpSecret: "unused" });
    const disabled = await buildAdminService({ env: disabledEnv, repo, redis: new RedisMock() as unknown as TypeRedis });
    const adminToken = mintAdminToken(disabledEnv.ADMIN_JWT_SECRET, {
      adminId: AUDIT_ADMIN,
      role: "superadmin",
      ip: "127.0.0.1",
      userAgent: "lightMyRequest",
    }, disabledEnv.ADMIN_JWT_TTL_MS);
    const res = await disabled.inject({
      method: "GET",
      url: "/v1/admin/operator/outbox",
      headers: { authorization: `Bearer ${adminToken}`, "user-agent": "lightMyRequest" },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe("SERVICE_UNAVAILABLE");
    await disabled.close();
  });
});

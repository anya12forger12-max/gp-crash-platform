import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import RedisMock from "ioredis-mock";
import type TypeRedis from "ioredis";

import { adminRiskEnvSchema } from "../src/env.js";
import { buildAdminService } from "../src/app.js";
import { FakeAdminRiskRepository } from "./fake-repo.js";
import { generateTotpSecret, totp } from "../src/totp.js";
import { mintAdminToken } from "../src/tokens.js";

const env = adminRiskEnvSchema.parse({
  NODE_ENV: "test",
  DATABASE_URL: "postgres://gp:gp@localhost:5432/gp",
  REDIS_URL: "redis://localhost:6379",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  ADMIN_JWT_SECRET: "0123456789abcdef1234567890",
  ADMIN_JWT_TTL_MS: 900000,
  AUTH_URL: "http://localhost:3001",
  OTA_URL: "http://ota:3009",
});

const bundle = {
  version: "1.2.3",
  filename: "web-1.2.3.zip",
  checksum: "a".repeat(64),
  minNativeVersion: "1.0.0",
};

describe("admin OTA bundle client", () => {
  const calls: Array<{ method: string; url: string; body?: unknown }> = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const method = String(init?.method ?? "GET");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(url), body });
    const data = method === "GET" ? { items: [{ id: 1, version: "1.2.3", active: true }] } : { ok: true };
    return { ok: true, json: async () => ({ success: true, data }) } as unknown as Response;
  }) as unknown as typeof fetch;

  const setup = async () => {
    calls.length = 0;
    const repo = new FakeAdminRiskRepository();
    const redis = new RedisMock() as unknown as TypeRedis;
    const secret = generateTotpSecret();
    const id = randomUUID();
    await repo.createAdmin({
      id,
      email: `ota-admin-${id.slice(0, 8)}@gp.local`,
      passwordHash: await bcrypt.hash("AdminPass_2026!", 4),
      role: "superadmin",
      totpSecret: secret,
    });
    const token = mintAdminToken(env.ADMIN_JWT_SECRET, { adminId: id, role: "superadmin", ip: "127.0.0.1", userAgent: "lightMyRequest" }, env.ADMIN_JWT_TTL_MS);
    const app = await buildAdminService({ env, repo, redis, fetchImpl });
    return { app, token, secret };
  };

  it("returns OTA's { items } envelope without re-wrapping it", async () => {
    const { app, token } = await setup();
    const res = await app.inject({
      method: "GET",
      url: "/v1/admin/bundles",
      headers: { authorization: `Bearer ${token}`, "user-agent": "lightMyRequest" },
    });
    expect(res.statusCode).toBe(200);
    // apps/admin BundlesPage reads data.items directly; { bundles: { items } }
    // left it stuck on the loading skeleton forever.
    expect(res.json().data).toEqual({ items: [{ id: 1, version: "1.2.3", active: true }] });
    await app.close();
  });

  it("posts the flat bundle shape OTA validates", async () => {
    const { app, token, secret } = await setup();
    const res = await app.inject({
      method: "POST",
      url: "/v1/admin/bundles",
      headers: {
        authorization: `Bearer ${token}`,
        "user-agent": "lightMyRequest",
        "x-totp": totp(secret),
      },
      payload: { bundle },
    });
    expect(res.statusCode).toBe(200);
    const post = calls.find((c) => c.method === "POST");
    expect(post?.body).toEqual(bundle);
    expect(post?.body).not.toHaveProperty("bundle");
    await app.close();
  });
});

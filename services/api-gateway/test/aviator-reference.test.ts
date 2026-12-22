import { describe, it, expect, vi } from "vitest";
import jwt from "jsonwebtoken";
import Redis from "ioredis-mock";
import { aviatorSignature, JWT_AUDIENCE } from "@gp/shared-types";
import { gatewayEnvSchema } from "../src/env.js";
import { buildGateway } from "../src/app.js";

/** Prompt 1's public root paths and signed operator surface at the real edge. */
const PLAYER_ID = "00000000-0000-4000-8000-000000000123";

const env = gatewayEnvSchema.parse({
  NODE_ENV: "test",
  SERVICE_TOKEN: "0123456789abcdef",
  JWT_ACCESS_SECRET: "0123456789abcdef",
  JWT_REFRESH_SECRET: "0123456789abcdef",
  ADMIN_JWT_SECRET: "fedcba9876543210",
  AUTH_URL: "http://auth:3001",
  WALLET_URL: "http://wallet:3002",
  GAME_URL: "http://game:3003",
  REALTIME_URL: "http://realtime:3004",
  HISTORY_URL: "http://history:3005",
  PAYMENT_URL: "http://payment:3006",
  VIP_URL: "http://vip:3007",
  REFERRAL_URL: "http://referral:3008",
  OTA_URL: "http://ota:3009",
  ADMIN_RISK_URL: "http://admin-risk:3010",
  OPERATOR_API_KEY: "operator-api-key-0123456789",
  OPERATOR_WEBHOOK_SECRET: "operator-hmac-secret-0123456789",
  OPERATOR_LAUNCH_BASE_URL: "https://play.example.invalid/",
  LOG_LEVEL: "silent",
});

const playerToken = jwt.sign(
  { sub: PLAYER_ID, role: "player", deviceId: "dev-1" },
  env.JWT_ACCESS_SECRET,
  { algorithm: "HS256", audience: JWT_AUDIENCE },
);

type ProxyResult = { status: number; headers: Headers; body: string };
type ProxyFn = (url: string, init: RequestInit) => Promise<ProxyResult>;

async function build(operatorEnv = env) {
  const redis = new Redis();
  const proxy = vi.fn(async () => ({
    status: 200,
    headers: new Headers({ "content-type": "application/json" }),
    body: JSON.stringify({ request_id: "", success: true, data: {} }),
  })) as unknown as ProxyFn;
  const app = await buildGateway({
    env: operatorEnv,
    redis,
    proxy,
    responsibleGaming: async () => ({ allowed: true }),
  });
  return { app, redis, proxy, calls: (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][] };
}

function signed(raw: string, overrides: Record<string, string> = {}) {
  const timestamp = String(Date.now());
  return {
    "content-type": "application/json",
    "x-api-key": env.OPERATOR_API_KEY ?? "",
    "x-timestamp": timestamp,
    "x-signature": aviatorSignature(raw, timestamp, env.OPERATOR_WEBHOOK_SECRET ?? ""),
    ...overrides,
  };
}

describe("prompt 1 player REST at the gateway", () => {
  it("rewrites root reference paths to the game adapter and keeps the verified identity", async () => {
    const { app, calls } = await build();
    try {
      const res = await app.inject({
        method: "GET",
        url: "/v1/rounds?limit=5",
        headers: { authorization: `Bearer ${playerToken}` },
      });
      expect(res.statusCode).toBe(200);
      expect(calls[0]?.[0]).toBe("http://game:3003/v1/aviator/rounds?limit=5");
      const headers = calls[0]?.[1].headers as Record<string, string>;
      expect(headers["x-user-id"]).toBe(PLAYER_ID);
      expect(headers["x-device-id"]).toBe("dev-1");
    } finally {
      await app.close();
    }
  });

  it("keeps player round range filters in the forwarded query", async () => {
    const { app, calls } = await build();
    try {
      const res = await app.inject({
        method: "GET",
        url: "/v1/rounds?from=2026-01-01T00%3A00%3A00.000Z&to=2026-01-02T00%3A00%3A00.000Z&limit=5",
        headers: { authorization: `Bearer ${playerToken}` },
      });
      expect(res.statusCode).toBe(200);
      expect(calls[0]?.[0]).toBe(
        "http://game:3003/v1/aviator/rounds?from=2026-01-01T00%3A00%3A00.000Z&to=2026-01-02T00%3A00%3A00.000Z&limit=5",
      );
    } finally {
      await app.close();
    }
  });

  it("forwards signed operator round range filters", async () => {
    const { app, calls } = await build();
    try {
      const res = await app.inject({
        method: "GET",
        url: "/v1/operator/rounds?limit=5&from=2026-01-01T00%3A00%3A00.000Z&to=2026-01-02T00%3A00%3A00.000Z",
        headers: signed(""),
      });
      expect(res.statusCode).toBe(200);
      expect(calls[0]?.[0]).toBe(
        "http://game:3003/v1/aviator/rounds?limit=5&from=2026-01-01T00%3A00%3A00.000Z&to=2026-01-02T00%3A00%3A00.000Z",
      );
    } finally {
      await app.close();
    }
  });

  it("rejects an impossible operator range with the reference error requestId", async () => {
    const { app, proxy } = await build();
    try {
      const res = await app.inject({
        method: "GET",
        url: "/v1/operator/rounds?from=2026-02-30T00%3A00%3A00.000Z",
        headers: signed(""),
      });
      expect(res.statusCode).toBe(422);
      expect(proxy).not.toHaveBeenCalled();
      expect(res.json().error.code).toBe("VALIDATION_FAILED");
      expect(res.json().error.requestId).toBe(res.json().request_id);
      expect(res.json().error.requestId).toEqual(expect.any(String));
      expect(res.json().error.requestId.length).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  });

  it("forwards fairness request bodies to the same adapter", async () => {
    const { app, calls } = await build();
    try {
      const body = JSON.stringify({ serverSeed: "a".repeat(64), clientSeed: "client", nonce: 1 });
      const res = await app.inject({
        method: "POST",
        url: "/v1/fairness/verify",
        headers: { authorization: `Bearer ${playerToken}`, "content-type": "application/json" },
        payload: body,
      });
      expect(res.statusCode).toBe(200);
      expect(calls[0]?.[0]).toBe("http://game:3003/v1/aviator/fairness/verify");
      expect(calls[0]?.[1].body).toBe(body);
    } finally {
      await app.close();
    }
  });

  it("still requires a player token on every reference read", async () => {
    const { app, proxy } = await build();
    try {
      for (const path of ["/v1/me", "/v1/rounds", "/v1/bets", "/v1/rules"]) {
        const res = await app.inject({ method: "GET", url: path });
        expect(res.statusCode, path).toBe(401);
      }
      expect(proxy).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});

describe("prompt 1 signed operator surface", () => {
  it("fails closed when the operator secrets are not configured", async () => {
    const closedEnv = gatewayEnvSchema.parse({
      ...env,
      OPERATOR_API_KEY: undefined,
      OPERATOR_WEBHOOK_SECRET: undefined,
    });
    const { app, proxy } = await build(closedEnv);
    try {
      const res = await app.inject({
        method: "GET",
        url: "/v1/operator/rounds",
        headers: signed(""),
      });
      expect(res.statusCode).toBe(503);
      expect(proxy).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("rejects a wrong API key, a wrong signature and a stale timestamp", async () => {
    const { app } = await build();
    try {
      const wrongKey = await app.inject({
        method: "GET",
        url: "/v1/operator/rounds",
        headers: signed("", { "x-api-key": "some-other-key" }),
      });
      expect(wrongKey.statusCode).toBe(401);
      expect(wrongKey.json().error.details.platformCode).toBe("UNAUTHORIZED");
      expect(wrongKey.json().error.requestId).toBe(wrongKey.json().request_id);
      expect(wrongKey.json().error.requestId).toEqual(expect.any(String));

      const badSignature = await app.inject({
        method: "GET",
        url: "/v1/operator/rounds",
        headers: signed("", { "x-signature": "deadbeef" }),
      });
      expect(badSignature.statusCode).toBe(401);

      const stale = await app.inject({
        method: "GET",
        url: "/v1/operator/rounds",
        headers: signed("", { "x-timestamp": String(Date.now() - 10 * 60 * 1000) }),
      });
      expect(stale.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("forwards exact wallet bytes and signature headers without a player token", async () => {
    const { app, calls } = await build();
    try {
      const raw = '{ "txId": "tx-1", "memo": "café" }';
      const rawHeaders = signed(raw);
      const res = await app.inject({
        method: "POST",
        url: "/v1/operator/wallet/debit",
        headers: rawHeaders,
        payload: raw,
      });
      expect(res.statusCode).toBe(200);
      expect(calls[0]?.[0]).toBe("http://wallet:3002/v1/operator/wallet/debit");
      const init = calls[0]?.[1];
      expect(init?.body).toBe(raw);
      const headers = init?.headers as Record<string, string>;
      expect(headers["x-signature"]).toBe(rawHeaders["x-signature"]);
      expect(headers["x-timestamp"]).toBe(rawHeaders["x-timestamp"]);
      expect(headers.authorization).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it("routes signed player-bet reads to the game internal view with service auth", async () => {
    const { app, calls } = await build();
    try {
      const res = await app.inject({
        method: "GET",
        url: `/v1/operator/players/${PLAYER_ID}/bets?limit=3`,
        headers: signed(""),
      });
      expect(res.statusCode).toBe(200);
      expect(calls[0]?.[0]).toBe(
        `http://game:3003/internal/aviator/players/${PLAYER_ID}/bets?limit=3`,
      );
      expect((calls[0]?.[1].headers as Record<string, string>)["x-service-token"]).toBe(env.SERVICE_TOKEN);
    } finally {
      await app.close();
    }
  });

  it("creates an opaque launch ticket instead of minting a bearer token", async () => {
    const { app, redis, proxy } = await build();
    try {
      const body = JSON.stringify({
        operatorId: "operator-1",
        playerId: PLAYER_ID,
        currency: "INR",
        language: "en",
        mode: "demo",
      });
      const res = await app.inject({
        method: "POST",
        url: "/v1/operator/launch",
        headers: signed(body),
        payload: body,
      });
      expect(res.statusCode).toBe(201);
      const data = res.json().data as { launch: string; launchUrl: string; expiresAt: string };
      const url = new URL(data.launchUrl);
      expect(url.origin).toBe("https://play.example.invalid");
      expect(url.searchParams.get("demo")).toBe("1");
      expect(url.searchParams.get("launch")).toMatch(/^[0-9a-f]{32}$/);
      expect(data.launch).toBe(url.searchParams.get("launch"));
      expect(url.searchParams.get("launch")).not.toContain(".");
      expect(await redis.get(`aviator:launch:${url.searchParams.get("launch")}`)).toContain(PLAYER_ID);
      expect(proxy).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("accepts the prompt's bearer API key and translates mode:real to play", async () => {
    const { app, redis } = await build();
    try {
      const body = JSON.stringify({
        operatorId: "op_123",
        playerId: PLAYER_ID,
        currency: "INR",
        language: "en",
        mode: "real",
      });
      const timestamp = String(Date.now());
      const res = await app.inject({
        method: "POST",
        url: "/v1/operator/launch",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${env.OPERATOR_API_KEY}`,
          "x-timestamp": timestamp,
          "x-signature": aviatorSignature(body, timestamp, env.OPERATOR_WEBHOOK_SECRET ?? ""),
        },
        payload: body,
      });
      expect(res.statusCode).toBe(201);
      const launch = new URL((res.json().data as { launchUrl: string }).launchUrl)
        .searchParams.get("launch");
      expect(await redis.get(`aviator:launch:${launch}`)).toContain('"mode":"play"');
      // A paid-looking reference mode never enables a real-money path.
      expect((res.json().data as { launchUrl: string }).launchUrl).not.toContain("real");
    } finally {
      await app.close();
    }
  });

  it("enforces an operator block on the player's next authenticated request", async () => {
    const { app, proxy } = await build();
    try {
      const body = JSON.stringify({ playerId: PLAYER_ID, reason: "operator review" });
      const block = await app.inject({
        method: "POST",
        url: `/v1/operator/players/${PLAYER_ID}/block`,
        headers: signed(body),
        payload: body,
      });
      expect(block.statusCode).toBe(201);

      const me = await app.inject({
        method: "GET",
        url: "/v1/me",
        headers: { authorization: `Bearer ${playerToken}` },
      });
      expect(me.statusCode).toBe(403);
      expect(me.json().error.code).toBe("PLAYER_BLOCKED");
      expect(proxy).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("does not fall through to the player wildcard for unknown operator paths", async () => {
    const { app, proxy } = await build();
    try {
      const res = await app.inject({
        method: "GET",
        url: "/v1/operator/nope",
        headers: signed(""),
      });
      expect(res.statusCode).toBe(404);
      expect(proxy).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});

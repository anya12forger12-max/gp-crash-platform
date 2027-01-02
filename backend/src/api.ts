import express, { type Request, type Response, type NextFunction } from "express";
import { randomUUID, createHmac, timingSafeEqual } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir, homedir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import Decimal from "decimal.js";
import { z } from "zod";
import { GameEngine } from "./engine.js";
import { WalletService } from "./wallet.js";
import { CrashDatabase } from "./db.js";
import type { NotificationService } from "./notifications.js";
import {
  ANDROID_CHANNEL_IDS,
  PUSH_CATEGORIES,
  PUSH_TEMPLATES,
  type PushService,
} from "./push.js";
import { verifyCrashPoint } from "./fairness.js";
import {
  deleteFirebaseUser,
  firebaseConfigured,
  firebaseRequired,
  firebaseUsingEmulator,
  verifyFirebaseIdToken,
} from "./firebase.js";
import {
  AuthLockout,
  RateLimiter,
  applyApiSecurityHeaders,
  originAllowed,
  parseAllowedOrigins,
  parseTrustProxy,
} from "./security.js";
import {
  type GameConfig,
  type Money,
  type PlayerId,
  type OperatorId,
  type RoundId,
  AVIATOR_ERROR_CODES,
  type AviatorError,
} from "./types.js";

/* ========================================================================
   REST API — player-facing HTTP endpoints.

   Based on the PDFs (API Design §5).

   Endpoints:
   - GET  /v1/me              Player profile, balance, limits
   - GET  /v1/rounds          Recent rounds (paginated)
   - GET  /v1/rounds/:id      One round (seed hash, crash point if settled)
   - GET  /v1/bets            Player's bet history (paginated)
   - GET  /v1/bets/:id        One bet with settlement
   - GET  /v1/stats/top       Top wins (period filter)
   - POST /v1/fairness/verify Verify crash point from seed
   - GET  /v1/rules           Rules, RTP, limits
   - GET  /download           Frontend dist archive
   - GET  /download/apk       Android APK
   - GET  /healthz            Health
   ======================================================================== */

export interface ApiDeps {
  db: CrashDatabase;
  engine: GameEngine;
  wallet: WalletService;
  config: GameConfig;
  /** Operator id used by the sandbox wallet surface. */
  operatorId?: string;
  /** Default currency configured for the deployment. */
  currency?: string;
  /** Notification fan-out (in-app, web push, FCM, operator alerts). */
  notifier?: NotificationService;
  /** Durable FCM push queue (two fixed categories only). */
  push?: PushService;
}

/* ========================================================================
   Signed operator wallet surface (API Design §6-7).

   The operator (or the sandbox mock) calls these with:
     X-Timestamp: <epoch ms>
     X-Signature: hex HMAC-SHA256(secret, `${timestamp}.${rawBody}`)
   The signature covers the exact raw bytes, so re-serialising JSON
   invalidates it. Requests outside a 5-minute window are rejected.
   ======================================================================== */

const SIGNATURE_TOLERANCE_MS = 5 * 60 * 1000;
const MONEY_RE = /^\d+(\.\d{1,8})?$/;
const CURRENCY_RE = /^[A-Za-z]{3,10}$/;
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

const operatorWalletBodySchema = z.object({
  txId: z.string().min(4).max(128),
  playerId: z.string().min(1).max(128),
  roundId: z.string().min(1).max(128).optional(),
  betId: z.string().min(1).max(128).optional(),
  amount: z.string().regex(/^\d+(\.\d{1,8})?$/),
  currency: z.string().regex(CURRENCY_RE),
});

const operatorRollbackBodySchema = z.object({
  txId: z.string().min(4).max(128),
  originalTxId: z.string().min(4).max(128),
  reason: z.string().min(3).max(64),
});

const operatorBalanceBodySchema = z.object({
  txId: z.string().min(4).max(128).optional(),
  playerId: z.string().min(1).max(128),
  currency: z.string().regex(CURRENCY_RE),
});

const fairnessVerifySchema = z.object({
  serverSeed: z.string().min(1).max(512),
  clientSeed: z.string().min(1).max(512),
  nonce: z.union([z.number(), z.string()]).optional(),
  crashMax: z.union([z.number(), z.string()]).optional(),
});

const notificationReadSchema = z.object({
  playerId: z.string().min(1).max(128),
  ids: z.array(z.string().min(1).max(128)).max(100).optional(),
});

const pushSubscribeSchema = z.object({
  playerId: z.string().min(1).max(128),
  endpoint: z.string().url().max(2048),
  keys: z.object({
    p256dh: z.string().min(1).max(512),
    auth: z.string().min(1).max(512),
  }),
});

const pushUnsubscribeSchema = z.object({
  playerId: z.string().min(1).max(128),
  endpoint: z.string().min(1).max(2048),
});

const pushTokenString = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), "invalid token");

const pushPrefsFields = {
  appUpdates: z.boolean().optional(),
  accountSecurity: z.boolean().optional(),
  appVersion: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9._+-]+$/)
    .optional(),
};

const deviceTokenSchema = z.object({
  playerId: z.string().min(1).max(128),
  token: pushTokenString,
  platform: z.enum(["android", "ios", "web"]).optional(),
  ...pushPrefsFields,
});

const devicePreferencesSchema = z.object({
  playerId: z.string().min(1).max(128),
  token: pushTokenString,
  ...pushPrefsFields,
});

const deviceUnregisterSchema = z.object({
  playerId: z.string().min(1).max(128),
  token: pushTokenString,
});

const adminPushEventKey = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9:._-]+$/);

const adminPushAppUpdateSchema = z.object({
  version: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[A-Za-z0-9._+-]+$/),
  eventKey: adminPushEventKey.optional(),
});

const adminPushSecurityAlertSchema = z.object({
  playerId: z.string().min(1).max(128),
  template: z.string().min(1).max(64),
  eventKey: adminPushEventKey.optional(),
});

const accountDeleteSchema = z.object({
  playerId: z.string().min(1).max(128),
  confirm: z.literal("DELETE"),
});

function verifyOperatorSignature(req: Request, secret: string): { ok: true } | { ok: false; reason: string } {
  const timestamp = req.header("x-timestamp");
  const signature = req.header("x-signature");
  const rawBody = ((req as any).rawBody as string | undefined) ?? "";
  if (!timestamp || !signature) return { ok: false, reason: "missing signature headers" };
  if (!/^\d{10,16}$/.test(timestamp)) return { ok: false, reason: "bad timestamp" };
  if (Math.abs(Date.now() - Number(timestamp)) > SIGNATURE_TOLERANCE_MS) {
    return { ok: false, reason: "stale timestamp" };
  }
  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest();
  let given: Buffer;
  try {
    given = Buffer.from(signature, "hex");
  } catch {
    return { ok: false, reason: "bad signature" };
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, reason: "bad signature" };
  }
  return { ok: true };
}

function maskUsername(name: string): string {
  if (!name || name.length <= 2) return "***";
  return `${name[0]}***${name[name.length - 1]}`;
}

function fail(res: Response, req: Request, status: number, code: string, message: string) {
  return res.status(status).json({
    request_id: req.headers["x-request-id"],
    success: false,
    error: { code, message },
  });
}

function validationFail(req: Request, res: Response, message: string) {
  return fail(res, req, 422, AVIATOR_ERROR_CODES.VALIDATION_FAILED, message);
}

/**
 * Map a caught route error to a response without echoing internals.
 * Deliberately thrown validation markers carry safe, user-facing messages;
 * anything else is logged and reported as a generic 500.
 */
function failFromError(req: Request, res: Response, err: any) {
  if (err?.__forbidden) {
    return fail(res, req, 403, AVIATOR_ERROR_CODES.FORBIDDEN, String(err.message ?? "forbidden"));
  }
  if (err?.__cursor || err?.__limit || err?.__date || err?.__op) {
    return validationFail(req, res, String(err.message ?? "invalid request"));
  }
  console.error(`API error on ${req.method} ${req.path}:`, err);
  return fail(res, req, 500, AVIATOR_ERROR_CODES.INTERNAL, "Internal server error");
}

function encodeCursor(payload: Record<string, string>): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeCursor(raw: unknown): Record<string, string> {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 1024) {
    throw { __cursor: true, message: "invalid cursor" };
  }
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("bad");
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v !== "string") throw new Error("bad");
      out[k] = v;
    }
    return out;
  } catch {
    throw { __cursor: true, message: "invalid cursor" };
  }
}

/** Bounded identifier without control characters (same rule as the WS). */
function validIdParam(raw: unknown, max = 128): string | null {
  if (typeof raw !== "string" || raw.trim().length === 0 || raw.length > max) return null;
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
  return raw;
}

function parseLimit(raw: unknown, fallback = 50, max = 100): number {
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    throw { __limit: true, message: `limit must be an integer between 1 and ${max}` };
  }
  return n;
}

function parseMoneyValue(value: unknown, field: string): Decimal | null {
  if (value === undefined || value === null || value === "") return null;
  let raw: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw { __limit: true, message: `invalid ${field}` };
    }
    raw = String(value);
  } else if (typeof value === "string") {
    raw = value.trim();
  } else {
    throw { __limit: true, message: `invalid ${field}` };
  }
  if (!MONEY_RE.test(raw)) throw { __limit: true, message: `invalid ${field}` };
  const dec = new Decimal(raw);
  if (!dec.isFinite() || dec.isNegative()) {
    throw { __limit: true, message: `invalid ${field}` };
  }
  return dec;
}

function parseDateParam(raw: unknown, field: string): { iso: string; dateOnly: boolean } | null {
  if (raw === undefined || raw === "") return null;
  if (typeof raw !== "string") throw { __date: true, message: `invalid ${field} date` };
  const value = raw.trim();
  if (DATE_ONLY_RE.test(value)) {
    if (Number.isNaN(Date.parse(`${value}T00:00:00.000Z`))) {
      throw { __date: true, message: `invalid ${field} date` };
    }
    return { iso: value, dateOnly: true };
  }
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw { __date: true, message: `invalid ${field} date` };
  return { iso: new Date(time).toISOString(), dateOnly: false };
}

function parseOptionalNumber(raw: unknown, field: string, min: number, max: number): number | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) {
    throw { __limit: true, message: `invalid ${field}` };
  }
  return n;
}

export function createRestApi(deps: ApiDeps) {
  const { db, engine, wallet, config } = deps;
  const notifier = deps.notifier;
  const push = deps.push;
  const defaultOperatorId = deps.operatorId ?? "op_default";
  const defaultCurrency = (deps.currency ?? "INR").toUpperCase();
  const operatorSecret = process.env.OPERATOR_WEBHOOK_SECRET || "dev-operator-secret";
  const app = express();
  app.disable("x-powered-by");

  // Behind the bundled nginx (or any TLS terminator) X-Forwarded-* is only
  // trusted when TRUST_PROXY says so; otherwise a spoofed header is ignored.
  app.set("trust proxy", parseTrustProxy(process.env.TRUST_PROXY));

  app.use((req, res, next) => {
    applyApiSecurityHeaders(req, res);
    next();
  });

  // Origin allowlist for browser callers. Same-origin requests match by Host;
  // other origins (e.g. the Capacitor app) must be listed in ALLOWED_ORIGINS.
  const allowedOrigins = parseAllowedOrigins(process.env.ALLOWED_ORIGINS);
  app.use((req, res, next) => {
    const origin = req.header("origin");
    if (!origin) return next();
    const allowed = originAllowed(origin, allowedOrigins, req.header("host"));
    if (allowed) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type, Authorization, X-Admin-Key, X-Timestamp, X-Signature, X-Request-Id",
      );
      res.setHeader("Access-Control-Max-Age", "600");
    }
    if (req.method === "OPTIONS") {
      if (!allowed) return fail(res, req, 403, AVIATOR_ERROR_CODES.FORBIDDEN, "Origin not allowed");
      return res.status(204).end();
    }
    // Browsers send Origin on cross-origin state-changing requests; refuse
    // disallowed ones outright instead of relying on response filtering.
    if (!allowed && req.method !== "GET" && req.method !== "HEAD") {
      return fail(res, req, 403, AVIATOR_ERROR_CODES.FORBIDDEN, "Origin not allowed");
    }
    next();
  });

  // Request ID middleware (before limiters so 429s also carry an id).
  app.use((req, res, next) => {
    req.headers["x-request-id"] = req.headers["x-request-id"] || randomUUID();
    next();
  });

  const envPositiveInt = (name: string, fallback: number): number => {
    const raw = process.env[name];
    if (raw === undefined || raw.trim() === "") return fallback;
    const value = Number(raw);
    return Number.isInteger(value) && value > 0 ? value : fallback;
  };

  // Per-IP limits (in-memory, per process). Sensitive surfaces get tighter
  // budgets than ordinary reads; tune with the RATE_LIMIT_* variables.
  const apiLimiter = new RateLimiter(60_000, envPositiveInt("RATE_LIMIT_API_MAX", 600));
  const adminLimiter = new RateLimiter(60_000, envPositiveInt("RATE_LIMIT_ADMIN_MAX", 60));
  const operatorLimiter = new RateLimiter(60_000, envPositiveInt("RATE_LIMIT_OPERATOR_MAX", 240));
  const fairnessLimiter = new RateLimiter(60_000, envPositiveInt("RATE_LIMIT_FAIRNESS_MAX", 60));
  const downloadLimiter = new RateLimiter(60_000, envPositiveInt("RATE_LIMIT_DOWNLOAD_MAX", 10));
  const notifyLimiter = new RateLimiter(60_000, envPositiveInt("RATE_LIMIT_NOTIFY_MAX", 120));
  const adminLockout = new AuthLockout(
    envPositiveInt("ADMIN_LOCKOUT_MAX_FAILURES", 10),
    5 * 60_000,
    envPositiveInt("ADMIN_LOCKOUT_BLOCK_MS", 15 * 60_000),
  );

  const limit = (limiter: RateLimiter) => (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || req.socket.remoteAddress || "unknown";
    const result = limiter.check(key);
    if (!result.allowed) {
      res.setHeader("Retry-After", String(Math.ceil(result.retryAfterMs / 1000)));
      return fail(res, req, 429, AVIATOR_ERROR_CODES.RATE_LIMITED, "Too many requests; slow down");
    }
    next();
  };

  app.use("/v1", limit(apiLimiter));
  app.use("/v1/admin", limit(adminLimiter));
  app.use("/v1/operator", limit(operatorLimiter));
  app.use("/download", limit(downloadLimiter));


  app.use(
    express.json({
      limit: "256kb",
      verify: (req, _res, buf) => {
        // Keep the exact bytes for HMAC verification.
        (req as any).rawBody = buf.toString("utf8");
      },
    }),
  );

  const resolveOperatorId = (req: Request): string => {
    const raw = req.query.operatorId;
    if (raw === undefined) return defaultOperatorId;
    const operatorId = validIdParam(raw);
    if (!operatorId) {
      throw { __op: true, message: "invalid operatorId" };
    }
    // The operator namespace is server configuration; a query override is
    // only possible in explicitly multi-tenant sandbox mode.
    if (operatorId !== defaultOperatorId && process.env.ALLOW_CLIENT_OPERATOR !== "1") {
      throw { __forbidden: true, message: "operatorId is not allowed" };
    }
    return operatorId;
  };

  /* ---------- Health ---------- */
  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok", service: "aviator-crash" });
  });

  const adminKey = process.env.ADMIN_API_KEY || "dev-admin-key";
  const adminKeyMatches = (given: string): boolean => {
    const g = Buffer.from(given);
    const e = Buffer.from(adminKey);
    return g.length === e.length && timingSafeEqual(g, e);
  };
  const requireAdmin = (req: Request, res: Response): boolean => {
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const given = req.header("x-admin-key") ?? "";
    // Always admit the correct key: a per-IP lockout must never lock the real
    // admin out (an attacker sharing the IP could otherwise DoS them). Wrong
    // keys are still throttled, so guessing stays slow.
    if (adminKeyMatches(given)) {
      adminLockout.recordSuccess(ip);
      return true;
    }
    const blockedMs = adminLockout.blockedFor(ip);
    if (blockedMs > 0) {
      res.setHeader("Retry-After", String(Math.ceil(blockedMs / 1000)));
      fail(res, req, 429, AVIATOR_ERROR_CODES.RATE_LIMITED, "Too many failed admin key attempts");
      return false;
    }
    adminLockout.recordFailure(ip);
    fail(res, req, 401, "UNAUTHORIZED", "invalid admin key");
    return false;
  };

  const audit = (action: string, entityType: string, entityId: string, details: unknown) => {
    db.insertAudit({
      id: randomUUID(),
      actor_type: "admin",
      action,
      entity_type: entityType,
      entity_id: entityId,
      details: JSON.stringify(details),
    });
  };

  const requirePlayerAuth = async (req: Request, res: Response, playerId: string): Promise<boolean> => {
    const authz = req.header("authorization") || "";
    const token = authz.startsWith("Bearer ") ? authz.slice("Bearer ".length).trim() : "";
    if (!token) {
      // Match WS auth: once Firebase is configured, anonymous access is refused
      // unless FIREBASE_ALLOW_ANONYMOUS=1 explicitly re-opens sandbox mode.
      if (firebaseRequired() || (firebaseConfigured() && process.env.FIREBASE_ALLOW_ANONYMOUS !== "1")) {
        fail(res, req, 401, "UNAUTHORIZED", "Firebase sign-in required");
        return false;
      }
      // Sandbox/demo mode: allowed only when Firebase is not configured (or
      // explicitly opted into anonymous sandbox mode).
      return true;
    }
    if (!firebaseConfigured()) {
      fail(res, req, 401, "UNAUTHORIZED", "Firebase is not configured");
      return false;
    }
    try {
      const identity = await verifyFirebaseIdToken(token);
      if (!identity) {
        fail(res, req, 401, "UNAUTHORIZED", "Invalid Firebase ID token");
        return false;
      }
      if (identity.uid !== playerId) {
        fail(res, req, 403, "FORBIDDEN", "Token does not match playerId");
        return false;
      }
      return true;
    } catch (err) {
      fail(res, req, 503, "AUTH_UNAVAILABLE", "Identity verification unavailable");
      return false;
    }
  };


  /* ---------- GET /v1/me ---------- */
  app.get("/v1/me", async (req, res) => {
    try {
      const playerId = validIdParam(req.query.playerId);
      if (!playerId) {
        return fail(res, req, 400, "VALIDATION_FAILED", "playerId required");
      }
      if (!(await requirePlayerAuth(req, res, playerId))) return;
      const opId = resolveOperatorId(req);
      const currencyRaw = typeof req.query.currency === "string" && req.query.currency !== ""
        ? req.query.currency
        : defaultCurrency;
      if (!CURRENCY_RE.test(currencyRaw)) {
        return validationFail(req, res, "invalid currency");
      }
      const currency = currencyRaw.toUpperCase();

      const balance = wallet.getBalance(opId as OperatorId, playerId as PlayerId, currency);
      res.json({
        request_id: req.headers["x-request-id"],
        success: true,
        data: {
          playerId,
          operatorId: opId,
          currency,
          balance,
          limits: {
            minBet: config.minBet,
            maxBet: config.maxBet,
            maxWin: config.maxWin,
            houseEdge: config.houseEdge,
            crashMax: config.crashMax,
            bettingWindowMs: config.bettingWindowMs,
          },
          settings: { sound: true, language: "en", theme: "dark" },
        },
      });
    } catch (err) {
      return failFromError(req, res, err);
    }
  });

  /* ---------- GET /v1/rounds ---------- */
  app.get("/v1/rounds", (req, res) => {
    try {
      const limit = parseLimit(req.query.limit);
      const opId = resolveOperatorId(req);
      let beforeCreatedAt: string | undefined;
      let beforeId: string | undefined;
      if (req.query.cursor !== undefined) {
        const cursor = decodeCursor(req.query.cursor);
        if (!cursor.createdAt || !cursor.id) {
          return validationFail(req, res, "invalid cursor");
        }
        beforeCreatedAt = cursor.createdAt;
        beforeId = cursor.id;
      }
      const rows = db.getRecentRounds({
        limit: limit + 1,
        operatorId: opId,
        beforeCreatedAt,
        beforeId,
      });
      const hasMore = rows.length > limit;
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      res.json({
        request_id: req.headers["x-request-id"],
        success: true,
        data: {
          items: page.map(roundToPublic),
          nextCursor:
            hasMore && last
              ? encodeCursor({ createdAt: last.created_at, id: last.id })
              : null,
        },
      });
    } catch (err: any) {
      return failFromError(req, res, err);
    }
  });

  /* ---------- GET /v1/rounds/:roundId ---------- */
  app.get("/v1/rounds/:roundId", (req, res) => {
    try {
      const opId = resolveOperatorId(req);
      const { roundId } = req.params;
      const r = db.getRound(roundId as RoundId);
      if (!r || (r.operator_id && r.operator_id !== opId)) {
        return fail(res, req, 404, "NOT_FOUND", "Round not found");
      }
      res.json({
        request_id: req.headers["x-request-id"],
        success: true,
        data: roundToPublic(r),
      });
    } catch (err: any) {
      return failFromError(req, res, err);
    }
  });

  /* ---------- GET /v1/bets ---------- */
  app.get("/v1/bets", async (req, res) => {
    try {
      const playerId = validIdParam(req.query.playerId);
      if (!playerId) {
        return fail(res, req, 400, "VALIDATION_FAILED", "playerId required");
      }
      if (!(await requirePlayerAuth(req, res, playerId))) return;
      const opId = resolveOperatorId(req);
      const limit = parseLimit(req.query.limit);
      let beforePlacedAt: string | undefined;
      let beforeId: string | undefined;
      if (req.query.cursor !== undefined) {
        const cursor = decodeCursor(req.query.cursor);
        if (!cursor.placedAt || !cursor.id) {
          return validationFail(req, res, "invalid cursor");
        }
        beforePlacedAt = cursor.placedAt;
        beforeId = cursor.id;
      }

      const rows = db.getBetsForPlayerPage({
        operatorId: opId,
        playerId,
        limit: limit + 1,
        beforePlacedAt,
        beforeId,
      });
      const hasMore = rows.length > limit;
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      res.json({
        request_id: req.headers["x-request-id"],
        success: true,
        data: {
          items: page.map(betToPublic),
          nextCursor:
            hasMore && last
              ? encodeCursor({ placedAt: last.placed_at, id: last.id })
              : null,
        },
      });
    } catch (err: any) {
      return failFromError(req, res, err);
    }
  });

  /* ---------- GET /v1/bets/:id ---------- */
  app.get("/v1/bets/:betId", async (req, res) => {
    try {
      const opId = resolveOperatorId(req);
      const { betId } = req.params;
      const b = db.getBet(betId);
      if (!b || b.operator_id !== opId) {
        return fail(res, req, 404, "NOT_FOUND", "Bet not found");
      }
      // Admin may read any bet; players may only read their own.
      // Use the same lockout-aware admin check to avoid unaudited bypass.
      const given = req.header("x-admin-key") ?? "";
      if (given) {
        if (!requireAdmin(req, res)) return;
      } else {
        if (!(await requirePlayerAuth(req, res, b.player_id))) return;
      }
      res.json({
        request_id: req.headers["x-request-id"],
        success: true,
        data: betToPublic(b),
      });
    } catch (err: any) {
      return failFromError(req, res, err);
    }
  });

  /* ---------- GET /v1/stats/top ---------- */
  app.get("/v1/stats/top", (req, res) => {
    try {
      const opId = resolveOperatorId(req);
      const limit = parseLimit(req.query.limit, 20, 100);
      let since: string | undefined;
      let until: string | undefined;
      const sinceParam = parseDateParam(req.query.since, "since");
      const untilParam = parseDateParam(req.query.until, "until");
      if (sinceParam) {
        since = sinceParam.dateOnly
          ? `${sinceParam.iso}T00:00:00.000Z`
          : sinceParam.iso;
      }
      if (untilParam) {
        until = untilParam.dateOnly
          ? `${untilParam.iso}T23:59:59.999Z`
          : untilParam.iso;
      }
      if (!since && !until) {
        const period = typeof req.query.period === "string" ? req.query.period : "day";
        if (!["day", "month", "year", "all"].includes(period)) {
          return validationFail(req, res, "period must be day, month, year or all");
        }
        const now = new Date();
        if (period === "day") {
          const start = new Date(now);
          start.setUTCHours(0, 0, 0, 0);
          since = start.toISOString();
        } else if (period === "month") {
          const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
          since = start.toISOString();
        } else if (period === "year") {
          const start = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
          since = start.toISOString();
        }
      }
      if (since && until && Date.parse(since) > Date.parse(until)) {
        return validationFail(req, res, "since must not be after until");
      }
      const wins = db.getTopWins({ limit, operatorId: opId, since, until });
      res.json({
        request_id: req.headers["x-request-id"],
        success: true,
        data: {
          items: wins.map((b: any) => ({
            betId: b.id,
            username: maskUsername(b.player_id),
            multiplier: b.cashed_mult ?? "0.00",
            amount: b.stake,
            payout: b.payout,
            createdAt: b.placed_at,
          })),
          nextCursor: null,
        },
      });
    } catch (err: any) {
      return failFromError(req, res, err);
    }
  });

  /* ---------- POST /v1/fairness/verify ---------- */
  app.post("/v1/fairness/verify", limit(fairnessLimiter), (req, res) => {
    const parsed = fairnessVerifySchema.safeParse(req.body);
    if (!parsed.success) {
      return validationFail(req, res, "serverSeed and clientSeed are required");
    }
    const data = parsed.data;
    const nonceNum = data.nonce === undefined || data.nonce === "" ? 0 : Number(data.nonce);
    if (!Number.isInteger(nonceNum) || nonceNum < 0) {
      return validationFail(req, res, "nonce must be a non-negative integer");
    }
    let cap = config.crashMax;
    if (data.crashMax !== undefined && data.crashMax !== "") {
      const capNum = Number(data.crashMax);
      if (!Number.isFinite(capNum) || capNum <= 0) {
        return validationFail(req, res, "crashMax must be a positive number");
      }
      cap = capNum;
    }

    const result = verifyCrashPoint(
      { serverSeed: data.serverSeed, clientSeed: data.clientSeed, nonce: nonceNum },
      config.houseEdge,
      cap,
    );
    res.json({
      request_id: req.headers["x-request-id"],
      success: true,
      data: {
        seedHash: result.seedHash,
        crashPoint: result.crashPoint,
        algorithm: result.algorithm,
      },
    });
  });

  /* ---------- Notifications, push registration and operator alerts ---------- */

  if (notifier) {
    app.get("/v1/notifications", async (req, res) => {
      try {
        const playerId = validIdParam(req.query.playerId);
        if (!playerId) return fail(res, req, 400, "VALIDATION_FAILED", "playerId required");
        if (!(await requirePlayerAuth(req, res, playerId))) return;
        const opId = resolveOperatorId(req);
        const limit = parseLimit(req.query.limit, 20, 100);
        return res.json({
          request_id: req.headers["x-request-id"],
          success: true,
          data: {
            items: notifier.listForPlayer(opId, playerId, limit),
            unread: notifier.unreadForPlayer(opId, playerId),
          },
        });
      } catch (err: any) {
        return failFromError(req, res, err);
      }
    });

    app.post("/v1/notifications/read", limit(notifyLimiter), async (req, res) => {
      try {
        const parsed = notificationReadSchema.safeParse(req.body);
        if (!parsed.success) return validationFail(req, res, "playerId required");
        const { playerId, ids } = parsed.data;
        if (!(await requirePlayerAuth(req, res, playerId))) return;
        const opId = resolveOperatorId(req);
        const updated = notifier.markRead(opId, playerId, ids);
        return res.json({
          request_id: req.headers["x-request-id"],
          success: true,
          data: { updated, unread: notifier.unreadForPlayer(opId, playerId) },
        });
      } catch (err: any) {
        return failFromError(req, res, err);
      }
    });

    // Public push configuration: VAPID key for web push, and whether the
    // server-side FCM sender is configured for the Android app.
    app.get("/v1/push/config", (req, res) => {
      res.json({
        request_id: req.headers["x-request-id"],
        success: true,
        data: {
          vapidPublicKey: notifier.vapidKey,
          webPushEnabled: Boolean(notifier.vapidKey),
          nativePushEnabled: Boolean(push?.configured),
          categories: [...PUSH_CATEGORIES],
          channels: ANDROID_CHANNEL_IDS,
        },
      });
    });

    app.post("/v1/push/subscribe", limit(notifyLimiter), async (req, res) => {
      try {
        const parsed = pushSubscribeSchema.safeParse(req.body);
        if (!parsed.success) return validationFail(req, res, "invalid push subscription");
        const { playerId, endpoint, keys } = parsed.data;
        if (!(await requirePlayerAuth(req, res, playerId))) return;
        const opId = resolveOperatorId(req);
        db.upsertPushSubscription({
          id: randomUUID(),
          operatorId: opId as OperatorId,
          playerId: playerId as PlayerId,
          endpoint,
          p256dh: keys.p256dh,
          auth: keys.auth,
        });
        return res.json({
          request_id: req.headers["x-request-id"],
          success: true,
          data: { subscribed: true },
        });
      } catch (err: any) {
        return failFromError(req, res, err);
      }
    });

    app.post("/v1/push/unsubscribe", limit(notifyLimiter), async (req, res) => {
      try {
        const parsed = pushUnsubscribeSchema.safeParse(req.body);
        if (!parsed.success) return validationFail(req, res, "invalid unsubscribe request");
        const { playerId, endpoint } = parsed.data;
        if (!(await requirePlayerAuth(req, res, playerId))) return;
        const removed = db.deletePushSubscription(endpoint);
        return res.json({
          request_id: req.headers["x-request-id"],
          success: true,
          data: { removed },
        });
      } catch (err: any) {
        return failFromError(req, res, err);
      }
    });

    // Native app registration (FCM token from the Capacitor push plugin).
    // Tokens are bound to the authenticated player (the client retries with a
    // fresh Firebase ID token) and keep two explicit per-category switches.
    app.post("/v1/push/device", limit(notifyLimiter), async (req, res) => {
      try {
        const parsed = deviceTokenSchema.safeParse(req.body);
        if (!parsed.success) return validationFail(req, res, "invalid device token");
        const { playerId, token, platform, appUpdates, accountSecurity, appVersion } = parsed.data;
        if (!(await requirePlayerAuth(req, res, playerId))) return;
        const opId = resolveOperatorId(req);
        await db.upsertDeviceToken({
          id: randomUUID(),
          operatorId: opId as OperatorId,
          playerId: playerId as PlayerId,
          token,
          platform,
          appUpdates,
          accountSecurity,
          appVersion,
        });
        return res.json({
          request_id: req.headers["x-request-id"],
          success: true,
          data: {
            registered: true,
            appUpdates: appUpdates ?? true,
            accountSecurity: accountSecurity ?? true,
          },
        });
      } catch (err: any) {
        return failFromError(req, res, err);
      }
    });

    // Read back whether this device token is registered for the player and
    // its category switches. Never echoes the token itself.
    app.get("/v1/push/device", async (req, res) => {
      try {
        const playerId = validIdParam(req.query.playerId);
        const token = typeof req.query.token === "string" ? req.query.token : "";
        if (!playerId || !token || token.length > 4096) {
          return validationFail(req, res, "playerId and token required");
        }
        if (!(await requirePlayerAuth(req, res, playerId))) return;
        const opId = resolveOperatorId(req);
        const stored = db.getDeviceToken(token);
        const owns = Boolean(
          stored && stored.operator_id === opId && stored.player_id === playerId,
        );
        return res.json({
          request_id: req.headers["x-request-id"],
          success: true,
          data: owns
            ? {
                registered: true,
                platform: stored.platform,
                appUpdates: Boolean(stored.app_updates),
                accountSecurity: Boolean(stored.account_security),
                appVersion: stored.app_version ?? null,
              }
            : { registered: false },
        });
      } catch (err: any) {
        return failFromError(req, res, err);
      }
    });

    // Update the two category switches for an already-registered device.
    app.post("/v1/push/device/preferences", limit(notifyLimiter), async (req, res) => {
      try {
        const parsed = devicePreferencesSchema.safeParse(req.body);
        if (!parsed.success) return validationFail(req, res, "invalid push preferences");
        const { playerId, token, appUpdates, accountSecurity, appVersion } = parsed.data;
        if (!(await requirePlayerAuth(req, res, playerId))) return;
        const opId = resolveOperatorId(req);
        const row = db.updateDeviceTokenPrefs({
          token,
          operatorId: opId as OperatorId,
          playerId: playerId as PlayerId,
          appUpdates,
          accountSecurity,
          appVersion,
        });
        if (!row) {
          return fail(res, req, 404, "NOT_FOUND", "device token is not registered for this player");
        }
        return res.json({
          request_id: req.headers["x-request-id"],
          success: true,
          data: {
            updated: true,
            appUpdates: Boolean(row.app_updates),
            accountSecurity: Boolean(row.account_security),
          },
        });
      } catch (err: any) {
        return failFromError(req, res, err);
      }
    });

    // Remove this device token on logout / account deletion. A player can only
    // remove a token that is bound to their own account.
    app.post("/v1/push/device/unregister", limit(notifyLimiter), async (req, res) => {
      try {
        const parsed = deviceUnregisterSchema.safeParse(req.body);
        if (!parsed.success) return validationFail(req, res, "invalid device token");
        const { playerId, token } = parsed.data;
        if (!(await requirePlayerAuth(req, res, playerId))) return;
        const opId = resolveOperatorId(req);
        const stored = db.getDeviceToken(token);
        const owns = Boolean(
          stored && stored.operator_id === opId && stored.player_id === playerId,
        );
        const removed = owns ? db.deleteDeviceToken(token) : false;
        return res.json({
          request_id: req.headers["x-request-id"],
          success: true,
          data: { removed },
        });
      } catch (err: any) {
        return failFromError(req, res, err);
      }
    });

    app.get("/v1/admin/alerts", (req, res) => {
      if (!requireAdmin(req, res)) return;
      try {
        const limit = parseLimit(req.query.limit, 50, 200);
        return res.json({
          request_id: req.headers["x-request-id"],
          success: true,
          data: { items: db.listAdminAlerts(limit) },
        });
      } catch (err: any) {
        return failFromError(req, res, err);
      }
    });
  }

  /* ---------- Push administration and account deletion ---------- */

  const requirePushConfigured = (req: Request, res: Response): boolean => {
    if (!push || !push.configured) {
      fail(res, req, 503, "PUSH_UNAVAILABLE", "Push delivery is not configured");
      return false;
    }
    return true;
  };

  const publicOutboxRow = (row: any) => ({
    id: row.id,
    operatorId: row.operator_id,
    playerId: row.player_id,
    category: row.category,
    template: row.template,
    route: row.route,
    eventKey: row.event_key,
    status: row.status,
    attempts: row.attempts,
    nextAttemptAt: row.next_attempt_at,
    lastErrorCode: row.last_error_code,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    sentAt: row.sent_at,
  });

  // Admin-triggered fixed-template broadcast for a new app version. Repeat
  // calls with the same version/eventKey are deduplicated per device.
  app.post("/v1/admin/push/app-update", limit(notifyLimiter), (req, res) => {
    if (!requireAdmin(req, res)) return;
    const parsed = adminPushAppUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return validationFail(req, res, "version is required");
    if (!requirePushConfigured(req, res)) return;
    try {
      const { version, eventKey } = parsed.data;
      const resolvedEventKey = eventKey ?? `app-update:${version}`;
      const result = push!.enqueueTemplate({
        template: "app_update_available",
        eventKey: resolvedEventKey,
      });
      audit("push_app_update", "push", version, {
        version,
        eventKey: resolvedEventKey,
        enqueued: result.enqueued,
        skipped: result.skipped,
      });
      return res.json({
        request_id: req.headers["x-request-id"],
        success: true,
        data: { ...result, version, eventKey: resolvedEventKey },
      });
    } catch (err: any) {
      return failFromError(req, res, err);
    }
  });

  // Admin/internal fixed-template security alert for one player. Only
  // account_security templates are accepted.
  app.post("/v1/admin/push/security-alert", limit(notifyLimiter), (req, res) => {
    if (!requireAdmin(req, res)) return;
    const parsed = adminPushSecurityAlertSchema.safeParse(req.body ?? {});
    if (!parsed.success) return validationFail(req, res, "invalid security alert");
    const template = PUSH_TEMPLATES[parsed.data.template];
    if (!template || template.category !== "account_security") {
      return validationFail(req, res, "template must be an account_security template");
    }
    if (!requirePushConfigured(req, res)) return;
    try {
      const { playerId } = parsed.data;
      const eventKey = parsed.data.eventKey ?? `security:${template.key}:${randomUUID()}`;
      const result = push!.enqueueTemplate({
        template: template.key,
        operatorId: defaultOperatorId,
        playerId,
        eventKey,
      });
      audit("push_security_alert", "player", playerId, {
        template: template.key,
        eventKey,
        enqueued: result.enqueued,
        skipped: result.skipped,
      });
      return res.json({
        request_id: req.headers["x-request-id"],
        success: true,
        data: { ...result, playerId, eventKey },
      });
    } catch (err: any) {
      return failFromError(req, res, err);
    }
  });

  app.get("/v1/admin/push/status", (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      return res.json({
        request_id: req.headers["x-request-id"],
        success: true,
        data: {
          configured: Boolean(push?.configured),
          categories: [...PUSH_CATEGORIES],
          channels: ANDROID_CHANNEL_IDS,
          templates: Object.values(PUSH_TEMPLATES).map((t) => ({
            key: t.key,
            category: t.category,
            route: t.route,
          })),
          outbox: push?.outboxCounts() ?? {},
          devices: db.countDeviceTokens(),
          retry: push
            ? {
                maxAttempts: push.maxAttempts,
                baseDelayMs: push.retryBaseMs,
                maxDelayMs: push.retryMaxMs,
              }
            : null,
        },
      });
    } catch (err: any) {
      return failFromError(req, res, err);
    }
  });

  app.get("/v1/admin/push/outbox", (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const limit = parseLimit(req.query.limit, 50, 200);
      let rows: any[];
      if (req.query.playerId !== undefined) {
        const playerId = validIdParam(req.query.playerId);
        if (!playerId) return validationFail(req, res, "invalid playerId");
        rows = db.listPushOutboxForPlayer(defaultOperatorId as OperatorId, playerId as PlayerId, limit);
      } else {
        rows = db.listPushOutbox(limit);
      }
      return res.json({
        request_id: req.headers["x-request-id"],
        success: true,
        data: { items: rows.map(publicOutboxRow), counts: push?.outboxCounts() ?? db.countPushOutboxByStatus() },
      });
    } catch (err: any) {
      return failFromError(req, res, err);
    }
  });

  // Process due outbox rows immediately (useful for operations/tests); the
  // background worker normally does this automatically.
  app.post("/v1/admin/push/flush", limit(notifyLimiter), async (req, res) => {
    if (!requireAdmin(req, res)) return;
    if (!requirePushConfigured(req, res)) return;
    try {
      await push!.flush();
      return res.json({
        request_id: req.headers["x-request-id"],
        success: true,
        data: { counts: push!.outboxCounts() },
      });
    } catch (err: any) {
      return failFromError(req, res, err);
    }
  });

  // Account deletion: removes push registrations (tokens, subscriptions,
  // pending deliveries), notifications and limits, and deletes the Firebase
  // Auth user when configured. Financial records are retained.
  app.post("/v1/account/delete", limit(notifyLimiter), async (req, res) => {
    try {
      const parsed = accountDeleteSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return validationFail(req, res, "playerId and confirm=DELETE required");
      }
      const { playerId } = parsed.data;
      if (!(await requirePlayerAuth(req, res, playerId))) return;
      const opId = resolveOperatorId(req);
      try {
        if (typeof engine.stopAutoSessionsForPlayer === "function") {
          engine.stopAutoSessionsForPlayer(opId, playerId, "account_deleted");
        }
      } catch {
        /* engine is optional in some deployments */
      }
      const removed = db.deletePlayerAccountData(opId as OperatorId, playerId as PlayerId);
      let firebaseDeleted = false;
      if (firebaseConfigured() && !firebaseUsingEmulator()) {
        try {
          await deleteFirebaseUser(playerId);
          firebaseDeleted = true;
        } catch (err: any) {
          const code = typeof err?.code === "string" ? err.code : "unknown";
          if (code === "auth/user-not-found") {
            firebaseDeleted = true;
          } else {
            console.warn(`[account] Firebase deletion failed (${code})`);
          }
        }
      }
      audit("player_account_deleted", "player", playerId, {
        pushTokensRemoved: removed.tokens,
        pushSubscriptionsRemoved: removed.subscriptions,
        notificationsRemoved: removed.notifications,
        firebaseDeleted,
      });
      return res.json({
        request_id: req.headers["x-request-id"],
        success: true,
        data: {
          deleted: true,
          pushTokensRemoved: removed.tokens,
          pushSubscriptionsRemoved: removed.subscriptions,
          notificationsRemoved: removed.notifications,
          firebaseDeleted,
        },
      });
    } catch (err: any) {
      return failFromError(req, res, err);
    }
  });

  /* ---------- Signed operator wallet surface (§6-7) ---------- */

  const requireSignature = (req: Request, res: Response): boolean => {
    const check = verifyOperatorSignature(req, operatorSecret);
    if (!check.ok) {
      fail(res, req, 401, "UNAUTHORIZED", `Invalid operator signature: ${check.reason}`);
      return false;
    }
    return true;
  };

  app.post("/v1/operator/wallet/balance", (req, res) => {
    if (!requireSignature(req, res)) return;
    const parsed = operatorBalanceBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return validationFail(req, res, "invalid balance request");
    }
    const { playerId, currency, txId } = parsed.data;
    return res.json({
      status: "OK",
      txId: txId ?? "balance",
      balance: wallet.getBalance(
        defaultOperatorId as OperatorId,
        playerId as PlayerId,
        currency.toUpperCase(),
      ),
    });
  });

  app.post("/v1/operator/wallet/debit", (req, res, next) => {
    if (!requireSignature(req, res)) return;
    const parsed = operatorWalletBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return validationFail(req, res, "invalid debit request");
    }
    try {
      const r = wallet.debit({
        txId: parsed.data.txId,
        betId: parsed.data.betId,
        operatorId: defaultOperatorId as OperatorId,
        playerId: parsed.data.playerId as PlayerId,
        amount: parsed.data.amount,
        currency: parsed.data.currency.toUpperCase(),
        roundId: parsed.data.roundId,
      });
      return res.json({ status: "OK", txId: r.txId, balance: r.balance });
    } catch (err) {
      return next(err);
    }
  });

  app.post("/v1/operator/wallet/credit", (req, res, next) => {
    if (!requireSignature(req, res)) return;
    const parsed = operatorWalletBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return validationFail(req, res, "invalid credit request");
    }
    try {
      const r = wallet.credit({
        txId: parsed.data.txId,
        betId: parsed.data.betId,
        operatorId: defaultOperatorId as OperatorId,
        playerId: parsed.data.playerId as PlayerId,
        amount: parsed.data.amount,
        currency: parsed.data.currency.toUpperCase(),
      });
      return res.json({ status: "OK", txId: r.txId, balance: r.balance });
    } catch (err) {
      return next(err);
    }
  });

  app.post("/v1/operator/wallet/rollback", (req, res, next) => {
    if (!requireSignature(req, res)) return;
    const parsed = operatorRollbackBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return validationFail(req, res, "invalid rollback request");
    }
    try {
      const original = db.getLedgerByTx(parsed.data.originalTxId);
      if (!original) {
        // Rollback of an unknown debit is recorded as success (tombstone) so
        // a late debit with that txId can never be applied afterwards.
        const r = wallet.rollbackUnknown({
          txId: parsed.data.txId,
          originalTxId: parsed.data.originalTxId,
          reason: parsed.data.reason,
        });
        return res.json({
          status: "OK",
          txId: r.txId,
          balance: r.balance,
          note: "unknown original recorded",
        });
      }
      const r = wallet.rollback({
        txId: parsed.data.txId,
        originalTxId: parsed.data.originalTxId,
        operatorId: original.operator_id,
        playerId: original.player_id,
        amount: original.amount,
        currency: original.currency,
        reason: parsed.data.reason,
      });
      return res.json({ status: "OK", txId: r.txId, balance: r.balance });
    } catch (err) {
      return next(err);
    }
  });

  // Turnover, payout, GGR and observed vs declared RTP (demo excluded).
  app.get("/v1/admin/reports", (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const toParam = parseDateParam(req.query.to, "to");
      const fromParam = parseDateParam(req.query.from, "from");
      const today = new Date().toISOString().slice(0, 10);
      const fromInput = fromParam?.iso ?? "1970-01-01";
      const toInput = toParam?.iso ?? today;
      const fromIso = fromParam
        ? fromParam.dateOnly
          ? `${fromParam.iso}T00:00:00.000Z`
          : fromParam.iso
        : "1970-01-01T00:00:00.000Z";
      const toIso = toParam
        ? toParam.dateOnly
          ? `${toParam.iso}T23:59:59.999Z`
          : toParam.iso
        : `${today}T23:59:59.999Z`;
      if (Date.parse(fromIso) > Date.parse(toIso)) {
        return validationFail(req, res, "from must not be after to");
      }
      const totals = db.getReportTotals(fromIso, toIso);
      const stake = new Decimal(totals.stake || "0");
      const payout = new Decimal(totals.payout || "0");
      const ggr = stake.minus(payout);
      const observedRtp = stake.gt(0) ? payout.div(stake) : new Decimal(0);
      const declaredRtp = new Decimal(1).minus(config.houseEdge);
      return res.json({
        request_id: req.headers["x-request-id"],
        success: true,
        data: {
          from: fromInput,
          to: toInput,
          bets: totals.bets,
          turnover: stake.toFixed(2),
          payout: payout.toFixed(2),
          ggr: ggr.toFixed(2),
          observedRtp: observedRtp.toFixed(4),
          declaredRtp: declaredRtp.toFixed(4),
        },
      });
    } catch (err: any) {
      return failFromError(req, res, err);
    }
  });

  // Player lookup (status, limits, recent bets).
  app.get("/v1/admin/players/:playerId", (req, res) => {
    if (!requireAdmin(req, res)) return;
    const player = db.getPlayer(defaultOperatorId, req.params.playerId);
    if (!player) {
      return fail(res, req, 404, "NOT_FOUND", "player not found");
    }
    const limits = db.getPlayerLimits(defaultOperatorId, req.params.playerId);
    const bets = db.getBetsForPlayer(defaultOperatorId, req.params.playerId, 20);
    return res.json({
      request_id: req.headers["x-request-id"],
      success: true,
      data: { player, limits: limits ?? null, bets },
    });
  });

  // Block / self-exclude a player: enforced in the bet path immediately.
  app.post("/v1/admin/players/:playerId/block", (req, res) => {
    if (!requireAdmin(req, res)) return;
    const playerId = req.params.playerId;
    const player = db.getPlayer(defaultOperatorId, playerId);
    if (!player) {
      return fail(res, req, 404, "NOT_FOUND", "player not found");
    }
    const { reason, selfExclusion } = req.body ?? {};
    if (reason !== undefined && (typeof reason !== "string" || reason.length > 256)) {
      return validationFail(req, res, "invalid reason");
    }
    if (selfExclusion !== undefined && typeof selfExclusion !== "boolean") {
      return validationFail(req, res, "selfExclusion must be a boolean");
    }
    const status = selfExclusion ? "self_excluded" : "blocked";
    db.setPlayerStatus(defaultOperatorId, playerId, status);
    engine.stopAutoSessionsForPlayer(
      defaultOperatorId,
      playerId,
      selfExclusion ? "self_excluded" : "player_blocked",
    );
    audit("player_blocked", "player", playerId, {
      reason,
      selfExclusion: Boolean(selfExclusion),
    });
    notifier?.notifyPlayer({
      operatorId: defaultOperatorId,
      playerId,
      type: "account_status",
      title: selfExclusion ? "Self-exclusion active" : "Account blocked",
      body: selfExclusion
        ? "You are self-excluded. Betting is disabled."
        : "Your account was blocked by the operator.",
      data: { status },
    });
    notifier?.alertOperator(
      "player_blocked",
      `Player ${playerId} set to ${status}`,
      { playerId, status, reason: reason ?? null },
      selfExclusion ? "info" : "warn",
    );
    return res.json({
      request_id: req.headers["x-request-id"],
      success: true,
      data: { playerId, status },
    });
  });

  app.post("/v1/admin/players/:playerId/unblock", (req, res) => {
    if (!requireAdmin(req, res)) return;
    const playerId = req.params.playerId;
    const player = db.getPlayer(defaultOperatorId, playerId);
    if (!player) {
      return fail(res, req, 404, "NOT_FOUND", "player not found");
    }
    db.setPlayerStatus(defaultOperatorId, playerId, "active");
    audit("player_unblocked", "player", playerId, {});
    notifier?.notifyPlayer({
      operatorId: defaultOperatorId,
      playerId,
      type: "account_status",
      title: "Account unblocked",
      body: "Your account is active again.",
      data: { status: "active" },
    });
    return res.json({
      request_id: req.headers["x-request-id"],
      success: true,
      data: { playerId, status: "active" },
    });
  });

  // Set responsible-gaming limits for a player.
  app.post("/v1/admin/players/:playerId/limits", (req, res) => {
    if (!requireAdmin(req, res)) return;
    const playerId = req.params.playerId;
    const player = db.getPlayer(defaultOperatorId, playerId);
    if (!player) {
      return fail(res, req, 404, "NOT_FOUND", "player not found");
    }
    try {
      const body = req.body ?? {};
      const maxStakeDec = parseMoneyValue(body.maxStake, "maxStake");
      const dailyLossDec = parseMoneyValue(body.dailyLoss, "dailyLoss");
      let sessionMinutes: number | null = null;
      if (body.sessionMinutes !== undefined && body.sessionMinutes !== null && body.sessionMinutes !== "") {
        const n = Number(body.sessionMinutes);
        if (!Number.isInteger(n) || n < 1 || n > 100_000) {
          throw { __limit: true, message: "sessionMinutes must be a positive integer" };
        }
        sessionMinutes = n;
      }
      if (maxStakeDec && maxStakeDec.lte(0)) {
        return validationFail(req, res, "maxStake must be greater than zero");
      }
      if (dailyLossDec && dailyLossDec.lte(0)) {
        return validationFail(req, res, "dailyLoss must be greater than zero");
      }
      db.setPlayerLimits({
        operator_id: defaultOperatorId,
        player_id: playerId,
        max_stake: maxStakeDec ? maxStakeDec.toFixed(2) : null,
        daily_loss: dailyLossDec ? dailyLossDec.toFixed(2) : null,
        session_minutes: sessionMinutes,
      });
      audit("player_limits_changed", "player", playerId, {
        maxStake: maxStakeDec ? maxStakeDec.toFixed(2) : null,
        dailyLoss: dailyLossDec ? dailyLossDec.toFixed(2) : null,
        sessionMinutes,
      });
      notifier?.notifyPlayer({
        operatorId: defaultOperatorId,
        playerId,
        type: "limits",
        title: "Responsible-gaming limits updated",
        body: "Your limits were updated by the operator.",
        data: {
          maxStake: maxStakeDec ? maxStakeDec.toFixed(2) : null,
          dailyLoss: dailyLossDec ? dailyLossDec.toFixed(2) : null,
          sessionMinutes,
        },
      });
      return res.json({
        request_id: req.headers["x-request-id"],
        success: true,
        data: db.getPlayerLimits(defaultOperatorId, playerId),
      });
    } catch (err: any) {
      return failFromError(req, res, err);
    }
  });

  /* ---------- GET /v1/rules ---------- */
  app.get("/v1/rules", (req, res) => {
    const rtp = new Decimal(1).minus(config.houseEdge).toString();
    res.json({
      request_id: req.headers["x-request-id"],
      success: true,
      data: {
        version: "1.0.0",
        rtp,
        houseEdge: config.houseEdge,
        minBet: config.minBet,
        maxBet: config.maxBet,
        maxWin: config.maxWin,
        crashMax: config.crashMax,
        bettingWindowMs: config.bettingWindowMs,
        rules: [
          "Place your bet before the round starts.",
          "Cash out before the plane flies away to win stake × multiplier.",
          "If you don't cash out in time, you lose your stake.",
          "Auto cash-out is evaluated server-side.",
          "Crash point is provably fair — verify any round.",
        ],
      },
    });
  });

  /* ---------- GET /download ---------- */
  // Download the built frontend dist as a tar.gz archive.
  app.get("/download", (req, res) => {
    if (!requireAdmin(req, res)) return;
    const moduleDir = dirname(process.argv[1] || process.cwd());
    const configuredDist = process.env.FRONTEND_DIST;
    const candidates = (
      configuredDist !== undefined && configuredDist !== ""
        ? [configuredDist]
        : [
            resolve(moduleDir, "../../frontend/dist"),
            resolve(process.cwd(), "../frontend/dist"),
            resolve(process.cwd(), "frontend/dist"),
            resolve(process.cwd(), "dist"),
          ]
    ).filter((p): p is string => typeof p === "string" && p.length > 0);
    const distDir = candidates.find((p) => {
      try {
        return existsSync(p) && statSync(p).isDirectory();
      } catch {
        return false;
      }
    });
    if (!distDir) {
      return fail(res, req, 404, "NOT_FOUND", "Frontend build output is not available");
    }

    let tempDir: string | null = null;
    const cleanup = () => {
      if (tempDir) {
        try {
          rmSync(tempDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
        tempDir = null;
      }
    };
    try {
      tempDir = mkdtempSync(join(tmpdir(), "aviator-dist-"));
      const archive = join(tempDir, "dist.tar.gz");
      execFileSync("tar", ["-czf", archive, "-C", distDir, "."], { stdio: "pipe" });
      res.download(archive, "aviator-crash-platform-dist.tar.gz", (err) => {
        cleanup();
        if (err && !res.headersSent) {
          fail(res, req, 500, "INTERNAL", "Failed to serve archive");
        }
      });
      res.on("close", cleanup);
    } catch (err) {
      cleanup();
      console.error("Archive creation error:", err);
      return fail(res, req, 500, "INTERNAL", "Failed to create archive");
    }
  });

  /* ---------- GET /download/apk ---------- */
  app.get("/download/apk", (req, res) => {
    if (!requireAdmin(req, res)) return;
    const moduleDir = dirname(process.argv[1] || process.cwd());
    const configuredApk = [process.env.APK_PATH, process.env.ANDROID_APK_PATH].filter(
      (p): p is string => typeof p === "string" && p.length > 0,
    );
    const candidates = (
      configuredApk.length > 0
        ? configuredApk
        : [
            resolve(moduleDir, "../../aviator-game.apk"),
            resolve(moduleDir, "../../../aviator-game.apk"),
            resolve(process.cwd(), "../aviator-game.apk"),
            resolve(process.cwd(), "aviator-game.apk"),
            resolve(process.cwd(), "../android/app/build/outputs/apk/debug/app-debug.apk"),
            resolve(process.cwd(), "../android/app/build/outputs/apk/release/app-release.apk"),
            resolve(process.cwd(), "android/app/build/outputs/apk/debug/app-debug.apk"),
            resolve(process.cwd(), "android/app/build/outputs/apk/release/app-release.apk"),
            join(homedir(), "aviator-game.apk"),
          ]
    ).filter((p): p is string => typeof p === "string" && p.length > 0);
    const apkPath = candidates.find((p) => {
      try {
        return existsSync(p) && statSync(p).isFile();
      } catch {
        return false;
      }
    });
    if (!apkPath) {
      return fail(res, req, 404, "NOT_FOUND", "APK is not available");
    }
    res.download(apkPath, "aviator-game.apk", (err) => {
      if (err && !res.headersSent) {
        fail(res, req, 500, "INTERNAL", "Failed to serve APK");
      }
    });
  });

  // Unknown API route → structured 404.
  app.use((req, res) => {
    return fail(res, req, 404, "NOT_FOUND", "Endpoint not found");
  });

  // Error handler must come AFTER every route to catch their errors.
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err?.type === "entity.parse.failed" || (err instanceof SyntaxError && (err as any)?.status === 400)) {
      return fail(res, _req, 422, AVIATOR_ERROR_CODES.VALIDATION_FAILED, "invalid JSON body");
    }
    if (err?.type === "entity.too.large") {
      return fail(res, _req, 413, AVIATOR_ERROR_CODES.VALIDATION_FAILED, "request body too large");
    }
    if (err?.status && err?.error) {
      return res.status(err.status).json({
        request_id: _req.headers["x-request-id"],
        success: false,
        error: err.error,
      });
    }
    console.error("Unhandled API error:", err);
    return res.status(500).json({
      request_id: _req.headers["x-request-id"],
      success: false,
      error: {
        code: AVIATOR_ERROR_CODES.INTERNAL,
        message: "Internal server error",
      },
    });
  });

  return app;
}

function roundToPublic(r: any): any {
  const revealed = r.state === "CRASHED" || r.state === "SETTLING" || r.state === "WAITING";
  return {
    roundId: r.id,
    roomId: r.room_id,
    state: r.state,
    seedHash: r.seed_hash,
    nextSeedHash: r.next_seed_hash ?? undefined,
    clientSeed: r.client_seed ?? undefined,
    nonce: r.nonce,
    crashPoint: revealed ? r.crash_mult ?? undefined : undefined,
    serverSeed: revealed ? r.server_seed ?? undefined : undefined,
    createdAt: r.created_at,
  };
}

function betToPublic(b: any): any {
  return {
    betId: b.id,
    roundId: b.round_id,
    operatorId: b.operator_id,
    playerId: b.player_id,
    panel: b.panel,
    stake: b.stake,
    autoCashout: b.auto_cashout ?? null,
    cashedAt: b.cashed_mult ?? null,
    payout: b.payout,
    status: b.status,
    currency: b.currency,
    createdAt: b.placed_at,
    settledAt: b.settled_at ?? null,
  };
}

import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import type { Redis } from "ioredis";
import { type LedgerEntry, type WalletState, ERROR_CODES, walletCreditSchema, walletDebitSchema } from "@gp/shared-types";
import type { InternalEventType } from "@gp/shared-types";
import { toMoney, toDecimal } from "@gp/shared-types";
import { EventBus } from "@gp/event-bus";
import type { WalletEnv } from "./env.js";
import type { WalletRepository, WalletTxRow, WalletRow } from "./repo.js";

export type PublishEvent = (type: InternalEventType, payload: Record<string, unknown>) => Promise<unknown>;

export interface WalletBuildOptions {
  env: WalletEnv;
  repo: WalletRepository;
  redis: Redis;
  publish?: PublishEvent;
}

function toLedgerEntry(row: WalletTxRow): LedgerEntry {
  return {
    id: row.id,
    type: row.type,
    amount: row.amount,
    balanceAfter: row.balanceAfter,
    referenceType: row.referenceType,
    referenceId: row.referenceId,
    createdAt: row.createdAt,
  };
}

function toWalletState(row: WalletRow): WalletState {
  return { balance: row.balance, currency: row.currency };
}

export interface WalletService extends FastifyInstance {
  handleUserRegistered(payload: { userId: string }): Promise<void>;
}

async function buildWalletService(opts: WalletBuildOptions): Promise<WalletService> {
  const { env, repo, redis } = opts;
  const publish: PublishEvent = opts.publish ?? (async (type, payload) => new EventBus(env.REDIS_URL).publish(type, payload));
  void redis;

  const app = Fastify({ logger: { level: env.LOG_LEVEL } });

  const authedUserId = (req: { headers: Record<string, unknown> }): string | null => {
    const userId = req.headers["x-user-id"];
    if (typeof userId === "string" && userId.length > 0) return userId;
    return null;
  };

  const serviceAuthed = (req: { headers: Record<string, unknown> }): boolean => {
    const token = req.headers["x-service-token"];
    return typeof token === "string" && token.length > 0 && token === env.SERVICE_TOKEN;
  };

  const publicSend = (req: { headers: Record<string, unknown> }, data: Record<string, unknown>): Record<string, unknown> => ({
    request_id: String(req.headers["x-request-id"] ?? ""),
    success: true,
    data,
  });

  const deny = (reply: FastifyReply, status: number, code: string, message: string): FastifyReply =>
    reply.code(status).send({ request_id: "", error: { code, message } });

  app.get("/health", async (_req, reply) => {
    return reply.code(200).send({ status: "ok", service: "wallet" });
  });

  // ---------- Public (authenticated via gateway-injected X-User-Id) ----------
  app.get("/v1/wallet/balance", async (req, reply) => {
    const userId = authedUserId(req);
    if (!userId) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const wallet = await repo.findWalletByUser(userId);
    if (!wallet) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "wallet not found");
    return reply.code(200).send(publicSend(req, { ...toWalletState(wallet) }));
  });

  app.get("/v1/wallet/transactions", async (req, reply) => {
    const userId = authedUserId(req);
    if (!userId) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const q = req.query as { cursor?: string; limit?: string; type?: string };
    const limit = Math.min(Math.max(Number(q.limit ?? 20) || 20, 1), 100);
    const { items, nextCursor } = await repo.listTransactions(userId, {
      cursor: q.cursor,
      limit,
      type: q.type,
    });
    return reply.code(200).send(publicSend(req, { items: items.map(toLedgerEntry), nextCursor }));
  });

  // ---------- Internal (service token) ----------
  app.post("/internal/wallet/debit", async (req, reply) => {
    if (!serviceAuthed(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const parsed = walletDebitSchema.safeParse(req.body);
    if (!parsed.success) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid debit payload");
    const body = parsed.data;
    const result = await repo.applyMovement(
      {
        userId: body.userId,
        amount: body.amount,
        type: body.type,
        referenceType: body.referenceType,
        referenceId: body.referenceId ?? null,
        idempotencyKey: body.idempotencyKey,
      },
      toMoney(toDecimal(body.amount).times(-1)),
    );
    if (!result.ok) {
      const status =
        result.code === "INSUFFICIENT_FUNDS" ? 422 : result.code === "IDEMPOTENCY_CONFLICT" ? 409 : 404;
      return deny(reply, status, result.code, result.message);
    }
    await publishWalletUpdate(result.wallet);
    return reply.code(200).send(publicSend(req, { ok: true, balance: result.wallet.balance, entry: toLedgerEntry(result.entry) }));
  });

  app.post("/internal/wallet/credit", async (req, reply) => {
    if (!serviceAuthed(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const parsed = walletCreditSchema.safeParse(req.body);
    if (!parsed.success) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid credit payload");
    const body = parsed.data;
    const result = await repo.applyMovement(
      {
        userId: body.userId,
        amount: body.amount,
        type: body.type,
        referenceType: body.referenceType,
        referenceId: body.referenceId ?? null,
        idempotencyKey: body.idempotencyKey,
      },
      toMoney(body.amount),
    );
    if (!result.ok) {
      const status =
        result.code === "INSUFFICIENT_FUNDS" ? 422 : result.code === "IDEMPOTENCY_CONFLICT" ? 409 : 404;
      return deny(reply, status, result.code, result.message);
    }
    await publishWalletUpdate(result.wallet);
    return reply.code(200).send(publicSend(req, { ok: true, balance: result.wallet.balance, entry: toLedgerEntry(result.entry) }));
  });

  app.get("/internal/wallet/:userId", async (req, reply) => {
    if (!serviceAuthed(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const wallet = await repo.findWalletByUser((req.params as { userId: string }).userId);
    if (!wallet) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "wallet not found");
    return reply.code(200).send(publicSend(req, { wallet }));
  });

  app.get("/internal/wallet/:userId/transactions", async (req, reply) => {
    if (!serviceAuthed(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const { userId } = req.params as { userId: string };
    const limit = Math.min(Math.max(Number((req.query as { limit?: string }).limit ?? 50) || 50, 1), 200);
    const { items } = await repo.listTransactions(userId, { limit });
    return reply.code(200).send(publicSend(req, { items: items.map(toLedgerEntry) }));
  });

  async function publishWalletUpdate(wallet: WalletRow): Promise<void> {
    await publish("wallet.updated", { userId: wallet.userId, balance: wallet.balance });
  }

  /**
   * Handler for the `user.registered` stream: create the wallet row so the first
   * balance read / debit never races with wallet creation.
   */
  const handleUserRegistered = async (payload: { userId: string }): Promise<void> => {
    await repo.createWallet(payload.userId);
  };

  const svc = app as unknown as WalletService;
  svc.handleUserRegistered = handleUserRegistered;
  return svc;
}

export { buildWalletService };
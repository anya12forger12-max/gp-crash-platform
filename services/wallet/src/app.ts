import { registerErrorHandler } from "@gp/config";
import { z } from "zod";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import type { Redis } from "ioredis";
import {
  type LedgerEntry,
  type WalletState,
  ERROR_CODES,
  walletCreditSchema,
  walletDebitSchema,
  serviceTokenOk,
  checkMoney,
  type Money,
  describeMoneyProblem,
} from "@gp/shared-types";
import type { InternalEventType } from "@gp/shared-types";
import { toMoney, toDecimal } from "@gp/shared-types";
import { EventBus } from "@gp/event-bus";
import { IdempotencyConflictError, pad8, type DoubleEntryLedger } from "./ledger.js";
import type { MovementType } from "./movement.js";
import type { WalletEnv } from "./env.js";
import { decodeTransactionCursor, type WalletRepository, type WalletTxRow, type WalletRow } from "./repo.js";
import { registerAviatorWalletRawBody, registerAviatorWalletRoutes } from "./aviator-wallet.js";

export type PublishEvent = (type: InternalEventType, payload: Record<string, unknown>) => Promise<unknown>;

export interface RgMoneyVerdict {
  allowed: boolean;
  code?: string;
  message?: string;
}

/**
 * The wallet's last-mile responsible-gaming check. In production this is the
 * shared checker against the RG service; tests inject a deterministic stub.
 * Release movements (payouts, refunds, reversals) deliberately do not call it:
 * money already owed to a player must not be trapped by a new exclusion.
 */
export type RgMoneyCheck = (input: {
  userId: string;
  action: "play" | "deposit" | "withdraw";
  amount: string;
  sessionId?: string;
}) => Promise<RgMoneyVerdict>;

export interface WalletBuildOptions {
  env: WalletEnv;
  repo: WalletRepository;
  redis: Redis;
  publish?: PublishEvent;
  /**
   * The double-entry ledger. Optional so the existing single-balance behaviour
   * still boots, but required for the bonus routes -- which is the point: the
   * reward programme cannot credit a bonus without it.
   */
  ledger?: DoubleEntryLedger;
  /** injected by the entrypoint from RESPONSIBLE_GAMING_URL; fail-closed there */
  checkRg?: RgMoneyCheck;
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

/** Event payloads cross a trust boundary: validate before touching a UUID column. */
const userRegisteredPayloadSchema = z.object({ userId: z.string().uuid() });

export interface WalletService extends FastifyInstance {
  handleUserRegistered(payload: unknown): Promise<void>;
}

async function buildWalletService(opts: WalletBuildOptions): Promise<WalletService> {
  const { env, repo, redis } = opts;
  const publish: PublishEvent = opts.publish ?? (async (type, payload) => new EventBus(env.REDIS_URL).publish(type, payload));
  void redis;

  const app = Fastify({ logger: { level: env.LOG_LEVEL } });
  registerErrorHandler(app as any);
  // Signed operator calls need the bytes as the operator sent them; install the
  // capture hook before any route is registered so it sees /v1/operator/wallet/*.
  registerAviatorWalletRawBody(app);

  const authedUserId = (req: { headers: Record<string, unknown> }): string | null => {
    const userId = req.headers["x-user-id"];
    if (typeof userId === "string" && userId.length > 0) return userId;
    return null;
  };

  const serviceAuthed = (req: { headers: Record<string, unknown> }): boolean => {
    return serviceTokenOk(req.headers, env.SERVICE_TOKEN);
  };

  const guardMoney = async (
    reply: FastifyReply,
    input: { userId: string; amount: string; type: MovementType; sessionId?: string },
  ): Promise<boolean> => {
    const action =
      input.type === "bet" ? "play"
        : input.type === "withdrawal" ? "withdraw"
          : input.type === "deposit" ? "deposit"
            : null;
    // Payouts/refunds/adjustments release money that is already owed. Gating
    // them on an exclusion would trap funds and turn a safety control into a
    // custody failure, so only new money entering or leaving is checked.
    if (!action || !opts.checkRg) return true;
    const verdict = await opts.checkRg({
      userId: input.userId, action, amount: input.amount, sessionId: input.sessionId,
    });
    if (verdict.allowed) return true;
    deny(reply, 403, verdict.code ?? "BLOCKED", verdict.message ?? "Blocked by a responsible gaming control.");
    return false;
  };

  const publicSend = (req: { headers: Record<string, unknown> }, data: Record<string, unknown>): Record<string, unknown> => ({
    request_id: String(req.headers["x-request-id"] ?? ""),
    success: true,
    data,
  });

  const deny = (reply: FastifyReply, status: number, code: string, message: string, details?: unknown): FastifyReply =>
    reply.code(status).send({ request_id: "", error: { code, message, ...(details ? { details } : {}) } });

  app.get("/health", async (_req, reply) => {
    return reply.code(200).send({ status: "ok", service: "wallet" });
  });

  app.get("/ready", async (_req, reply) => {
    try {
      await repo.findWalletByUser("00000000-0000-0000-0000-000000000000");
      return reply.code(200).send({ status: "ready" });
    } catch {
      return reply.code(503).send({ status: "not_ready", reason: "database unavailable" });
    }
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
    if (q.cursor && !decodeTransactionCursor(q.cursor)) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid cursor");
    }
    const limit = Math.min(Math.max(Number(q.limit ?? 20) || 20, 1), 100);
    const { items, nextCursor } = await repo.listTransactions(userId, {
      cursor: q.cursor,
      limit,
      type: q.type,
    });
    return reply.code(200).send(publicSend(req, { items: items.map(toLedgerEntry), nextCursor }));
  });

  /**
   * Move money, recorded in the ledger in the same transaction.
   *
   * Both the debit and the credit route come through here so they cannot drift
   * apart, and the ledger is mandatory rather than optional: without it a
   * movement would update a balance and post nothing, which is the state this
   * service was in, and it is the state in which the ledger cannot reconcile
   * anything.
   */
  const move = async (
    input: {
      userId: string;
      amount: string;
      type: MovementType;
      referenceType: string;
      referenceId: string | null;
      idempotencyKey: string;
    },
    signed: Money,
  ) => {
    if (!opts.ledger) {
      // Loud, not silent. A deployment that reached this point would move money
      // with no journal, which is precisely the gap this path exists to close.
      throw new Error("ledger not configured; refusing to move money without a journal");
    }
    // The erasure cascade marks the wallet closed. Check here (not in each
    // route) so no internal caller can credit or debit a closed account.
    if (await repo.isWalletClosed(input.userId)) {
      return { ok: false as const, code: "WALLET_CLOSED", message: "wallet is closed" };
    }
    const result = await opts.ledger.postMovement(input, toDecimal(signed));
    if (!result.ok) {
      return { ok: false as const, code: result.code, message: result.message };
    }
    const wallet = await repo.findWalletByUser(input.userId);
    const entry = await repo.getTransactionByIdempotencyKey(input.idempotencyKey);
    if (!entry) {
      // The movement committed, so its transaction row exists. Anything else
      // means the two writes diverged, which is the one thing this path forbids.
      throw new Error("movement committed without a transaction row");
    }
    // The wallet read model, not the ledger string, is what the routes have
    // always returned, and the response format is a contract. The ledger pads to
    // 8dp; the wallet does not, and changing that here would alter every
    // balance this API has ever returned.
    return {
      ok: true as const,
      balance: wallet?.balance ?? result.balance ?? null,
      entry,
      replayed: !result.created,
    };
  };

  // ---------- Internal (service token) ----------
  app.post("/internal/wallet/debit", async (req, reply) => {
    if (!serviceAuthed(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const parsed = walletDebitSchema.safeParse(req.body);
    if (!parsed.success) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid debit payload");
    const body = parsed.data;
    if (!(await guardMoney(reply, { ...body, sessionId: body.sessionId }))) return reply;
    const result = await move(
      {
        userId: body.userId,
        amount: body.amount,
        type: body.type as MovementType,
        referenceType: body.referenceType,
        referenceId: body.referenceId ?? null,
        idempotencyKey: body.idempotencyKey,
      },
      toMoney(toDecimal(body.amount).times(-1)),
    );
    if (!result.ok) {
      const status =
        result.code === "INSUFFICIENT_FUNDS" ? 422
        : result.code === "IDEMPOTENCY_CONFLICT" ? 409
        : result.code === "WALLET_CLOSED" ? 403
        : 404;
      return deny(reply, status, result.code ?? ERROR_CODES.INTERNAL_ERROR, result.message ?? "movement failed");
    }
    const current = await repo.findWalletByUser(body.userId);
    if (current) await publishWalletUpdate(current);
    return reply.code(200).send(
      publicSend(req, {
        ok: true,
        balance: result.balance,
        entry: toLedgerEntry(result.entry),
        replayed: result.replayed === true,
        created: result.replayed !== true,
      }),
    );
  });

  app.post("/internal/wallet/credit", async (req, reply) => {
    if (!serviceAuthed(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const parsed = walletCreditSchema.safeParse(req.body);
    if (!parsed.success) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid credit payload");
    const body = parsed.data;
    if (!(await guardMoney(reply, { ...body, sessionId: body.sessionId }))) return reply;
    const result = await move(
      {
        userId: body.userId,
        amount: body.amount,
        type: body.type as MovementType,
        referenceType: body.referenceType,
        referenceId: body.referenceId ?? null,
        idempotencyKey: body.idempotencyKey,
      },
      toMoney(body.amount),
    );
    if (!result.ok) {
      const status =
        result.code === "INSUFFICIENT_FUNDS" ? 422
        : result.code === "IDEMPOTENCY_CONFLICT" ? 409
        : result.code === "WALLET_CLOSED" ? 403
        : 404;
      return deny(reply, status, result.code ?? ERROR_CODES.INTERNAL_ERROR, result.message ?? "movement failed");
    }
    const current = await repo.findWalletByUser(body.userId);
    if (current) await publishWalletUpdate(current);
    return reply.code(200).send(
      publicSend(req, {
        ok: true,
        balance: result.balance,
        entry: toLedgerEntry(result.entry),
        replayed: result.replayed === true,
        created: result.replayed !== true,
      }),
    );
  });

  // ---- promotional bonus credit: the rewards programme's only way to pay ----
  //
  // Credits USER_BONUS, never USER_MAIN. A bonus that landed in the main balance
  // would be withdrawable, which is the opposite of what a promotional bonus is,
  // and would make every reward a route around the deposit limit.
  app.post("/internal/wallet/credit-bonus", async (req, reply) => {
    if (!serviceAuthed(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    if (!opts.ledger) {
      // a loud failure rather than a silent credit to the main balance
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "ledger not configured");
    }
    const body = (req.body ?? {}) as {
      userId?: string; amount?: string; rewardId?: string; reason?: string;
    };
    if (!body.userId || !body.amount || !body.rewardId) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "userId, amount and rewardId are required");
    }
    const amount = checkMoney(body.amount);
    if (!amount.ok) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, describeMoneyProblem(amount.problem));
    }
    if (await repo.isWalletClosed(body.userId)) {
      return deny(reply, 403, ERROR_CODES.FORBIDDEN, "wallet is closed");
    }
    try {
      // the reward id is the journal reference, so a retried claim replays rather
      // than paying twice
      const result = await opts.ledger.postJournal({
        referenceType: "REWARD",
        referenceId: body.rewardId,
        description: body.reason ?? "promotional reward",
        lines: [
          { accountType: "USER_BONUS", userId: body.userId, amount: pad8(amount.value!) },
          // the contra: the house is the issuer, so the platform's equity
          // account is debited by the same amount
          { accountType: "PLATFORM_REVENUE", amount: pad8(amount.value!.negated()) },
        ],
      });
      const balances = await opts.ledger.balancesForUser(body.userId);
      return publicSend(req, {
        created: result.created,
        credited: body.amount,
        balance: balances.USER_MAIN,
        bonus: balances.USER_BONUS,
      });
    } catch (err) {
      if (err instanceof IdempotencyConflictError) {
        return deny(reply, 409, err.code, err.message);
      }
      req.log.error({ err }, "bonus credit failed");
      return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "bonus credit failed");
    }
  });

  // balances with the bonus broken out, per the REST prompt's
  // { balance, bonus, escrow, currency } shape
  app.get("/internal/wallet/balances/:userId", async (req, reply) => {
    if (!serviceAuthed(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    if (!opts.ledger) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "ledger not configured");
    const userId = (req.params as { userId: string }).userId;
    const b = await opts.ledger.balancesForUser(userId);
    // the player's real currency, read from the same place the amounts come from, rather
    // than a literal that was wrong for every wallet not created by the bonus route
    const currency = await opts.ledger.currencyOf(userId);
    return publicSend(req, { balance: b.USER_MAIN, bonus: b.USER_BONUS, escrow: b.ESCROW_LOCK, currency });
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

  // GDPR right-to-erasure: financial ledger rows stay for audit/compliance, but
  // the wallet is closed so every credit/debit path (including bonus credits)
  // refuses further movement. The user can no longer authenticate, so the
  // balance is neither withdrawable nor spendable after this cascade.
  app.delete("/internal/users/:userId", async (req, reply) => {
    if (!serviceAuthed(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const { userId } = req.params as { userId: string };
    if (!(await repo.closeWallet(userId))) {
      return deny(reply, 404, ERROR_CODES.NOT_FOUND, "wallet not found");
    }
    await publish("wallet.closed", { userId });
    return reply.code(200).send(publicSend(req, { ok: true, retained: "ledger" }));
  });

  async function publishWalletUpdate(wallet: WalletRow): Promise<void> {
    await publish("wallet.updated", { userId: wallet.userId, balance: wallet.balance });
  }

  /**
   * Handler for the `user.registered` stream: create the wallet row so the first
   * balance read / debit never races with wallet creation.
   */
  const handleUserRegistered = async (payload: unknown): Promise<void> => {
    const parsed = userRegisteredPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      // Throw so EventBus routes the envelope to the DLQ after retries. Never
      // write a non-UUID user id: Postgres rejects it, and the resulting error
      // used to escape the fire-and-forget subscriber and kill the process.
      throw new Error("invalid user.registered payload: userId must be a UUID");
    }
    await repo.createWallet(parsed.data.userId);
  };

  // Signed operator wallet sandbox (prompt 1). These routes answer with the
  // Aviator reference shape on success and the platform error envelope on
  // failure; all money still moves through move() above.
  registerAviatorWalletRoutes(app, {
    env,
    repo,
    move,
    publish: async (userId) => {
      const wallet = await repo.findWalletByUser(userId);
      if (wallet) await publishWalletUpdate(wallet);
    },
  });

  const svc = app as unknown as WalletService;
  svc.handleUserRegistered = handleUserRegistered;
  return svc;
}

export { buildWalletService };
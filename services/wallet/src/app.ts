import { registerErrorHandler, walletServiceToken } from "@gp/config";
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
import {
  InvalidCursorError,
  parseTransactionCursor,
  type WalletRepository,
  type WalletTxRow,
  type WalletRow,
} from "./repo.js";

export type PublishEvent = (type: InternalEventType, payload: Record<string, unknown>) => Promise<unknown>;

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

  const authedUserId = (req: { headers: Record<string, unknown> }): string | null => {
    const userId = req.headers["x-user-id"];
    if (typeof userId === "string" && userId.length > 0) return userId;
    return null;
  };

  const serviceAuthed = (req: { headers: Record<string, unknown> }): boolean => {
    // Internal money endpoints accept only the wallet-scoped credential. A
    // generic service token compromise must not by itself move balances.
    return serviceTokenOk(req.headers, walletServiceToken(env));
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
    if (q.cursor !== undefined) {
      try {
        parseTransactionCursor(q.cursor);
      } catch (err) {
        if (err instanceof InvalidCursorError) {
          return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid cursor");
        }
        throw err;
      }
    }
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
    const normalisedInput = { ...input, amount: pad8(input.amount) };
    const result = await opts.ledger.postMovement(normalisedInput, toDecimal(pad8(signed)));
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
      // A replay must tell the caller what the *original* movement produced,
      // not whatever the balance happens to be now. The stored ledger row is
      // that original result; `toMoney` keeps it in the API's unpadded form.
      balance: result.created ? (wallet?.balance ?? result.balance ?? null) : toMoney(entry.balanceAfter),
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
    const amount = pad8(body.amount);
    const result = await move(
      {
        userId: body.userId,
        amount,
        type: body.type as MovementType,
        referenceType: body.referenceType,
        referenceId: body.referenceId ?? null,
        idempotencyKey: body.idempotencyKey,
      },
      toMoney(toDecimal(amount).times(-1)),
    );
    if (!result.ok) {
      const status =
        result.code === "INSUFFICIENT_FUNDS"
          ? 422
          : result.code === "IDEMPOTENCY_CONFLICT"
            ? 409
            : result.code === "WALLET_ERASED"
              ? 403
              : 404;
      const code = result.code === "WALLET_ERASED" ? ERROR_CODES.FORBIDDEN : (result.code ?? ERROR_CODES.INTERNAL_ERROR);
      return deny(reply, status, code, result.message ?? "movement failed");
    }
    // A replay is a cached answer, not a new movement: publishing again would
    // tell every listener that money moved a second time.
    if (!result.replayed) {
      const current = await repo.findWalletByUser(body.userId);
      if (current) {
        await publishWalletUpdate(current, { direction: "debit", amount, reason: result.entry.type });
      }
    }
    return reply.code(200).send(publicSend(req, { ok: true, balance: result.balance, entry: toLedgerEntry(result.entry) }));
  });

  app.post("/internal/wallet/credit", async (req, reply) => {
    if (!serviceAuthed(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const parsed = walletCreditSchema.safeParse(req.body);
    if (!parsed.success) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid credit payload");
    const body = parsed.data;
    const amount = pad8(body.amount);
    const result = await move(
      {
        userId: body.userId,
        amount,
        type: body.type as MovementType,
        referenceType: body.referenceType,
        referenceId: body.referenceId ?? null,
        idempotencyKey: body.idempotencyKey,
      },
      toMoney(amount),
    );
    if (!result.ok) {
      const status =
        result.code === "INSUFFICIENT_FUNDS"
          ? 422
          : result.code === "IDEMPOTENCY_CONFLICT"
            ? 409
            : result.code === "WALLET_ERASED"
              ? 403
              : 404;
      const code = result.code === "WALLET_ERASED" ? ERROR_CODES.FORBIDDEN : (result.code ?? ERROR_CODES.INTERNAL_ERROR);
      return deny(reply, status, code, result.message ?? "movement failed");
    }
    if (!result.replayed) {
      const current = await repo.findWalletByUser(body.userId);
      if (current) {
        await publishWalletUpdate(current, { direction: "credit", amount, reason: result.entry.type });
      }
    }
    return reply.code(200).send(publicSend(req, { ok: true, balance: result.balance, entry: toLedgerEntry(result.entry) }));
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
    const normalisedAmount = pad8(amount.value!);
    const wallet = await repo.findWalletByUser(body.userId);
    if (wallet?.erasedAt) return deny(reply, 403, ERROR_CODES.FORBIDDEN, "wallet is erased");
    try {
      // the reward id is the journal reference, so a retried claim replays rather
      // than paying twice
      const result = await opts.ledger.postJournal({
        referenceType: "REWARD",
        referenceId: body.rewardId,
        description: body.reason ?? "promotional reward",
        captureBalances: true,
        lines: [
          { accountType: "USER_BONUS", userId: body.userId, amount: normalisedAmount },
          // the contra: the house is the issuer, so the platform's equity
          // account is debited by the same amount
          { accountType: "PLATFORM_REVENUE", amount: pad8(amount.value!.negated()) },
        ],
      });
      // On replay the ledger returns the balances recorded by the original
      // entry, so a retried claim cannot report a later bonus as its own.
      const balances = result.balances;
      if (result.created) {
        // A bonus moves the bonus ledger, not the withdrawable main balance. The
        // event carries both so a client can show "main unchanged, bonus +X"
        // instead of replaying the stale main balance as if nothing happened.
        // Only the first posting announces money moving.
        await publish("wallet.updated", {
          userId: body.userId,
          balance: balances.USER_MAIN,
          bonus: balances.USER_BONUS,
          direction: "credit",
          amount: normalisedAmount,
          reason: body.reason ?? "promotional reward",
        });
      }
      return publicSend(req, {
        created: result.created,
        // The retry moved nothing, so it must not credit anything again.
        credited: result.created ? normalisedAmount : "0",
        balance: balances.USER_MAIN,
        bonus: balances.USER_BONUS,
      });
    } catch (err) {
      if (err instanceof IdempotencyConflictError) {
        return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, err.message);
      }
      if (err instanceof Error && err.name === "WalletErasedError") {
        return deny(reply, 403, ERROR_CODES.FORBIDDEN, "wallet is erased");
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

  /**
   * Lookup by idempotency key for failure recovery (e.g. a tournament that
   * lost the response to a wallet movement). The key decides whether money
   * already moved, so a malformed key is a caller error, not a miss.
   */
  const lookupByIdempotencyKey = async (req: { params?: unknown }, reply: FastifyReply) => {
    if (!serviceAuthed(req as { headers: Record<string, unknown> })) {
      return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    }
    const { key } = (req.params ?? {}) as { key?: string };
    // `key` is already URL-decoded by Fastify; don't decode it twice.
    if (
      typeof key !== "string" ||
      key.length === 0 ||
      key.length > 128 ||
      key.trim() !== key ||
      // A regex character class for control bytes trips no-control-regex; the
      // code-point check is the same guard without embedding them in a literal.
      [...key].some((ch) => {
        const code = ch.charCodeAt(0);
        return code < 0x20 || code === 0x7f;
      })
    ) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid idempotency key");
    }
    const entry = await repo.findEntryByKey(key);
    return reply.code(200).send(publicSend(req as { headers: Record<string, unknown> }, { found: entry !== null, entry }));
  };
  app.get("/internal/wallet/idempotency", async (req, reply) => lookupByIdempotencyKey(req, reply));
  app.get("/internal/wallet/idempotency/", async (req, reply) => lookupByIdempotencyKey(req, reply));
  app.get("/internal/wallet/idempotency/:key", async (req, reply) => lookupByIdempotencyKey(req, reply));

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

  // GDPR right-to-erasure: close the wallet durably while retaining the
  // financial ledger for audit/compliance. The wallet row is marked erased;
  // ledger/journal/transaction history is never deleted, and further
  // debit/credit attempts are refused by the movement path.
  app.delete("/internal/users/:userId", async (req, reply) => {
    if (!serviceAuthed(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const { userId } = req.params as { userId: string };
    const result = await repo.eraseWallet(userId);
    return reply.code(200).send(publicSend(req, {
      ok: true,
      retained: "ledger",
      erased: result.erased,
      alreadyErased: result.alreadyErased,
    }));
  });

  async function publishWalletUpdate(
    wallet: WalletRow,
    movement?: { direction: "credit" | "debit"; amount: string; reason: string },
  ): Promise<void> {
    await publish("wallet.updated", {
      userId: wallet.userId,
      balance: wallet.balance,
      ...(movement ? { direction: movement.direction, amount: movement.amount, reason: movement.reason } : {}),
    });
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

  const svc = app as unknown as WalletService;
  svc.handleUserRegistered = handleUserRegistered;
  return svc;
}

export { buildWalletService };
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  AVIATOR_ERROR_CODES,
  AVIATOR_ERROR_STATUS,
  ERROR_CODES,
  aviatorWalletBalanceRequestSchema,
  aviatorWalletBodySchema,
  aviatorRollbackBodySchema,
  idSchema,
  platformErrorCode,
  toDecimal,
  toMoney,
  verifyAviatorSignature,
  type Money,
} from "@gp/shared-types";
import { pad8 } from "./ledger.js";
import type { MovementType } from "./movement.js";
import type { WalletEnv } from "./env.js";
import type { WalletRepository, WalletTxRow } from "./repo.js";

declare module "fastify" {
  interface FastifyRequest {
    /** Exact provider bytes for the signed operator wallet surface, never re-serialised. */
    rawBody?: string;
  }
}

const OPERATOR_WALLET_PREFIX = "/v1/operator/wallet/";
const debitKey = (txId: string): string => `aviator:${txId}`;
const rollbackKey = (txId: string): string => `aviator-rollback:${txId}`;

/**
 * A rollback of an unknown debit has no player id in its body, so the tombstone
 * that reserves the original key cannot be posted to a player wallet. This
 * deterministic, zero-balance wallet keeps the reservation inside the same
 * move()/ledger path as every other movement without touching a real player.
 */
const RESERVATION_USER_ID = "00000000-0000-4000-8000-000000000000";

interface SuccessBody {
  status: "OK";
  txId: string;
  balance: string;
}

interface SeenRequest {
  fingerprint: string;
  response: SuccessBody;
  /** Only used to resolve a later rollback of a debit we remember. */
  userId?: string | null;
}

export interface AviatorMoveResult {
  ok: boolean;
  balance?: string | null;
  entry?: WalletTxRow;
  code?: string;
  message?: string;
  replayed?: boolean;
}

export type AviatorMove = (
  input: {
    userId: string;
    amount: string;
    type: MovementType;
    referenceType: string;
    referenceId: string | null;
    idempotencyKey: string;
  },
  signed: Money,
) => Promise<AviatorMoveResult>;

export interface RegisterAviatorWalletOptions {
  env: WalletEnv;
  repo: WalletRepository;
  move: AviatorMove;
  publish?: (userId: string) => Promise<void>;
}

/**
 * HMAC covers the exact bytes the operator sent. Parsing first and then
 * JSON.stringify-ing the object changes whitespace/key order, so capture the
 * stream before Fastify's parser and hand an identical copy back to it.
 */
export function registerAviatorWalletRawBody(app: FastifyInstance): void {
  app.addHook("preParsing", async (req, _reply, payload) => {
    if (!req.url.startsWith(OPERATOR_WALLET_PREFIX) || !payload) return payload;
    const chunks: Buffer[] = [];
    if (typeof payload === "string") {
      chunks.push(Buffer.from(payload, "utf8"));
    } else if (Buffer.isBuffer(payload)) {
      chunks.push(payload);
    } else {
      for await (const chunk of payload as AsyncIterable<Buffer | string>) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
    }
    const raw = Buffer.concat(chunks);
    req.rawBody = raw.toString("utf8");
    return Readable.from([raw]);
  });
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function requestIdOf(req: FastifyRequest): string {
  const value = headerValue(req.headers["x-request-id"]);
  // Direct service calls may not have the gateway's correlation header; the
  // reference envelope still requires a non-empty `error.requestId`.
  return value && value.length > 0 ? value : randomUUID();
}

/** Stable across key order so a replay is recognised, but not across different values. */
function fingerprint(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(fingerprint).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((k) => `${JSON.stringify(k)}:${fingerprint(record[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function fail(
  req: FastifyRequest,
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
  options: { details?: unknown; platformCode?: string } = {},
): FastifyReply {
  const requestId = requestIdOf(req);
  return reply.code(status).send({
    request_id: requestId,
    error: {
      code,
      message,
      requestId,
      ...(options.details !== undefined ? { details: options.details } : {}),
      ...(options.platformCode ? { platformCode: options.platformCode } : {}),
    },
  });
}

type SeenResult =
  | { kind: "none" }
  | { kind: "conflict" }
  | { kind: "hit"; response: SuccessBody };

export function registerAviatorWalletRoutes(app: FastifyInstance, opts: RegisterAviatorWalletOptions): void {
  const { env, repo, move } = opts;
  /** Successful txIds and their exact payload: one result per operator transaction. */
  const seen = new Map<string, SeenRequest>();

  const ok = (reply: FastifyReply, response: SuccessBody): FastifyReply => reply.code(200).send(response);

  const remember = (txId: string, fp: string, response: SuccessBody, userId?: string | null): void => {
    seen.set(txId, { fingerprint: fp, response, userId });
  };

  const checkSeen = (txId: string, fp: string): SeenResult => {
    const prior = seen.get(txId);
    if (!prior) return { kind: "none" };
    return prior.fingerprint === fp
      ? { kind: "hit", response: prior.response }
      : { kind: "conflict" };
  };

  const conflict = (req: FastifyRequest, reply: FastifyReply, message: string): FastifyReply =>
    fail(req, reply, 409, "IDEMPOTENCY_CONFLICT", message, { platformCode: ERROR_CODES.IDEMPOTENCY_CONFLICT });

  const unavailable = (req: FastifyRequest, reply: FastifyReply, message: string): FastifyReply =>
    fail(req, reply, AVIATOR_ERROR_STATUS.WALLET_UNAVAILABLE, AVIATOR_ERROR_CODES.WALLET_UNAVAILABLE, message, {
      platformCode: platformErrorCode(AVIATOR_ERROR_CODES.WALLET_UNAVAILABLE),
    });

  const invalid = (req: FastifyRequest, reply: FastifyReply, issues: unknown): FastifyReply =>
    fail(req, reply, AVIATOR_ERROR_STATUS.VALIDATION_FAILED, AVIATOR_ERROR_CODES.VALIDATION_FAILED,
      "invalid operator wallet payload", {
        details: issues,
        platformCode: platformErrorCode(AVIATOR_ERROR_CODES.VALIDATION_FAILED),
      });

  const authorize = (req: FastifyRequest, reply: FastifyReply): boolean => {
    const secret = env.OPERATOR_WEBHOOK_SECRET;
    if (!secret) {
      fail(req, reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "operator webhook secret is not configured", {
        platformCode: ERROR_CODES.SERVICE_UNAVAILABLE,
      });
      return false;
    }
    const valid = verifyAviatorSignature({
      rawBody: req.rawBody ?? "",
      timestamp: headerValue(req.headers["x-timestamp"]),
      signature: headerValue(req.headers["x-signature"]),
      secret,
    });
    if (!valid) {
      fail(req, reply, AVIATOR_ERROR_STATUS.UNAUTHORIZED, AVIATOR_ERROR_CODES.UNAUTHORIZED,
        "invalid or stale operator signature", {
          platformCode: platformErrorCode(AVIATOR_ERROR_CODES.UNAUTHORIZED),
        });
      return false;
    }
    return true;
  };

  const moveFailure = (req: FastifyRequest, reply: FastifyReply, code: string | undefined, message: string | undefined): FastifyReply => {
    switch (code) {
      case "INSUFFICIENT_FUNDS":
        return fail(req, reply, AVIATOR_ERROR_STATUS.INSUFFICIENT_FUNDS, AVIATOR_ERROR_CODES.INSUFFICIENT_FUNDS,
          message ?? "insufficient funds", { platformCode: ERROR_CODES.INSUFFICIENT_FUNDS });
      case "IDEMPOTENCY_CONFLICT":
        return conflict(req, reply, message ?? "idempotency key already used");
      case "WALLET_CLOSED":
        return fail(req, reply, AVIATOR_ERROR_STATUS.FORBIDDEN, AVIATOR_ERROR_CODES.FORBIDDEN,
          message ?? "wallet is closed", { platformCode: platformErrorCode(AVIATOR_ERROR_CODES.FORBIDDEN) });
      default:
        return unavailable(req, reply, message ?? "wallet unavailable");
    }
  };

  const guarded = (handler: (req: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply>) =>
    async (req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> => {
      try {
        return await handler(req, reply);
      } catch (err) {
        req.log.error({ err }, "operator wallet request failed");
        return unavailable(req, reply, "wallet unavailable");
      }
    };

  const loadEntry = async (key: string): Promise<WalletTxRow | null> =>
    (await repo.getTransactionByIdempotencyKey(key)) ?? (await repo.findEntryByKey(key));

  /** Repo-backed replay guard, so a restart does not lose conflict detection. */
  const matchesMovement = async (
    entry: WalletTxRow,
    type: "bet" | "payout",
    body: { playerId: string; amount: string; betId?: string; roundId?: string },
  ): Promise<boolean> => {
    if (entry.type !== type) return false;
    if (!toDecimal(entry.amount).abs().eq(toDecimal(body.amount))) return false;
    const expectedRef = body.betId ?? body.roundId ?? null;
    if (entry.referenceId && expectedRef && entry.referenceId !== expectedRef) return false;
    const wallet = await repo.findWalletByUser(body.playerId);
    return Boolean(wallet && wallet.id === entry.walletId);
  };

  const resolveUserId = async (entry: WalletTxRow | null, txId: string, rawBody: unknown): Promise<string | null> => {
    if (entry) {
      const withLookup = repo as WalletRepository & {
        findUserByWalletId?: (walletId: string) => Promise<string | null>;
      };
      if (withLookup.findUserByWalletId) {
        const owner = await withLookup.findUserByWalletId(entry.walletId);
        if (owner) return owner;
      }
      // In-memory fakes need not implement the optional repo method.
      const wallets = (repo as unknown as { wallets?: Array<{ id: string; userId: string }> }).wallets;
      const fakeMatch = wallets?.find((w) => w.id === entry.walletId);
      if (fakeMatch) return fakeMatch.userId;
    }
    const remembered = seen.get(txId);
    if (remembered?.userId) return remembered.userId;
    if (rawBody && typeof rawBody === "object" && "playerId" in rawBody) {
      const playerId = (rawBody as { playerId?: unknown }).playerId;
      if (typeof playerId === "string" && idSchema.safeParse(playerId).success) return playerId;
    }
    return null;
  };

  interface ApplyInput {
    req: FastifyRequest;
    reply: FastifyReply;
    txId: string;
    fp: string;
    userId: string;
    type: MovementType;
    referenceId: string | null;
    amount: string;
    signed: Money;
    key: string;
  }

  /** Every money change goes through the service's move()/double-entry path. */
  const apply = async (input: ApplyInput): Promise<FastifyReply> => {
    let result: AviatorMoveResult;
    try {
      result = await move(
        {
          userId: input.userId,
          amount: input.amount,
          type: input.type,
          referenceType: "bet",
          referenceId: input.referenceId,
          idempotencyKey: input.key,
        },
        input.signed,
      );
    } catch (err) {
      input.req.log.error({ err }, "operator wallet ledger failure");
      return unavailable(input.req, input.reply, "wallet movement failed");
    }
    if (!result.ok) return moveFailure(input.req, input.reply, result.code, result.message);

    const response: SuccessBody = {
      status: "OK",
      txId: input.txId,
      balance: pad8(result.balance ?? result.entry?.balanceAfter ?? "0"),
    };
    remember(input.txId, input.fp, response, input.userId);
    if (opts.publish) {
      try {
        await opts.publish(input.userId);
      } catch (err) {
        input.req.log.warn({ err }, "wallet.updated publish failed");
      }
    }
    return ok(input.reply, response);
  };

  app.post(`${OPERATOR_WALLET_PREFIX}balance`, guarded(async (req, reply) => {
    if (!authorize(req, reply)) return reply;
    const parsed = aviatorWalletBalanceRequestSchema.safeParse(req.body);
    if (!parsed.success) return invalid(req, reply, parsed.error.issues);
    const body = parsed.data;
    const fp = fingerprint({ kind: "balance", body });
    const prior = checkSeen(body.txId, fp);
    if (prior.kind === "conflict") return conflict(req, reply, "txId already used for a different request");
    if (prior.kind === "hit") return ok(reply, prior.response);

    const wallet = await repo.findWalletByUser(body.playerId);
    if (!wallet) return unavailable(req, reply, "wallet not found");
    const response: SuccessBody = { status: "OK", txId: body.txId, balance: pad8(wallet.balance) };
    remember(body.txId, fp, response, body.playerId);
    return ok(reply, response);
  }));

  app.post(`${OPERATOR_WALLET_PREFIX}debit`, guarded(async (req, reply) => {
    if (!authorize(req, reply)) return reply;
    const parsed = aviatorWalletBodySchema.safeParse(req.body);
    if (!parsed.success) return invalid(req, reply, parsed.error.issues);
    const body = parsed.data;
    const fp = fingerprint({ kind: "debit", body });
    const prior = checkSeen(body.txId, fp);
    if (prior.kind === "conflict") return conflict(req, reply, "txId already used for a different request");
    if (prior.kind === "hit") return ok(reply, prior.response);

    const key = debitKey(body.txId);
    const existing = await loadEntry(key);
    if (existing) {
      if (toDecimal(existing.amount).isZero()) return conflict(req, reply, "txId was reserved by a rollback");
      if (!(await matchesMovement(existing, "bet", body))) {
        return conflict(req, reply, "txId already used for a different movement");
      }
      const response: SuccessBody = { status: "OK", txId: body.txId, balance: pad8(existing.balanceAfter) };
      remember(body.txId, fp, response, body.playerId);
      return ok(reply, response);
    }
    return apply({
      req, reply, txId: body.txId, fp, userId: body.playerId, type: "bet",
      referenceId: body.betId ?? body.roundId ?? null, amount: body.amount,
      signed: toMoney(toDecimal(body.amount).neg()), key,
    });
  }));

  app.post(`${OPERATOR_WALLET_PREFIX}credit`, guarded(async (req, reply) => {
    if (!authorize(req, reply)) return reply;
    const parsed = aviatorWalletBodySchema.safeParse(req.body);
    if (!parsed.success) return invalid(req, reply, parsed.error.issues);
    const body = parsed.data;
    const fp = fingerprint({ kind: "credit", body });
    const prior = checkSeen(body.txId, fp);
    if (prior.kind === "conflict") return conflict(req, reply, "txId already used for a different request");
    if (prior.kind === "hit") return ok(reply, prior.response);

    const key = debitKey(body.txId);
    const existing = await loadEntry(key);
    if (existing) {
      if (toDecimal(existing.amount).isZero()) return conflict(req, reply, "txId was reserved by a rollback");
      if (!(await matchesMovement(existing, "payout", body))) {
        return conflict(req, reply, "txId already used for a different movement");
      }
      const response: SuccessBody = { status: "OK", txId: body.txId, balance: pad8(existing.balanceAfter) };
      remember(body.txId, fp, response, body.playerId);
      return ok(reply, response);
    }
    return apply({
      req, reply, txId: body.txId, fp, userId: body.playerId, type: "payout",
      referenceId: body.betId ?? body.roundId ?? null, amount: body.amount,
      signed: toMoney(toDecimal(body.amount)), key,
    });
  }));

  app.post(`${OPERATOR_WALLET_PREFIX}rollback`, guarded(async (req, reply) => {
    if (!authorize(req, reply)) return reply;
    const parsed = aviatorRollbackBodySchema.safeParse(req.body);
    if (!parsed.success) return invalid(req, reply, parsed.error.issues);
    const body = parsed.data;
    const fp = fingerprint({ kind: "rollback", body });
    const prior = checkSeen(body.txId, fp);
    if (prior.kind === "conflict") return conflict(req, reply, "txId already used for a different request");
    if (prior.kind === "hit") return ok(reply, prior.response);

    // Refund state belongs to the *original debit*, not the rollback txId.
    // Keying it by the rollback txId let an operator replay one debit with any
    // number of fresh txIds and credit the player every time. move() takes the
    // wallet row lock before probing this key, so the ledger itself becomes the
    // single-use marker for the debit.
    const refundKey = rollbackKey(body.originalTxId);
    const refund = await loadEntry(refundKey);
    if (refund) {
      const response: SuccessBody = { status: "OK", txId: body.txId, balance: pad8(refund.balanceAfter) };
      remember(body.txId, fp, response, await resolveUserId(refund, body.txId, req.body));
      return ok(reply, response);
    }

    const originalKey = debitKey(body.originalTxId);
    const original = await loadEntry(originalKey);
    const originalAmount = original ? toDecimal(original.amount) : null;

    if (original && originalAmount && originalAmount.lt(0)) {
      const userId = await resolveUserId(original, body.originalTxId, req.body);
      if (!userId) return unavailable(req, reply, "cannot resolve the wallet for the original debit");
      const magnitude = originalAmount.abs().toFixed(8);
      return apply({
        req, reply, txId: body.txId, fp, userId, type: "bet_refund",
        referenceId: original.referenceId, amount: magnitude,
        signed: toMoney(magnitude), key: refundKey,
      });
    }

    if (original) {
      // A zero tombstone from an earlier rollback of this debit: same success,
      // no second movement. A credit is not a debit and cannot be rolled back.
      if (toDecimal(original.amount).isZero()) {
        const response: SuccessBody = { status: "OK", txId: body.txId, balance: pad8(original.balanceAfter) };
        remember(body.txId, fp, response, await resolveUserId(original, body.txId, req.body));
        return ok(reply, response);
      }
      return conflict(req, reply, "originalTxId is not a debit");
    }

    // Unknown debit: record success and reserve the debit key with a zero-value
    // movement so a late debit carrying that txId cannot be applied.
    let reservationUserId = await resolveUserId(null, body.originalTxId, req.body);
    if (!reservationUserId) {
      reservationUserId = RESERVATION_USER_ID;
      await repo.createWallet(reservationUserId);
    }
    const zero = "0.00000000";
    return apply({
      req, reply, txId: body.txId, fp, userId: reservationUserId, type: "bet_refund",
      referenceId: null, amount: zero, signed: toMoney(zero), key: originalKey,
    });
  }));
}

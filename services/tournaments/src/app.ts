import { fetchWithTimeout, walletServiceToken } from "@gp/config";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { registerErrorHandler, checkRateLimit } from "@gp/config";
import { ERROR_CODES, serviceTokenOk, checkMoney } from "@gp/shared-types";
import { Redis } from "ioredis";
import type { EventBus } from "@gp/event-bus";
import { toDecimal, toMoney } from "@gp/shared-types";

import { tournamentsEnvSchema, type TournamentsEnv } from "./env.js";
import {
  evaluateEntry,
  prizeReference,
  rank,
  settle,
  type Standing,
  type TournamentStatus,
} from "./mechanics.js";
import type { TournamentsRepository } from "./repo.js";

/**
 * The tournaments service, as a running service.
 *
 * The mechanics -- who may enter, how a ranking is decided, how a pool is split
 * -- were already written and unit tested. Missing was the part that makes a
 * tournament real: taking the entry fee, recording the play, and paying the
 * prizes. Those are the parts that move money, so they are ordered deliberately:
 *
 *   reserve entry (under a row lock) -> debit the fee -> record play
 *   ... later ...
 *   compute payouts -> credit each prize -> mark settled
 *
 * The failure handling is the part worth reading. A prize that fails to pay must
 * not stop the others (one bad account must not strand a whole pool), and it must
 * not be lost either, so failures are reported per-payer and the tournament is
 * only marked settled when the pass completes -- leaving a retry able to pick up
 * exactly the unpaid rows.
 */

export interface BuildTournamentsServiceOptions {
  env: TournamentsEnv;
  repo: TournamentsRepository;
  bus: EventBus;
  /** injected in tests; defaults to real HTTP against env.WALLET_URL */
  wallet?: TournamentWallet;
  /** Injected in tests: without this seam the suite shared real Redis rate-limit keys. */
  redis?: Redis;
  playerState?: PlayerStateLookup;
  publish?: (type: string, payload: Record<string, unknown>) => Promise<unknown>;
  /** how many standings feed the ranking; also the top-N for the ladder */
  standingsLimit?: number;
}

export interface TournamentWallet {
  debit(input: { userId: string; amount: string; type: "bet"; idempotencyKey: string }): Promise<{
    ok: boolean;
    code?: string;
    message?: string;
  }>;
  credit(input: {
    userId: string;
    amount: string;
    type: "payout" | "bet_refund";
    idempotencyKey: string;
  }): Promise<{ ok: boolean; code?: string; message?: string }>;
  /** Prove whether a debit with this key actually committed after a lost response. */
  lookupDebit(idempotencyKey: string): Promise<{ found: boolean }>;
}

export interface PlayerStateLookup {
  /**
   * Tri-state on purpose: "not excluded", "excluded" and "could not tell" are
   * three different answers, and a boolean can only express two. A boolean forces
   * the caller to read a dependency outage as "not excluded", which is the wrong
   * way round for a route that takes a fee.
   */
  exclusionState(userId: string): Promise<ExclusionState>;
  /** null means "could not tell", which the entry path treats as no allowance */
  lossWindow(userId: string): Promise<{ netLoss: string; lossLimit: string } | null>;
  balance(userId: string): Promise<string>;
}

export type ExclusionState = "not-excluded" | "excluded" | "unknown";

/**
 * Wallet answers that prove no money moved. An explicit refusal must release
 * the reservation but never credit a refund: that would mint withdrawable funds
 * for a player who was simply short of balance. A lost or generic response is
 * resolved by looking up the idempotency key, never by guessing.
 */
const DEFINITE_WALLET_REFUSALS = new Set([
  "INSUFFICIENT_FUNDS", "NO_WALLET", "VALIDATION_ERROR", "IDEMPOTENCY_CONFLICT",
]);

function publicSend<T>(req: FastifyRequest, data: T): { request_id: string; success: true; data: T } {
  return { request_id: String(req.id ?? ""), success: true as const, data };
}

function deny(reply: FastifyReply, status: number, code: string, message: string, details?: unknown): FastifyReply {
  return reply.code(status).send({ request_id: "", error: { code, message, ...(details ? { details } : {}) } });
}

function authedUserId(req: { headers: Record<string, unknown> }): string | null {
  const raw = req.headers["x-user-id"];
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

function realWallet(env: TournamentsEnv): TournamentWallet {
  const post = async (path: string, body: unknown) => {
    if (!env.WALLET_URL) return { ok: false, code: "SERVICE_UNAVAILABLE", message: "wallet is not configured" };
    const res = await fetchWithTimeout(`${env.WALLET_URL.replace(/\/$/, "")}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-service-token": walletServiceToken(env) },
      body: JSON.stringify(body),
    });
    const parsed = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      error?: { code?: string; message?: string };
    };
    if (res.status === 200 && parsed.success) return { ok: true };
    return {
      ok: false,
      code: parsed.error?.code ?? "SERVICE_UNAVAILABLE",
      message: parsed.error?.message ?? `wallet returned ${res.status}`,
    };
  };
  return {
    debit: (input) => post("/internal/wallet/debit", { ...input, referenceType: "bet" }),
    credit: (input) => post("/internal/wallet/credit", { ...input, referenceType: "bet" }),
    lookupDebit: async (key) => {
      if (!env.WALLET_URL) return { found: false };
      const res = await fetchWithTimeout(
        `${env.WALLET_URL.replace(/\/$/, "")}/internal/wallet/idempotency/${encodeURIComponent(key)}`,
        { method: "GET", headers: { "x-service-token": walletServiceToken(env) } },
      );
      if (res.status !== 200) return { found: false };
      const parsed = (await res.json().catch(() => ({}))) as { data?: { found?: boolean } };
      return { found: parsed.data?.found === true };
    },
  };
}

/**
 * Responsible-gaming and balance lookups.
 *
 * Fails open on reachability, as in rewards: an outage must not become a way to
 * take entry fees. Entry fees are bounded by ENTRY_FEE_CAP and the player's
 * balance is re-checked by the wallet's own debit, so the compensating controls
 * are the cap and the wallet's balance check rather than this lookup.
 */
function realPlayerState(env: TournamentsEnv): PlayerStateLookup {
  const base = env.RESPONSIBLE_GAMING_URL?.replace(/\/$/, "");
  const wallet = env.WALLET_URL?.replace(/\/$/, "");
  // Identity goes in the x-user-id header the responsible-gaming service reads.
  // This previously called /v1/responsible-gaming/exclusions/<userId> and
  // .../limits/<userId>; neither path exists on that service, which mounts them
  // at /v1/player/*. Every exclusion check was a 404 read as "not excluded", and
  // every loss-window read was null -- which for a paid entry means the route
  // could never admit anyone.
  const asPlayer = (userId: string) => ({
    headers: { "x-user-id": userId, "x-service-token": env.SERVICE_TOKEN },
  });
  const isActive = (e: { startsAt?: string; endsAt?: string | null }, now: number): boolean => {
    const starts = e.startsAt ? Date.parse(e.startsAt) : 0;
    if (Number.isNaN(starts) || starts > now) return false;
    if (e.endsAt === null || e.endsAt === undefined) return true;
    const ends = Date.parse(e.endsAt);
    return Number.isNaN(ends) || ends > now;
  };

  return {
    async exclusionState(userId) {
      if (!base) return "unknown";
      try {
        const res = await fetchWithTimeout(`${base}/v1/player/exclusions`, asPlayer(userId));
        if (res.status === 404) return "not-excluded";
        if (!res.ok) return "unknown";
        const body = (await res.json().catch(() => ({}))) as {
          data?: { items?: Array<{ startsAt?: string; endsAt?: string | null }> };
        };
        if (!body.data || !Array.isArray(body.data.items)) return "unknown";
        const now = Date.now();
        return body.data.items.some((e) => isActive(e, now)) ? "excluded" : "not-excluded";
      } catch {
        return "unknown";
      }
    },
    async lossWindow(userId) {
      if (!base) return null;
      try {
        const res = await fetchWithTimeout(`${base}/v1/player/limits`, asPlayer(userId));
        if (!res.ok) return null;
        const body = (await res.json().catch(() => ({}))) as {
          data?: { limits?: { lossLimit?: string | null } | null; defaults?: { lossLimit?: string }; netLoss?: string };
        };
        if (!body.data) return null;
        const limit = body.data.limits?.lossLimit ?? body.data.defaults?.lossLimit;
        if (limit === null || limit === undefined) return null;
        return { netLoss: body.data.netLoss ?? "0", lossLimit: limit };
      } catch {
        return null;
      }
    },
    async balance(userId) {
      if (!wallet) return "0";
      try {
        const res = await fetchWithTimeout(`${wallet}/internal/wallet/${encodeURIComponent(userId)}`, {
          headers: { "x-service-token": walletServiceToken(env) },
        });
        if (!res.ok) return "0";
        const body = (await res.json().catch(() => ({}))) as { data?: { wallet?: { balance?: string } } };
        return body.data?.wallet?.balance ?? "0";
      } catch {
        return "0";
      }
    },
  };
}

export async function buildTournamentsService(
  opts: BuildTournamentsServiceOptions,
): Promise<FastifyInstance> {
  const env = tournamentsEnvSchema.parse(opts.env);
  const app = Fastify({ logger: { level: env.LOG_LEVEL } });
  const redis = opts.redis ?? new Redis(env.REDIS_URL);
  registerErrorHandler(app as any);

  app.addHook("preHandler", async (req, reply) => {
    const path = req.url.split("?")[0] ?? req.url;
    if (path === "/health" || path === "/ready") return;
    const decision = await checkRateLimit(redis, null, req.ip, env.RATELIMIT_MAX_REQUESTS, env.RATELIMIT_WINDOW_MS, "tournaments");
    if (!decision.allowed) {
      reply.header("retry-after", String(Math.ceil(decision.retryAfterMs / 1000)));
      return reply.code(429).send({ error: { code: "RATE_LIMITED", message: "rate limit exceeded" } });
    }
  });
  await app.register(cors as any, { origin: env.CORS_ORIGIN.split(","), credentials: true });

  const wallet = opts.wallet ?? realWallet(env);
  const playerState = opts.playerState ?? realPlayerState(env);
  const limit = opts.standingsLimit ?? 1_000;
  const serviceAuthed = (req: { headers: Record<string, unknown> }): boolean =>
    serviceTokenOk(req.headers as Record<string, string | string[] | undefined>, env.SERVICE_TOKEN);

  // Bets inside a tournament window feed the standings. Bets outside any live
  // tournament are simply ignored here -- they are ordinary play.
  await opts.bus.subscribe(
    async (envelope) => {
      const p = envelope.payload as {
        userId?: string;
        tournamentId?: string;
        payout?: string;
        bestMultiplier?: string;
      };
      if (!p.userId || !p.tournamentId) return;
      await opts.repo.recordPlay({
        eventId: envelope.id,
        tournamentId: p.tournamentId,
        userId: p.userId,
        winnings: p.payout ?? "0",
        bestMultiplier: p.bestMultiplier ?? "0",
      });
    },
    ["bet.settled" as never],
    { group: "tournament-consumers", consumer: `tournaments-${process.pid}`, blockMs: 5000 } as never,
  );

  app.get("/health", async (_req, reply) => reply.code(200).send({ status: "ok", service: "tournaments" }));

  app.get("/v1/tournaments", async (req, reply) => {
    const q = req.query as { status?: string; limit?: string };
    const status = q.status as TournamentStatus | undefined;
    const known: TournamentStatus[] = ["open", "running", "finished", "settled", "cancelled"];
    if (status && !known.includes(status)) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, `status must be one of ${known.join(", ")}`);
    }
    const take = Math.min(Math.max(Number(q.limit ?? 50) || 50, 1), 200);
    return publicSend(req, { items: await opts.repo.listTournaments({ status, limit: take }) });
  });

  app.get("/v1/tournaments/:code", async (req, reply) => {
    const t = await opts.repo.findByCode((req.params as { code: string }).code);
    if (!t) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "tournament not found");
    return publicSend(req, { tournament: t });
  });

  app.get("/v1/tournaments/:code/standings", async (req, reply) => {
    const t = await opts.repo.findByCode((req.params as { code: string }).code);
    if (!t) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "tournament not found");
    // ranked here so the client never has to re-derive ranks, and so the order
    // it renders is the order the settlement will pay in
    const standings: Standing[] = rank(await opts.repo.standingsFor(t.id, limit));
    return publicSend(req, { tournament: t.code, standings });
  });

  // ---- entering ----
  app.post("/v1/tournaments/:code/enter", async (req, reply) => {
    const userId = authedUserId(req);
    if (!userId) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "authentication required");

    const t = await opts.repo.findByCode((req.params as { code: string }).code);
    if (!t) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "tournament not found");

    const body = (req.body ?? {}) as { fee?: string };
    // A client-supplied fee is never trusted: it is only honoured when it
    // matches the tournament, and the tournament's own fee is used otherwise.
    // Accepting an arbitrary fee would let a caller enter a paid tournament for
    // free by sending "0".
    const requested = body.fee;
    const fee = t.entryFee;
    if (requested !== undefined) {
      const parsed = checkMoney(requested);
      if (!parsed.ok) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "fee is not a valid money string");
      if (!toDecimal(parsed.value!).eq(toDecimal(t.entryFee))) {
        return deny(reply, 409, ERROR_CODES.VALIDATION_ERROR, "fee does not match the tournament entry fee");
      }
    }

    const [exclusion, loss, balance] = await Promise.all([
      playerState.exclusionState(userId),
      playerState.lossWindow(userId),
      playerState.balance(userId),
    ]);

    // A paid entry debits a fee, so it depends on protection answers and an
    // unanswered question is not permission. This matters far more here than in
    // rewards: a tournament entry is a bet, whereas a badge costs nothing. The
    // free-entry case is the same shape, so the rule is applied to any entry
    // rather than only to the paid ones.
    if (exclusion === "unknown") {
      req.log.error({ userId, tournament: t.code }, "refusing entry: exclusion state unknown");
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "responsible gaming state unavailable");
    }
    if (loss === null) {
      req.log.error({ userId, tournament: t.code }, "refusing entry: loss window unknown");
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "responsible gaming state unavailable");
    }

    // The capacity figure is advisory here: tryReserveEntry re-checks capacity
    // under a row lock, which is the check that actually has to be right. This
    // one only avoids taking a player's money into an obviously full tournament.
    const outcome = evaluateEntry({
      tournament: t,
      alreadyEntered: false,
      currentEntries: (await opts.repo.standingsFor(t.id, limit)).length,
      fee,
      env: { entryFeeCap: env.ENTRY_FEE_CAP, maxEntries: env.MAX_ENTRIES },
      excluded: exclusion === "excluded",
      lossLimit: loss.lossLimit,
      netLossInWindow: loss.netLoss,
      balance,
    });
    if (outcome.action === "reject") return deny(reply, 422, outcome.code, outcome.message);
    if (outcome.action === "skip") return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, outcome.reason);

    // The slot is taken first, under a lock, so the capacity check and the pool
    // growth are consistent. Money is only taken once there is an entry to pay
    // for. If the wallet answer is lost, the idempotency key is queried before
    // anything is released or refunded: guessing here would either mint funds
    // or sell a free seat.
    const reserved = await opts.repo.tryReserveEntry(t.id, userId, fee);
    if (!reserved.ok) return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, reserved.reason);

    const release = () => opts.repo.releaseEntry({
      tournamentId: t.id,
      userId,
      entryId: reserved.entryId,
      stake: fee,
    });
    const debitKey = `tournament-entry:${t.code}:${userId}`;

    /**
     * Resolve a lost/generic wallet answer. Only a confirmed ledger entry lets
     * the reservation stand; without one the seat goes back to the pool and no
     * compensating credit is issued (there is nothing to compensate).
     */
    const debitCommitted = async (reason: string): Promise<boolean> => {
      try {
        const { found } = await wallet.lookupDebit(debitKey);
        if (found) {
          // The debit did commit, so the player has paid for this reserved seat.
          req.log.warn({ tournament: t.code, reason }, "entry fee debit confirmed by lookup");
          return true;
        }
        req.log.error({ tournament: t.code, reason }, "entry fee debit not found by lookup");
      } catch (err) {
        // Cannot prove payment: fail closed rather than issuing an unbacked
        // credit or leaving a seat funded by other entrants.
        req.log.error({ err, tournament: t.code, reason }, "entry fee debit lookup failed");
      }
      await release();
      return false;
    };

    let paid: Awaited<ReturnType<TournamentWallet["debit"]>>;
    try {
      paid = await wallet.debit({
        userId,
        amount: fee,
        type: "bet",
        idempotencyKey: debitKey,
      });
    } catch (err) {
      req.log.error({ err, tournament: t.code }, "entry fee debit threw");
      if (!(await debitCommitted("transport error"))) {
        return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "entry fee could not be taken");
      }
      paid = { ok: true };
    }

    if (!paid.ok) {
      req.log.error({ tournament: t.code, code: paid.code }, "entry fee debit failed");
      // A definite refusal moved no money: release the seat and issue no refund.
      if (paid.code && DEFINITE_WALLET_REFUSALS.has(paid.code)) {
        await release();
        return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "entry fee could not be taken");
      }
      if (!(await debitCommitted(`wallet error ${paid.code ?? "unknown"}`))) {
        return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "entry fee could not be taken");
      }
    }

    await opts.publish?.("tournament.entered", { userId, tournamentCode: t.code, fee });

    return publicSend(req, {
      entered: true,
      tournament: t.code,
      entryId: reserved.entryId,
      fee: outcome.fee,
      prizePool: outcome.pool,
      entries: reserved.entries,
    });
  });

  // ---- settlement ----
  //
  // Internal, because settling pays real money and only the platform's own
  // scheduler should trigger it.
  app.post("/internal/tournaments/:code/settle", async (req, reply) => {
    if (!serviceAuthed(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");

    const t = await opts.repo.findByCode((req.params as { code: string }).code);
    if (!t) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "tournament not found");
    if (await opts.repo.isSettled(t.id)) {
      // 200 with replayed: the caller asked for an outcome the platform already
      // reached, and re-running must not pay a second time
      return publicSend(req, { settled: true, replayed: true, payouts: [], failures: [] });
    }

    const result = settle({
      tournament: t,
      standings: await opts.repo.standingsFor(t.id, limit),
      env: { prizeToStakeMinimum: env.PRIZE_TO_STAKE_MINIMUM },
    });
    if (result.action === "reject") return deny(reply, 422, result.code, result.message);
    if (result.action === "skip") return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, result.reason);

    const failures: Array<{ userId: string; code?: string; message?: string }> = [];
    for (const payout of result.payouts) {
      // Each payout carries a reference derived from the tournament and the
      // player, so a retry of a partially failed settlement pays the missing
      // rows and replays the paid ones instead of doubling them.
      const paid = await wallet.credit({
        userId: payout.userId,
        amount: payout.amount,
        type: "payout",
        idempotencyKey: prizeReference(t.code, payout.userId),
      });
      if (!paid.ok) {
        // one failed payer must not strand the rest of the pool
        failures.push({ userId: payout.userId, code: paid.code, message: paid.message });
        req.log.error({ tournament: t.code, userId: payout.userId, code: paid.code }, "prize payout failed");
      }
    }

    const paid = result.payouts.filter(
      (p) => !failures.some((f) => f.userId === p.userId),
    ).reduce((acc, p) => acc.plus(toDecimal(p.amount)), toDecimal(0));

    if (failures.length > 0) {
      // deliberately NOT marked settled: the tournament stays settleable so a
      // retry can collect the outstanding rows
      return publicSend(req, {
        settled: false,
        replayed: false,
        distributed: toMoney(paid),
        failures,
        outstanding: result.payouts.length - failures.length,
        retryable: true,
      });
    }

    /**
     * `markSettled` is the atomic claim -- conditional on `status <> 'settled'` -- and it
     * reports whether *this* request was the one that made the transition.
     *
     * The `isSettled` guard at the top of the route is a stale pre-read, so two
     * concurrent settles both get past it. The payouts are safe either way because each
     * carries a prize reference derived from the tournament and the player, so the wallet
     * replays them rather than paying twice; but publishing unconditionally announced the
     * same settlement twice. The boolean was already being returned and ignored.
     *
     * So the loser settles nothing, pays nothing new, and says nothing.
     */
    const claimed = await opts.repo.markSettled(t.id);
    if (!claimed) {
      return publicSend(req, {
        settled: true,
        replayed: true,
        distributed: toMoney(paid),
        failures,
        outstanding: 0,
      });
    }
    await opts.publish?.("tournament.settled", {
      tournamentCode: t.code,
      distributed: result.distributed,
      undistributed: result.undistributed,
    });

    return publicSend(req, {
      settled: claimed,
      replayed: !claimed,
      distributed: result.distributed,
      undistributed: result.undistributed,
      payouts: result.payouts,
      failures,
    });
  });

  // Creating a tournament is how an operator makes money contingent on play, so
  // it is service-token only. A public create would let anyone mint a tournament
  // with a prize pool the platform has not agreed to fund.
  app.post("/internal/tournaments", async (req, reply) => {
    if (!serviceAuthed(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const code = typeof body.code === "string" ? body.code : "";
    const name = typeof body.name === "string" ? body.name : "";
    if (!/^[a-z0-9-]{3,64}$/.test(code)) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "code must be 3-64 chars of a-z, 0-9 and -");
    }
    if (name.length < 3 || name.length > 128) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "name must be 3-128 characters");
    }
    // allowZero: a free tournament is a legitimate thing to run. Validating the
    // fee without it made "0.00000000" a 400, so the deployment's cap was never
    // consulted for exactly the entries an operator uses to switch paid
    // tournaments off.
    const fee = checkMoney(body.entryFee, { allowZero: true });
    if (!fee.ok) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "entryFee must be a money string");
    if (fee.value!.gt(toDecimal(env.ENTRY_FEE_CAP))) {
      return deny(reply, 422, "ENTRY_FEE_ABOVE_CAP", `entry fee exceeds the cap of ${env.ENTRY_FEE_CAP}`);
    }
    if (toDecimal(env.ENTRY_FEE_CAP).isZero()) {
      return deny(reply, 422, "MONETARY_TOURNAMENTS_DISABLED", "paid entries are disabled on this deployment");
    }
    const startsAt = typeof body.startsAt === "string" ? body.startsAt : "";
    const endsAt = typeof body.endsAt === "string" ? body.endsAt : "";
    if (!startsAt || !endsAt || Number.isNaN(Date.parse(startsAt)) || Number.isNaN(Date.parse(endsAt))) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "startsAt and endsAt must be ISO timestamps");
    }
    if (Date.parse(endsAt) <= Date.parse(startsAt)) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "endsAt must be after startsAt");
    }
    const ladder = Array.isArray(body.payoutLadder) ? body.payoutLadder.map(String) : [];
    if (ladder.length === 0 || ladder.length > 100) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "payoutLadder must hold 1-100 shares");
    }
    for (const share of ladder) {
      if (!checkMoney(share).ok) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "payoutLadder shares must be money strings");
      }
      if (toDecimal(share).lt(0)) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "payoutLadder shares cannot be negative");
      }
    }
    const maxEntries = Number(body.maxEntries ?? 500);
    if (!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > env.MAX_ENTRIES) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, `maxEntries must be 1-${env.MAX_ENTRIES}`);
    }
    if (await opts.repo.findByCode(code)) {
      return deny(reply, 409, ERROR_CODES.DUPLICATE, "a tournament with that code exists");
    }

    const created = await opts.repo.createTournament({
      code,
      name,
      entryFee: fee.value!.toFixed(8),
      maxEntries,
      payoutLadder: ladder,
      startsAt: new Date(startsAt).toISOString(),
      endsAt: new Date(endsAt).toISOString(),
      status: "open",
    });
    return reply.code(201).send(publicSend(req, { tournament: created }));
  });

  return app;
}

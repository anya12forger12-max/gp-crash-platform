import { randomUUID } from "node:crypto";
import { toMoney, toDecimal, monoidUlid, type InternalEventType } from "@gp/shared-types";
import { computeCrashPoint, crashToMoney, multiplierAtElapsedMs } from "@gp/shared-types";
import type { Redis } from "ioredis";
import type { GameRepository } from "./repo.js";
import type { Money } from "@gp/shared-types";
import type { WalletClient } from "./wallet.js";

export type PublishEvent = (type: InternalEventType, payload: Record<string, unknown>) => Promise<unknown>;

/** High-frequency, non-durable pub/sub publish (round.tick). */
export type PublishChannel = (channel: string, payload: Record<string, unknown>) => Promise<void>;

export interface RoundEngineConfig {
  gameCode: string;
  bettingWindowMs: number;
  tickIntervalMs: number;
  houseEdge: number;
  minBet: Money;
  maxBet: Money;
  maxPayout: Money;
  /** interval between consecutive rounds (after settle, before next waiting) */
  gapMs: number;
}

export interface LiveRound {
  roundId: string;
  game: string;
  status: "waiting" | "running" | "crashed" | "settled";
  roundNumber: string;
  serverSeedHash: string;
  startsAt: string | null;
  startedAt: string | null;
  crashPoint: Money;
  multiplier: Money | null;
}

export interface EngineDeps {
  repo: GameRepository;
  redis: Redis;
  config: RoundEngineConfig;
  wallet: WalletClient;
  publish: PublishEvent;
  /** Optional pub/sub channel publish; round.tick requires it to reach realtime. */
  publishChannel?: PublishChannel;
  /**
   * Redis key holding the live round. Production keeps the shared key from the
   * spec; integration fixtures may inject a unique key so serial test files
   * cannot overwrite one another's WAITING/RUNNING state.
   */
  roundCurrentKey?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (msg: string) => void;
}

const ROUND_CURRENT_KEY = "round:current:crash";
const ROUND_BETS_KEY = (roundId: string) => `round:${roundId}:bets`;
const ROUND_EXPOSURE_KEY = (roundId: string) => `round:${roundId}:exposure`;
const LEADER_LOCK_KEY = "lock:round-leader";
const LEADER_LOCK_TTL_SECONDS = 30;
const LEADER_LOCK_RENEW_INTERVAL_MS = 10_000;

/**
 * Renew only while the value we acquired is still stored. A GET followed by a
 * SET from Node could hand a lock that expired between the two commands back to
 * its old owner, and would extend a lock another replica had already taken.
 */
const LEADER_LOCK_RENEW = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('expire', KEYS[1], ARGV[2])
end
return 0
`;

/** Release only our own lock; a stale leader must never delete a new owner's key. */
const LEADER_LOCK_RELEASE = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
end
return 0
`;

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** In-memory bet snapshot kept so the tick loop can auto-cashout without a DB hit. */
export interface LiveBet {
  betId: string;
  userId: string;
  amount: Money;
  autoCashout: Money | null;
  status: "placed" | "cashed_out" | "lost" | "cancelled";
}

/**
 * Crash round engine (single leader; Redis lock `lock:round-leader`).
 *
 * The leader owns the full round lifecycle: create round + seed commitment,
 * wait the betting window, tick out the multiplier, auto-cashout bets, crash
 * when the multiplier crosses the pre-computed crash point, then settle.
 * Followers serve reads and (via HTTP) bet placement/cashout from the shared
 * Redis hash + Postgres state, so only one instance ever advances rounds.
 */
export class CrashRoundEngine {
  private readonly repo: GameRepository;
  private readonly redis: Redis;
  private readonly config: RoundEngineConfig;
  private readonly wallet: WalletClient;
  private readonly publish: PublishEvent;
  private readonly publishChannel: PublishChannel | null;
  private readonly roundCurrentKey: string;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly log: (msg: string) => void;

  private stopped = false;
  private leader = false;
  private current: LiveRound | null = null;
  private leaderLockValue: string | null = null;
  /** Short-TTL snapshot for the public current-round poll; see readCurrentRoundCached. */
  private currentCache: { at: number; value: LiveRound | null } | null = null;

  constructor(deps: EngineDeps) {
    this.repo = deps.repo;
    this.redis = deps.redis;
    this.config = deps.config;
    this.wallet = deps.wallet;
    this.publish = deps.publish;
    this.publishChannel = deps.publishChannel ?? null;
    this.roundCurrentKey = deps.roundCurrentKey ?? ROUND_CURRENT_KEY;
    this.now = deps.now ?? (() => Date.now());
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.log = deps.log ?? ((msg) => console.log(`[game] ${msg}`));
  }

  get currentRound(): LiveRound | null {
    return this.current;
  }

  get isLeader(): boolean {
    return this.leader;
  }

  /** Swap engine-relevant config live (fed by config.updated events). */
  updateConfig(cfg: RoundEngineConfig): void {
    this.config.bettingWindowMs = cfg.bettingWindowMs;
    this.config.tickIntervalMs = cfg.tickIntervalMs;
    this.config.houseEdge = cfg.houseEdge;
    this.config.minBet = cfg.minBet;
    this.config.maxBet = cfg.maxBet;
    this.config.maxPayout = cfg.maxPayout;
    this.config.gapMs = cfg.gapMs;
    this.log(
      `config updated: bettingWindowMs=${cfg.bettingWindowMs} tickIntervalMs=${cfg.tickIntervalMs} houseEdge=${cfg.houseEdge}`,
    );
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.log(`starting crash engine (game=${this.config.gameCode})`);
    // No need to await leadership — the loop re-checks every gap. Return once
    // the loop is scheduled so index.ts can start serving HTTP.
    void this.runLoop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.leader = false;
    if (this.leaderLockValue) {
      await this.redis
        .eval(LEADER_LOCK_RELEASE, 1, LEADER_LOCK_KEY, this.leaderLockValue)
        .catch(() => undefined);
      this.leaderLockValue = null;
    }
  }

  private async runLoop(): Promise<void> {
    while (!this.stopped) {
      try {
        if (!this.awaitLeadership()) {
          await this.sleep(this.config.gapMs);
          continue;
        }
        // A previous leader may have died mid-round. Finish those rounds from
        // the durable rows before opening a new one; an unfinished round whose
        // bets are still `placed` is money held with no outcome.
        await this.reconcileInterruptedRounds();
        await this.runOneRound();
      } catch (err) {
        this.log(`round error: ${err instanceof Error ? err.message : String(err)}`);
        await this.sleep(this.config.gapMs);
      }
    }
  }

  private async awaitLeadership(): Promise<boolean> {
    if (this.leader) return true;
    const value = monoidUlid();
    const ok = await this.redis.set(LEADER_LOCK_KEY, value, "EX", LEADER_LOCK_TTL_SECONDS, "NX");
    if (ok) {
      this.leader = true;
      this.leaderLockValue = value;
      this.log("acquired leader lock");
      // keep the lock alive while rounds advance
      void this.renewLock().catch((err: unknown) => {
        this.leader = false;
        this.leaderLockValue = null;
        this.log(`leader lock renewal failed: ${err instanceof Error ? err.message : String(err)}; stopping renewals`);
      });
    } else {
      this.leader = false;
    }
    return this.leader;
  }

  private async renewLock(): Promise<void> {
    while (this.leader && !this.stopped) {
      await this.sleep(LEADER_LOCK_RENEW_INTERVAL_MS);
      if (!this.leader || !this.leaderLockValue) return;
      try {
        // Atomic check-and-extend: a stale leader cannot revive a lock that
        // expired and was acquired by another replica.
        const renewed = await this.redis.eval(
          LEADER_LOCK_RENEW,
          1,
          LEADER_LOCK_KEY,
          this.leaderLockValue,
          LEADER_LOCK_TTL_SECONDS,
        );
        if (Number(renewed) !== 1) {
          this.leader = false;
          this.leaderLockValue = null;
          this.log("lost leader lock; stopping renewals");
          return;
        }
      } catch (err) {
        this.leader = false;
        this.leaderLockValue = null;
        this.log(`leader lock renewal failed: ${err instanceof Error ? err.message : String(err)}; stopping renewals`);
        return;
      }
    }
  }

  /** One full lifecycle: WAITING -> RUNNING -> CRASHED -> SETTLED. */
  async runOneRound(): Promise<LiveRound> {
    const game = await this.repo.getGameByCode(this.config.gameCode);
    if (!game || !game.enabled) {
      throw new Error(`game '${this.config.gameCode}' missing or disabled`);
    }

    // --- seed ---
    let serverSeed = await this.repo.getActiveServerSeed();
    if (!serverSeed) {
      const seed = randomBytesHex();
      serverSeed = await this.repo.createServerSeed(seed);
      this.log(`created initial server seed ${serverSeed.id}`);
    }
    const nonce = (Number(await this.repo.getLatestRoundNumber(game.id)) + 1).toString();
    const clientSeed = randomBytesHex(); // per-round salt
    const crashPoint = crashToMoney(computeCrashPoint(serverSeed.seed, clientSeed, Number(nonce), this.config.houseEdge));

    // --- wait state ---
    const roundId = randomUUID();
    const startsAt = this.now() + this.config.bettingWindowMs;
    await this.repo.createRound({
      id: roundId,
      gameId: game.id,
      roundNumber: nonce,
      serverSeedId: serverSeed.id,
      seedHash: serverSeed.seedHash,
      clientSeed,
      nonce,
      crashPoint,
    });

    const waiting: LiveRound = {
      roundId,
      game: game.code,
      status: "waiting",
      roundNumber: nonce,
      serverSeedHash: serverSeed.seedHash,
      startsAt: iso(startsAt),
      startedAt: null,
      crashPoint,
      multiplier: null,
    };
    this.current = waiting;

    await this.redis.hset(this.roundCurrentKey, this.liveRoundToHash(waiting));
    await this.publish("round.waiting", {
      roundId,
      game: game.code,
      serverSeedHash: serverSeed.seedHash,
      startsAt: waiting.startsAt,
    });

    await this.sleep(this.config.bettingWindowMs);
    if (this.stopped) return waiting;

    // --- running ---
    const startedAtMs = this.now();
    const startedAt = iso(startedAtMs);
    await this.repo.setRoundStatus(roundId, "running", { startedAt });
    const running: LiveRound = { ...waiting, status: "running", startedAt, multiplier: "1" };
    this.current = running;
    await this.redis.hset(this.roundCurrentKey, this.liveRoundToHash(running));
    await this.publish("round.started", { roundId, startedAt });

    const crashDecimal = toDecimal(crashPoint);
    const round = running;
    while (true) {
      if (this.stopped) return round;
      const elapsedMs = this.now() - startedAtMs;
      const multiplier = multiplierAtElapsedMs(elapsedMs);
      await this.processAutoCashouts(roundId, multiplier);
      const multDecimal = toDecimal(multiplier);
      if (multDecimal.gte(crashDecimal)) break;

      // round.tick is high-frequency and non-durable: pub/sub channel, not a
      // stream. Realtime subscribes on the channel; a stream entry here would
      // never reach clients and would grow an unbounded events:round.tick
      // stream the realtime service never reads.
      if (this.publishChannel) {
        await this.publishChannel("round.tick", { roundId, multiplier, elapsedMs });
      } else {
        await this.publish("round.tick", { roundId, multiplier, elapsedMs });
      }
      const ticked: LiveRound = { ...round, multiplier };
      this.current = ticked;
      await this.redis.hset(this.roundCurrentKey, this.liveRoundToHash(ticked));
      await this.sleep(this.config.tickIntervalMs);
    }

    // --- crashed, then settled ---
    await this.repo.setRoundStatus(roundId, "crashed");
    const settled: LiveRound = { ...round, status: "crashed", multiplier: crashPoint };
    this.current = settled;
    await this.redis.hset(this.roundCurrentKey, this.liveRoundToHash(settled));

    // The same server seed is reused until it is revealed, so a finished round
    // must reveal AND rotate before its result goes out. Publishing the reveal
    // without rotating would let a player derive the next round's crash point
    // from the seed they just learned.
    const reveal = await this.revealRoundSeed({ serverSeedId: serverSeed.id, clientSeed, nonce });
    await this.publish("round.crashed", { roundId, crashPoint, ...(reveal ?? {}) });
    await this.settleBets(roundId, crashPoint);
    // The round is not SETTLED until every bet has been transitioned. Marking it
    // first made a crash between the two writes permanent: on restart nothing
    // looked unfinished, and the placed bets were stranded with the stake held.
    await this.repo.setRoundStatus(roundId, "settled");
    this.log(`round ${roundId} crashed at ${crashPoint} (nonce ${nonce})`);
    await this.sleep(this.config.gapMs);
    return settled;
  }

  /** Mark ALL still-placed bets lost and publish one bet.settled per bet. */
  private async settleBets(roundId: string, crashPoint: Money): Promise<void> {
    // The durable bet rows, not the live hash, are the settlement source. Redis
    // is a cache of the running round: it can be flushed, expire, or never be
    // written by a follower, and a bet that is missing there still owes the
    // player a settlement. The reverse is also true -- a stale `placed` entry
    // can describe a bet already paid by a cash-out whose fan-out failed -- so
    // the conditional DB claim decides who publishes.
    const bets = await this.repo.listRoundBets(roundId);
    for (const bet of bets) {
      if (bet.status !== "placed") continue;
      if (!(await this.repo.claimBetLost(bet.id))) continue;
      await this.markLiveBetLost(roundId, bet.id);
      await this.publish("bet.settled", {
        betId: bet.id,
        userId: bet.userId,
        roundId,
        game: this.config.gameCode,
        amount: bet.amount,
        multiplier: crashPoint,
        payout: "0",
        status: "lost",
      });
    }
    await this.redis.hdel(this.roundCurrentKey, "multiplier");
  }

  /** Update a live snapshot only when one exists; recovery may have no Redis hash. */
  private async markLiveBetLost(roundId: string, betId: string): Promise<void> {
    const raw = await this.redis.hget(ROUND_BETS_KEY(roundId), betId);
    if (!raw) return;
    try {
      const bet = JSON.parse(raw) as LiveBet;
      await this.redis.hset(ROUND_BETS_KEY(roundId), betId, JSON.stringify({ ...bet, status: "lost" }));
    } catch {
      // a corrupt cache entry is not authority over the DB row; drop it so no
      // reader can mistake it for a live bet
      await this.redis.hdel(ROUND_BETS_KEY(roundId), betId);
    }
  }

  /**
   * Finish rounds a previous process left in WAITING/RUNNING/CRASHED.
   *
   * Called once after acquiring leadership, before a new round opens. Every
   * decision comes from durable rows: the Redis round hash is gone after a
   * restart, so a Redis-driven recovery would find nothing to settle.
   *
   * - RUNNING/CRASHED: the crash point is committed in the round row, so all
   *   remaining placed bets lose and are published exactly once via the claim.
   * - WAITING: no game ran, so the stake is refunded and the bet cancelled.
   * - CASHOUT rows: the wallet credit may never have happened if the process
   *   died between claiming and paying. Replaying the stable idempotency key
   *   repairs that without paying twice.
   *
   * A round is closed only when every one of its bets reached a final state. A
   * wallet that is still down leaves it unfinished; the next loop (or the next
   * leader) retries rather than silently abandoning the money.
   */
  async reconcileInterruptedRounds(): Promise<boolean> {
    const game = await this.repo.getGameByCode(this.config.gameCode);
    if (!game) return true;
    const rounds = await this.repo.listUnsettledRounds(game.id);
    let allFinal = true;
    for (const round of rounds) {
      let complete = true;
      for (const bet of await this.repo.listRoundBets(round.id)) {
        if (bet.status === "cashed_out") {
          const paid = await this.wallet.credit({
            userId: bet.userId,
            amount: bet.payout,
            type: "payout",
            idempotencyKey: `cashout:${bet.id}`,
          });
          if (!paid.ok) {
            complete = false;
            this.log(`reconciliation: cash-out ${bet.id} still unpaid (${paid.code ?? "WALLET_ERROR"})`);
          }
          continue;
        }
        if (bet.status !== "placed") continue;
        if (round.status === "waiting") {
          if (!(await this.repo.claimBetCancel(bet.id))) continue;
          const refund = await this.wallet.credit({
            userId: bet.userId,
            amount: bet.amount,
            type: "bet_refund",
            idempotencyKey: `cancel:${bet.id}`,
          });
          if (!refund.ok) {
            await this.repo.releaseBetCancel(bet.id);
            complete = false;
            this.log(`reconciliation: refund for ${bet.id} failed (${refund.code ?? "WALLET_ERROR"})`);
            continue;
          }
          await this.publish("bet.settled", {
            betId: bet.id,
            userId: bet.userId,
            roundId: round.id,
            game: this.config.gameCode,
            amount: bet.amount,
            multiplier: bet.amount,
            payout: "0",
            status: "cancelled",
          });
          continue;
        }
        if (!(await this.repo.claimBetLost(bet.id))) continue;
        await this.publish("bet.settled", {
          betId: bet.id,
          userId: bet.userId,
          roundId: round.id,
          game: this.config.gameCode,
          amount: bet.amount,
          multiplier: round.crashPoint,
          payout: "0",
          status: "lost",
        });
      }
      if (complete) {
        // A recovered running/crashed round is over. Rotate its seed before the
        // next round opens so the reveal that makes this round verifiable cannot
        // foretell the next one. A waiting round was cancelled, never played, and
        // must stay masked.
        if (round.status !== "waiting") {
          await this.revealRoundSeed({
            serverSeedId: round.serverSeedId,
            clientSeed: round.clientSeed,
            nonce: round.nonce,
          });
        }
        await this.redis.del(ROUND_BETS_KEY(round.id));
        await this.repo.setRoundStatus(round.id, "settled");
      } else {
        allFinal = false;
      }
    }
    return allFinal;
  }

  private async processAutoCashouts(roundId: string, multiplier: Money): Promise<void> {
    const bets = await this.redis.hgetall(ROUND_BETS_KEY(roundId));
    const mult2 = toDecimal(multiplier);
    for (const raw of Object.values(bets)) {
      const bet = JSON.parse(raw) as LiveBet;
      if (bet.status !== "placed" || bet.autoCashout === null) continue;
      const requested = toDecimal(bet.autoCashout);
      // The manual cash-out route enforces max_payout, but this path computed
      // its own payout and credited it unchecked. A bet already in flight (or
      // one written by an older build) could therefore pay far beyond the
      // configured exposure limit. Honour the highest target the cap allows
      // instead; placement now rejects over-limit targets at the boundary too.
      const cap = toDecimal(this.config.maxPayout).div(toDecimal(bet.amount));
      const capped = !requested.lt(cap);
      const target = capped ? cap : requested;
      if (!target.gt(1)) continue;
      if (mult2.gte(target)) {
        // Keep the player's original multiplier string when it is within the
        // cap, so normal settlements record exactly what was requested.
        const effective: Money = capped ? toMoney(target) : bet.autoCashout;
        const payout = toMoney(toDecimal(bet.amount).times(toDecimal(effective)));
        await this.autoCashOut(roundId, bet, payout, effective);
      }
    }
  }

  /** Auto-cashout: claim the settlement, credit the wallet, then fan out. */
  private async autoCashOut(roundId: string, bet: LiveBet, payout: Money, multiplier: Money): Promise<void> {
    // Claim before crediting, exactly as the manual route does. Previously the
    // engine credited first and then wrote the DB unconditionally: a concurrent
    // manual cash-out could win the claim while this credit was deduped by the
    // shared idempotency key, after which the engine overwrote the recorded
    // payout and emitted a second bet.settled.
    const claim = await this.repo.claimBetCashout(bet.betId, multiplier, payout);
    if (!claim) return;
    const wm = await this.wallet.credit({
      userId: bet.userId,
      amount: claim.payout,
      type: "payout",
      idempotencyKey: `cashout:${bet.betId}`,
    });
    if (!wm.ok) {
      this.log(`auto-cashout credit failed for bet ${bet.betId}: ${wm.code} ${wm.message ?? ""}`);
      await this.repo.releaseBetCashout(bet.betId, claim.cashoutMultiplier);
      return;
    }
    await this.cashOutBet(roundId, bet, claim.payout, claim.cashoutMultiplier);
  }

  /**
   * Fan out an already-claimed cash-out to live Redis and the event stream.
   *
   * The caller owns the authoritative DB claim and the wallet credit. Writing
   * the bet row again here would let a stale auto-cashout overwrite the payout
   * actually recorded by the request that won the claim.
   */
  async cashOutBet(roundId: string, bet: LiveBet, payout: Money, multiplier: Money): Promise<void> {
    await this.redis.hset(ROUND_BETS_KEY(roundId), bet.betId, JSON.stringify({ ...bet, status: "cashed_out" }));
    await this.publish("bet.settled", {
      betId: bet.betId,
      userId: bet.userId,
      roundId,
      game: this.config.gameCode,
      amount: bet.amount,
      multiplier,
      payout,
      status: "cashed_out",
    });
  }

  // ---------- helpers shared with the HTTP layer ----------

  /**
   * Reveal the seed that decided a terminal round and immediately create its
   * replacement. Both writes happen before the reveal is published, so a client
   * learning this seed cannot use it to predict the next round.
   */
  private async revealRoundSeed(input: {
    serverSeedId: string;
    clientSeed: string;
    nonce: string;
  }): Promise<{ serverSeed: string; clientSeed: string; nonce: number } | null> {
    const seed = await this.repo.getServerSeed(input.serverSeedId);
    if (!seed) {
      this.log(`cannot reveal round seed ${input.serverSeedId}: seed row missing`);
      return null;
    }
    if (!seed.revealed) {
      await this.repo.revealServerSeed(seed.id);
      await this.repo.createServerSeed(randomBytesHex());
      this.log(`revealed server seed ${seed.id} after nonce ${input.nonce} and rotated`);
    }
    return { serverSeed: seed.seed, clientSeed: input.clientSeed, nonce: Number(input.nonce) };
  }

  liveRoundToHash(r: LiveRound): Record<string, string> {
    return {
      roundId: r.roundId,
      game: r.game,
      status: r.status,
      roundNumber: r.roundNumber,
      serverSeedHash: r.serverSeedHash,
      startsAt: r.startsAt ?? "",
      startedAt: r.startedAt ?? "",
      crashPoint: r.crashPoint,
      multiplier: r.multiplier ?? "",
    };
  }

  static liveRoundFromHash(hash: Record<string, string>): LiveRound | null {
    if (!hash.roundId) return null;
    return {
      roundId: hash.roundId,
      game: hash.game ?? "crash",
      status: (hash.status as LiveRound["status"]) ?? "waiting",
      roundNumber: hash.roundNumber ?? "0",
      serverSeedHash: hash.serverSeedHash ?? "",
      startsAt: hash.startsAt || null,
      startedAt: hash.startedAt || null,
      crashPoint: hash.crashPoint ?? "1",
      multiplier: hash.multiplier || null,
    };
  }

  async readCurrentRound(): Promise<LiveRound | null> {
    const hash = await this.redis.hgetall(this.roundCurrentKey);
    return CrashRoundEngine.liveRoundFromHash(hash);
  }

  /**
   * Short-TTL read for the hot `/v1/games/crash/current` poll.
   *
   * The leader rewrites `round:current:crash` on every tick, so a client polling
   * once a second turned every poll into a Redis HGETALL. Within the TTL the
   * cached value is served instead, which coalesces the herd of concurrent polls
   * onto one read. The TTL is deliberately short: this response decides whether
   * a round is still open, so staleness must stay in the hundreds of milliseconds.
   * Bet placement and cashout keep using readCurrentRound(), uncached and exact
   * at the round boundary.
   */
  async readCurrentRoundCached(ttlMs = 250): Promise<LiveRound | null> {
    const now = Date.now();
    if (this.currentCache && now - this.currentCache.at < ttlMs) {
      return this.currentCache.value;
    }
    const value = await this.readCurrentRound();
    this.currentCache = { at: now, value };
    return value;
  }

  async addLiveBet(roundId: string, bet: LiveBet): Promise<void> {
    await this.redis.hset(ROUND_BETS_KEY(roundId), bet.betId, JSON.stringify(bet));
    await this.redis.incrbyfloat(ROUND_EXPOSURE_KEY(roundId), toDecimal(bet.amount).toString());
  }

  async removeLiveBet(roundId: string, betId: string, amount: Money): Promise<void> {
    await this.redis.hdel(ROUND_BETS_KEY(roundId), betId);
    await this.redis.incrbyfloat(ROUND_EXPOSURE_KEY(roundId), toDecimal(amount).times(-1).toString());
  }

  async getRoundExposure(roundId: string): Promise<Money> {
    const raw = await this.redis.get(ROUND_EXPOSURE_KEY(roundId));
    return raw ?? "0";
  }

  async countLiveBets(roundId: string): Promise<number> {
    // HLEN is O(1); the previous shape pulled the whole hash and counted keys
    // in JS, which is wasteful for the per-round bet count on the internal
    // endpoint
    const count = await this.redis.hlen(ROUND_BETS_KEY(roundId));
    return count ?? 0;
  }
}

export { ROUND_CURRENT_KEY, ROUND_BETS_KEY, ROUND_EXPOSURE_KEY, LEADER_LOCK_KEY };

function randomBytesHex(): string {
  return randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
}

export type { RoundRow } from "./repo.js";
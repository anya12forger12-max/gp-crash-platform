import { randomUUID } from "node:crypto";
import {
  toMoney,
  toDecimal,
  monoidUlid,
  assertAviatorPhaseTransition,
  type AviatorState,
  type InternalEventType,
} from "@gp/shared-types";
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
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (msg: string) => void;
}

const ROUND_CURRENT_KEY = "round:current:crash";
const ROUND_BETS_KEY = (roundId: string) => `round:${roundId}:bets`;
const ROUND_EXPOSURE_KEY = (roundId: string) => `round:${roundId}:exposure`;
const LEADER_LOCK_KEY = "lock:round-leader";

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
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly log: (msg: string) => void;

  private stopped = false;
  private leader = false;
  private current: LiveRound | null = null;
  private leaderLockValue: string | null = null;
  /** Recovery runs once per process, only after this instance owns the leader lock. */
  private recovered = false;
  /** Short-TTL snapshot for the public current-round poll; see readCurrentRoundCached. */
  private currentCache: { at: number; value: LiveRound | null } | null = null;

  constructor(deps: EngineDeps) {
    this.repo = deps.repo;
    this.redis = deps.redis;
    this.config = deps.config;
    this.wallet = deps.wallet;
    this.publish = deps.publish;
    this.publishChannel = deps.publishChannel ?? null;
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
    if (this.leaderLockValue) {
      await this.redis.del(LEADER_LOCK_KEY).catch(() => undefined);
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
        // Prompt 3 §14: a new leader must not resume a round another process
        // started. Only the leader may void it, and recovery is attempted once
        // (retried on the next loop tick if it fails rather than silently lost).
        if (!this.recovered) {
          await this.recoverInFlightRound();
          this.recovered = true;
        }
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
    const ok = await this.redis.set(LEADER_LOCK_KEY, value, "EX", 30, "NX");
    if (ok) {
      this.leader = true;
      this.leaderLockValue = value;
      this.log("acquired leader lock");
      // keep the lock alive while rounds advance
      void this.renewLock();
    } else {
      this.leader = false;
    }
    return this.leader;
  }

  private async renewLock(): Promise<void> {
    while (this.leader && !this.stopped) {
      await this.sleep(10000);
      if (this.leaderLockValue) {
        const got = await this.redis.get(LEADER_LOCK_KEY);
        if (got === this.leaderLockValue) {
          await this.redis.set(LEADER_LOCK_KEY, this.leaderLockValue, "EX", 30);
        } else {
          this.leader = false;
          this.leaderLockValue = null;
          return;
        }
      }
    }
  }

  /** One full lifecycle: WAITING -> BETTING -> FLYING -> CRASHED -> SETTLING -> WAITING. */
  async runOneRound(): Promise<LiveRound> {
    let phase: AviatorState = "WAITING";
    /** The guard is local to a round so a restart starts cleanly at WAITING. */
    const advance = (to: AviatorState, roundId: string): void => {
      assertAviatorPhaseTransition(phase, to);
      this.log(`phase ${phase} -> ${to} (${roundId})`);
      phase = to;
    };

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

    // --- wait state (the reference prompt calls this BETTING) ---
    const roundId = randomUUID();
    advance("BETTING", roundId);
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

    await this.redis.hset(ROUND_CURRENT_KEY, this.liveRoundToHash(waiting));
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
    advance("FLYING", roundId);
    await this.repo.setRoundStatus(roundId, "running", { startedAt });
    const running: LiveRound = { ...waiting, status: "running", startedAt, multiplier: "1" };
    this.current = running;
    await this.redis.hset(ROUND_CURRENT_KEY, this.liveRoundToHash(running));
    await this.publish("round.started", { roundId, startedAt });

    const crashDecimal = toDecimal(crashPoint);
    const round = running;
    while (true) {
      if (this.stopped) return round;
      const elapsedMs = this.now() - startedAtMs;
      const multiplier = multiplierAtElapsedMs(elapsedMs);
      await this.processAutoCashouts(roundId, multiplier, crashPoint);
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
      await this.redis.hset(ROUND_CURRENT_KEY, this.liveRoundToHash(ticked));
      await this.sleep(this.config.tickIntervalMs);
    }

    // --- crashed + settled ---
    advance("CRASHED", roundId);
    await this.repo.setRoundStatus(roundId, "crashed");
    advance("SETTLING", roundId);
    await this.repo.setRoundStatus(roundId, "settled");
    const settled: LiveRound = { ...round, status: "crashed", multiplier: crashPoint };
    this.current = settled;
    await this.redis.hset(ROUND_CURRENT_KEY, this.liveRoundToHash(settled));

    await this.publish("round.crashed", { roundId, crashPoint });
    await this.settleBets(roundId, crashPoint);
    // SETTLING is a real audit step, not an alias for CRASHED: every losing bet
    // has been marked lost and every winner credited before this event is emitted.
    await this.publish("round.settled", { roundId, game: game.code });
    advance("WAITING", roundId);
    this.log(`round ${roundId} crashed at ${crashPoint} (nonce ${nonce})`);
    await this.sleep(this.config.gapMs);
    return settled;
  }

  /** Mark ALL still-placed bets lost and publish one bet.settled per bet. */
  private async settleBets(roundId: string, crashPoint: Money): Promise<void> {
    const bets = await this.redis.hgetall(ROUND_BETS_KEY(roundId));
    for (const [betId, raw] of Object.entries(bets)) {
      const bet = JSON.parse(raw) as LiveBet;
      if (bet.status === "placed") {
        // Redis is only a live snapshot; the bet row is authoritative. A manual
        // cash-out can already have moved it to `cashed_out` while this stale
        // `placed` entry survived, so claim the loss conditionally and publish
        // only when this settlement actually performed the transition.
        if (!(await this.repo.claimBetLost(betId))) continue;
        bet.status = "lost";
        await this.redis.hset(ROUND_BETS_KEY(roundId), betId, JSON.stringify(bet));
        await this.publish("bet.settled", {
          betId,
          userId: bet.userId,
          roundId,
          game: this.config.gameCode,
          amount: bet.amount,
          multiplier: crashPoint,
          payout: "0",
          status: "lost",
        });
      }
    }
    await this.redis.hdel(ROUND_CURRENT_KEY, "multiplier");
  }

  private async processAutoCashouts(roundId: string, multiplier: Money, crashPoint: Money): Promise<void> {
    const bets = await this.redis.hgetall(ROUND_BETS_KEY(roundId));
    const mult2 = toDecimal(multiplier);
    const crash2 = toDecimal(crashPoint);
    const maxPayout = toDecimal(this.config.maxPayout);
    for (const raw of Object.values(bets)) {
      const bet = JSON.parse(raw) as LiveBet;
      if (bet.status !== "placed" || bet.autoCashout === null) continue;
      const auto = toDecimal(bet.autoCashout);
      // A tick can overshoot the crash point. Paying an auto-cashout above the
      // final multiplier pays a bet that has already lost.
      if (auto.gte(crash2)) continue;
      if (mult2.gte(auto)) {
        const requestedPayout = toDecimal(bet.amount).times(auto);
        const cappedPayout = requestedPayout.gt(maxPayout) ? maxPayout : requestedPayout;
        const payout = toMoney(cappedPayout);
        // Cap the recorded multiplier too, so the row and the wallet agree.
        const effectiveMultiplier = cappedPayout.eq(maxPayout)
          ? toMoney(maxPayout.div(bet.amount))
          : bet.autoCashout;
        await this.autoCashOut(roundId, bet, payout, effectiveMultiplier);
      }
    }
  }

  /** Auto-cashout: wallet credit first, then record. No double credit vs the manual route (per-bet idempotency key). */
  private async autoCashOut(roundId: string, bet: LiveBet, payout: Money, multiplier: Money): Promise<void> {
    const wm = await this.wallet.credit({
      userId: bet.userId,
      amount: payout,
      type: "payout",
      idempotencyKey: `cashout:${bet.betId}`,
    });
    if (!wm.ok) {
      this.log(`auto-cashout credit failed for bet ${bet.betId}: ${wm.code} ${wm.message ?? ""}`);
      return;
    }
    await this.cashOutBet(roundId, bet, payout, multiplier);
  }

  /**
   * Record a settled cashout (DB + live Redis + event). Callers are responsible
   * for having credited the wallet first — the manual route and the auto-cashout
   * path both use the same `cashout:{betId}` idempotency key, so a retried credit
   * is a no-op and a bet can never be paid twice.
   */
  async cashOutBet(
    roundId: string,
    bet: LiveBet,
    payout: Money,
    multiplier: Money,
    alreadyClaimed = false,
  ): Promise<void> {
    if (!alreadyClaimed) {
      // Only the request that atomically moves `placed -> cashed_out` may publish.
      // The wallet credit is already idempotent by bet id; the event was not,
      // so a manual/auto race could double-accrue VIP and rewards.
      const claim = await this.repo.claimBetCashout(bet.betId, multiplier, payout, roundId);
      if (!claim) return;
    }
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
    const hash = await this.redis.hgetall(ROUND_CURRENT_KEY);
    return CrashRoundEngine.liveRoundFromHash(hash);
  }

  /**
   * Prompt 3 §14 / §7: recover an in-flight round after an engine restart.
   *
   * The stored status is authoritative. Only `waiting` and `running` are
   * incomplete; a crashed/settled round was already settled by the process that
   * wrote it. Every still-placed stake is refunded with a stable `void:<betId>`
   * idempotency key, so replaying this method cannot refund twice. Bets whose
   * refund fails stay `placed` for reconciliation, and the round is closed with
   * an auditable `round.settled` event marked `voided`.
   */
  async recoverInFlightRound(): Promise<LiveRound | null> {
    const stored = await this.readCurrentRound();
    if (!stored || (stored.status !== "waiting" && stored.status !== "running")) return null;

    const roundId = stored.roundId;
    const bets = await this.redis.hgetall(ROUND_BETS_KEY(roundId));
    for (const [betId, raw] of Object.entries(bets)) {
      const bet = JSON.parse(raw) as LiveBet;
      if (bet.status !== "placed") continue;
      const refund = await this.wallet.credit({
        userId: bet.userId,
        amount: bet.amount,
        type: "bet_refund",
        idempotencyKey: `void:${betId}`,
      });
      if (!refund.ok) {
        // Keep the bet placed: a later reconciliation pass can retry the same key.
        this.log(`void refund failed for bet ${betId}: ${refund.code ?? "UNKNOWN"}`);
        continue;
      }
      await this.repo.setBetCancelled(betId);
      await this.redis.hset(ROUND_BETS_KEY(roundId), betId, JSON.stringify({ ...bet, status: "cancelled" }));
      await this.publish("bet.settled", {
        betId,
        userId: bet.userId,
        roundId,
        game: stored.game,
        amount: bet.amount,
        multiplier: "1",
        payout: bet.amount,
        status: "cancelled",
      });
    }

    await this.repo.setRoundStatus(roundId, "settled");
    const voided: LiveRound = { ...stored, status: "settled", multiplier: "1" };
    await this.redis.hset(ROUND_CURRENT_KEY, this.liveRoundToHash(voided));
    await this.publish("round.settled", { roundId, game: stored.game, voided: true });
    this.log(`voided in-flight round ${roundId} after restart`);
    return voided;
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
import { randomUUID } from "node:crypto";
import {
  toMoney,
  toDecimal,
  monoidUlid,
  assertAviatorPhaseTransition,
  type AviatorState,
  type InternalEventType,
} from "@gp/shared-types";
import { createGameMetrics, type GameMetrics } from "./metrics.js";
import { computeCrashPoint, crashToMoney, multiplierAtElapsedMs } from "@gp/shared-types";
import type { Redis } from "ioredis";
import type { GameRepository, RoundRow, BetRow, BetRollbackRow, BetPanel } from "./repo.js";
import type { Money } from "@gp/shared-types";
import type { WalletClient } from "./wallet.js";
import type { SettlementOutboxItem } from "./settlement-outbox.js";
import { durableSettlementFanOut, settlementEvent } from "./settlement-outbox.js";
import { durableRevealFanOut, type RevealOutboxItem } from "./reveal-outbox.js";

export type PublishEvent = (type: InternalEventType, payload: Record<string, unknown>) => Promise<unknown>;

/** High-frequency, non-durable pub/sub publish (round.tick). */
export type PublishChannel = (channel: string, payload: Record<string, unknown>) => Promise<void>;

/** One auto-bet attempt, routed through the same placement path as a manual bet. */
export interface AutoBetPlacement {
  userId: string;
  roundId: string;
  panel: BetPanel;
  amount: Money;
  autoCashout: Money | null;
  idempotencyKey: string;
}

export type AutoBetPlacer = (input: AutoBetPlacement) => Promise<{ ok: boolean; insufficientFunds?: boolean }>;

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
  /** Shared metrics registry; tests may inject one and assert deltas. */
  metrics?: GameMetrics;
}

const ROUND_CURRENT_KEY = "round:current:crash";
const ROUND_BETS_KEY = (roundId: string) => `round:${roundId}:bets`;
const ROUND_EXPOSURE_KEY = (roundId: string) => `round:${roundId}:exposure`;
const LEADER_LOCK_KEY = "lock:round-leader";

/**
 * A cancellation returns the stake and pays nothing. Publishing the staked
 * amount as `multiplier` made History and feeds report a fabricated win rate;
 * "1" is the neutral identity multiplier for a refund.
 */
export const CANCELLED_MULTIPLIER: Money = "1";

/**
 * HSETNX makes the live-bet fan-out idempotent: a replay of a placement can
 * repair a missing Redis entry but can never add the stake to exposure twice.
 * The increment is in the same Lua script so a concurrent cancel cannot slip
 * between the hash write and the exposure update.
 */
const ADD_LIVE_BET_SCRIPT = `
if redis.call('HSETNX', KEYS[1], ARGV[1], ARGV[2]) == 1 then
  return redis.call('INCRBYFLOAT', KEYS[2], ARGV[3])
end
return 0`;

/** Compare-and-set lease renewal/release: never touch a lock owned by someone else. */
const RENEW_LOCK_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return 0`;
const RELEASE_LOCK_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;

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
  private readonly metrics: GameMetrics;

  private stopped = false;
  private leader = false;
  /** Recovery runs once per process, only after this instance owns the leader lock. */
  private recovered = false;
  /**
   * Once this process has owned the lease, every round write is fenced on it.
   * A lost lease stays fenced: "we never led" (direct unit calls / followers)
   * must not be confused with "we led and then lost it" (fail closed).
   */
  private leaderFenced = false;
  private lockGeneration = 0;
  private current: LiveRound | null = null;
  private leaderLockValue: string | null = null;
  /** Short-TTL snapshot for the public current-round poll; see readCurrentRoundCached. */
  private currentCache: { at: number; value: LiveRound | null } | null = null;
  /** Installed by the HTTP layer so placement always reuses its money path. */
  private autoBetPlacer: AutoBetPlacer | null = null;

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
    this.metrics = deps.metrics ?? createGameMetrics();
  }

  /** Every durable status write passes here so the candidate alerts see the transition. */
  private async transition(roundId: string, status: "waiting" | "running" | "crashed" | "settled", extra: Record<string, unknown>): Promise<void> {
    await this.repo.setRoundStatus(roundId, status, extra);
    this.metrics.round(status, this.config.gameCode);
  }

  /** Wire the internal bet-placement path used for auto bets. */
  setAutoBetPlacer(placer: AutoBetPlacer): void {
    this.autoBetPlacer = placer;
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
    const held = this.leaderLockValue;
    this.leader = false;
    this.leaderLockValue = null;
    this.lockGeneration += 1;
    if (held) {
      // A lease may have expired while we were shutting down. Deleting the key
      // unconditionally would release the *new* leader's lock.
      await this.redis
        .eval(RELEASE_LOCK_SCRIPT, 1, LEADER_LOCK_KEY, held)
        .catch(() => undefined);
    }
  }

  private async runLoop(): Promise<void> {
    while (!this.stopped) {
      try {
        if (!(await this.awaitLeadership())) {
          await this.sleep(this.config.gapMs);
          continue;
        }
        // Prompt 3 §14: a new leader must not resume a round another process
        // started. Only the leader may void it, and recovery is attempted once
        // (retried on the next tick if it fails rather than silently lost).
        if (!this.recovered) {
          await this.recoverInFlightRound();
          this.recovered = true;
        }
        // A previous leader may have died mid-round. Finish those rounds from
        // the durable rows before opening a new one; an unfinished round whose
        // bets are still `placed` is money held with no outcome.
        // A failed-window bet has a durable refund record too: retrying it here
        // stops a same-key retry from turning a spent wallet debit into a free bet.
        await this.reconcileBetRefunds();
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
    try {
      const ok = await this.redis.set(LEADER_LOCK_KEY, value, "EX", 30, "NX");
      if (!ok) {
        this.leader = false;
        return false;
      }
    } catch (err) {
      // A Redis outage is not evidence that nobody else is leading.
      this.log(`leader lock acquisition failed: ${err instanceof Error ? err.message : String(err)}`);
      this.leader = false;
      return false;
    }
    this.leader = true;
    this.leaderFenced = true;
    this.leaderLockValue = value;
    this.lockGeneration += 1;
    const generation = this.lockGeneration;
    this.log("acquired leader lock");
    // keep the lock alive while rounds advance
    void this.renewLock(generation).catch((err: unknown) =>
      this.loseLeadership(`leader lock renewal stopped: ${err instanceof Error ? err.message : String(err)}`),
    );
    return true;
  }

  private loseLeadership(reason: string): void {
    this.leader = false;
    this.leaderLockValue = null;
    this.lockGeneration += 1;
    // Keep the stable "lost leader lock" prefix operators alert on while
    // preserving the specific cause (expiry, takeover, Redis failure, fence).
    this.log(`lost leader lock; ${reason}`);
  }

  private async renewLock(generation: number): Promise<void> {
    while (this.leader && !this.stopped) {
      await this.sleep(10000);
      if (generation !== this.lockGeneration || !this.leader || this.stopped) return;
      const held = this.leaderLockValue;
      if (!held) return;
      try {
        const renewed = await this.redis.eval(RENEW_LOCK_SCRIPT, 1, LEADER_LOCK_KEY, held, "30000");
        // 0 means the key is gone or belongs to another instance: we no longer
        // own the round lifecycle and must stop touching it immediately.
        if (Number(renewed) !== 1) {
          this.loseLeadership("leader lease expired or was taken over");
          return;
        }
      } catch (err) {
        this.loseLeadership(`leader lock renewal failed: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
    }
  }

  /**
   * Fence a mutation on the leadership lease. `leaderFenced` is false only for
   * a process that has never acquired the lease (unit calls and followers);
   * after a loss it stays true so any further round write fails closed.
   */
  private async assertFencing(): Promise<void> {
    if (!this.leaderFenced) return;
    if (this.stopped || !this.leader || !this.leaderLockValue) {
      throw new Error("round leader lease lost");
    }
    const held = this.leaderLockValue;
    let observed: string | null;
    try {
      observed = await this.redis.get(LEADER_LOCK_KEY);
    } catch (err) {
      this.loseLeadership(`leader lease check failed: ${err instanceof Error ? err.message : String(err)}`);
      throw new Error("round leader lease could not be verified");
    }
    if (observed !== held) {
      this.loseLeadership("round leader lease was taken over");
      throw new Error("round leader lease lost");
    }
  }

  /**
   * HTTP cash-out runs on followers too, so it cannot simply call the private
   * round fence. A former leader must fail *before* it claims the bet and pays
   * the wallet; a process that never led stays unfenced.
   */
  async assertRoundMutationAllowed(): Promise<void> {
    await this.assertFencing();
  }

  /**
   * Fan out a settlement that is already final in Postgres/wallet. A failure in
   * the live hash or the event bus is recorded durably instead of being thrown
   * back over a committed claim, where a retry would be refused anyway.
   */
  private async fanOutSettlement(item: SettlementOutboxItem, updateLive?: () => Promise<void>): Promise<void> {
    try {
      this.metrics.payout(item.payout, item.game || this.config.gameCode);
      if (updateLive) await updateLive();
      await this.publish("bet.settled", settlementEvent(item));
    } catch (err) {
      this.log(`settlement fan-out failed for ${item.betId}: ${err instanceof Error ? err.message : String(err)}`);
      await durableSettlementFanOut(this.redis, item, this.publish, (message) => this.log(message));
    }
  }

  private async writeCurrentRound(round: LiveRound): Promise<void> {
    await this.assertFencing();
    await this.redis.hset(this.roundCurrentKey, this.liveRoundToHash(round));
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

    // Never open a new round after losing the lease: a second instance may
    // already be running one, and two writers to round:current would build two
    // different outcomes against the same seed.
    await this.assertFencing();
    const game = await this.repo.getGameByCode(this.config.gameCode);
    if (!game || !game.enabled) {
      throw new Error(`game '${this.config.gameCode}' missing or disabled`);
    }

    // --- seed ---
    // A brand-new server seed per round: its hash is committed in
    // round.waiting, and the plaintext is disclosed only after this round's
    // crash and settlement. Reusing a seed across rounds would let one reveal
    // predict an opponent's still-open bet.
    const serverSeed = await this.repo.createServerSeed(randomBytesHex());
    this.log(`created server seed ${serverSeed.id} for the next round`);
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
    this.metrics.round("waiting", game.code);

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

    await this.writeCurrentRound(waiting);
    await this.assertFencing();
    await this.publish("round.waiting", {
      roundId,
      game: game.code,
      serverSeedHash: serverSeed.seedHash,
      startsAt: waiting.startsAt,
    });

    // The only moment auto bets may enter: the round is durably WAITING and
    // its seed hash is already published. Every stake still goes through the
    // normal placement path (wallet debit, limits, idempotency, bet insert).
    await this.placeAutoBets(roundId);

    await this.sleep(this.config.bettingWindowMs);
    if (this.stopped) return waiting;

    // --- running ---
    await this.assertFencing();
    const startedAtMs = this.now();
    const startedAt = iso(startedAtMs);
    advance("FLYING", roundId);
    await this.transition(roundId, "running", { startedAt, reason: "betting_window_closed" });
    const running: LiveRound = { ...waiting, status: "running", startedAt, multiplier: "1" };
    this.current = running;
    await this.writeCurrentRound(running);
    await this.assertFencing();
    await this.publish("round.started", { roundId, startedAt });

    const crashDecimal = toDecimal(crashPoint);
    const round = running;
    while (true) {
      if (this.stopped) return round;
      // Check the lease before every tick, not just once per round. A takeover
      // between two 100ms ticks must stop this process from paying cash-outs
      // and publishing multipliers for a round it no longer owns.
      await this.assertFencing();
      const elapsedMs = this.now() - startedAtMs;
      const multiplier = multiplierAtElapsedMs(elapsedMs);
      await this.processAutoCashouts(roundId, multiplier, crashPoint);
      const multDecimal = toDecimal(multiplier);
      if (multDecimal.gte(crashDecimal)) break;

      // round.tick is high-frequency and non-durable: pub/sub channel, not a
      // stream. Realtime subscribes on the channel; a stream entry here would
      // never reach clients and would grow an unbounded events:round.tick
      // stream the realtime service never reads.
      const tickStartedAt = Date.now();
      if (this.publishChannel) {
        await this.publishChannel("round.tick", { roundId, multiplier, elapsedMs });
      } else {
        await this.publish("round.tick", { roundId, multiplier, elapsedMs });
      }
      this.metrics.tickLatencyMs(Date.now() - tickStartedAt, this.config.gameCode);
      const ticked: LiveRound = { ...round, multiplier };
      this.current = ticked;
      await this.writeCurrentRound(ticked);
      await this.sleep(this.config.tickIntervalMs);
    }

    // --- crashed, then settled ---
    await this.assertFencing();
    advance("CRASHED", roundId);
    await this.transition(roundId, "crashed", { reason: "crash_point_reached" });
    const settled: LiveRound = { ...round, status: "crashed", multiplier: crashPoint };
    this.current = settled;
    await this.writeCurrentRound(settled);

    await this.assertFencing();
    // The crash point becomes public here; the seed that decided it stays
    // committed until every bet has reached a final state. No seed, client
    // seed or nonce crosses this boundary -- only the outcome.
    await this.publish("round.crashed", { roundId, crashPoint });
    await this.settleBets(roundId, crashPoint);
    await this.accountAutoSessions(roundId);
    // The round is not SETTLED until every bet has been transitioned. Marking it
    // first made a crash between the two writes permanent: on restart nothing
    // looked unfinished, and the placed bets were stranded with the stake held.
    await this.assertFencing();
    advance("SETTLING", roundId);
    await this.transition(roundId, "settled", { reason: "crash_settled" });
    // Plaintext is disclosed only now: crash happened AND all bets settled.
    await this.revealRoundSeed({
      roundId,
      serverSeedId: serverSeed.id,
      seedHash: serverSeed.seedHash,
      clientSeed,
      nonce,
      crashPoint,
    });
    await this.publish("round.settled", { roundId, game: game.code });
    advance("WAITING", roundId);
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
      // Fence BEFORE the conditional claim: once the row says `lost`, the money
      // is final and a lost lease must not strand the event with no publisher.
      await this.assertFencing();
      if (!(await this.repo.claimBetLost(bet.id))) continue;
      await this.fanOutSettlement(
        {
          betId: bet.id,
          userId: bet.userId,
          roundId,
          amount: bet.amount,
          multiplier: crashPoint,
          payout: "0",
          status: "lost",
          game: this.config.gameCode,
          timestamp: new Date().toISOString(),
        },
        () => this.markLiveBetLost(roundId, bet.id),
      );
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

  /** Recover the pre-claim status from the row's own timeline. */
  private reconciliationStatus(round: RoundRow): "waiting" | "running" | "crashed" {
    if (round.status === "waiting") return "waiting";
    if (round.status === "crashed") return "crashed";
    // A claimed row reports `settling`; started_at/ended_at were not touched by
    // the claim, so they still say whether a game ever ran and crashed.
    if (round.startedAt === null) return "waiting";
    return round.endedAt !== null ? "crashed" : "running";
  }

  /**
   * Finish rounds a previous process left in WAITING/RUNNING/CRASHED.
   *
   * Called once after acquiring leadership, before a new round opens. Every
   * decision comes from durable rows: the Redis round hash is gone after a
   * restart, so a Redis-driven recovery would find nothing to settle.
   *
   * The round is claimed atomically (status -> `settling`, with a short lease)
   * *before* its bets are listed. Bets are then re-listed after the transition,
   * and a second sweep catches any placement that committed just before the
   * claim. The stale current-round hash is cleared first so a reader cannot see
   * a round that is already being closed.
   *
   * - RUNNING/CRASHED: the crash point is committed in the round row, so all
   *   remaining placed bets lose and are published exactly once via the claim.
   * - WAITING: no game ran, so the stake is refunded and the bet cancelled.
   * - CASHOUT rows: the wallet credit may never have happened if the process
   *   died between claiming and paying. Replaying the stable idempotency key
   *   repairs that without paying twice.
   *
   * A round is closed only when every one of its bets reached a final state. A
   * wallet that is still down leaves the claim in place; the next loop (or the
   * next leader, after the lease expires) retries rather than abandoning money.
   */
  async reconcileInterruptedRounds(): Promise<boolean> {
    const game = await this.repo.getGameByCode(this.config.gameCode);
    if (!game) return true;
    const rounds = await this.repo.listUnsettledRounds(game.id);
    let allFinal = true;
    for (const listed of rounds) {
      const claimed = await this.repo.claimRoundForReconciliation(listed.id);
      if (!claimed) {
        // Another live claimant owns this round; it is not done, but it is not
        // ours to touch either.
        allFinal = false;
        continue;
      }
      const status = this.reconciliationStatus(claimed);
      const liveRoundId = await this.redis.hget(this.roundCurrentKey, "roundId");
      if (liveRoundId === claimed.id) {
        await this.redis.del(this.roundCurrentKey);
        this.currentCache = null;
        if (this.current?.roundId === claimed.id) this.current = null;
      }

      let complete = true;
      const attempted = new Set<string>();
      const itemFor = (
        bet: BetRow,
        settlement: SettlementOutboxItem["status"],
        multiplier: Money,
        payout: Money,
      ): SettlementOutboxItem => ({
        betId: bet.id,
        userId: bet.userId,
        roundId: claimed.id,
        game: this.config.gameCode,
        amount: bet.amount,
        multiplier,
        payout,
        status: settlement,
        timestamp: new Date().toISOString(),
      });
      const processBet = async (bet: BetRow): Promise<void> => {
        if (attempted.has(bet.id)) return;
        attempted.add(bet.id);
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
            return;
          }
          // The row is final. Reannounce it: a previous owner may have committed
          // the claim and lost its lease before publishing (or lost the outbox).
          // Consumers dedupe by betId, so at-least-once is the safe contract.
          await this.fanOutSettlement(itemFor(bet, "cashed_out", bet.cashoutMultiplier ?? "1", bet.payout));
          return;
        }
        if (bet.status === "lost" || bet.status === "cancelled") {
          // Same repair for rows already decided by a dead leader.
          await this.fanOutSettlement(
            itemFor(
              bet,
              bet.status,
              bet.status === "lost" ? claimed.crashPoint : CANCELLED_MULTIPLIER,
              "0",
            ),
          );
          return;
        }
        if (bet.status !== "placed") return;
        // Fence before the conditional claim or wallet credit. A lease lost
        // after this point can no longer turn a final settlement into a 500.
        await this.assertFencing();
        if (status === "waiting") {
          if (!(await this.repo.claimBetCancel(bet.id))) return;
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
            return;
          }
          await this.fanOutSettlement(
            itemFor(bet, "cancelled", CANCELLED_MULTIPLIER, "0"),
            () => this.removeLiveBet(claimed.id, bet.id, bet.amount),
          );
          return;
        }
        if (!(await this.repo.claimBetLost(bet.id))) return;
        await this.fanOutSettlement(
          itemFor(bet, "lost", claimed.crashPoint, "0"),
          () => this.markLiveBetLost(claimed.id, bet.id),
        );
      };

      try {
        // Re-list AFTER the claim: the previous code snapshotted bets first, so
        // a placement that landed between the snapshot and the status update
        // was stranded with its stake held and no settlement.
        for (const bet of await this.repo.listRoundBets(claimed.id)) await processBet(bet);
        // Sweep once more for late `placed` rows that became visible after the
        // first read. Insert is now conditional on WAITING, so the claim has
        // already closed the window to genuinely new bets.
        for (const bet of await this.repo.listRoundBets(claimed.id)) {
          if (bet.status === "placed") await processBet(bet);
        }
      } catch (err) {
        complete = false;
        this.log(`reconciliation of ${claimed.id} interrupted: ${err instanceof Error ? err.message : String(err)}`);
      }

      if (complete) {
        // A recovered running/crashed round is over. Rotate its seed before the
        // next round opens so the reveal that makes this round verifiable cannot
        // foretell the next one. A waiting round was cancelled, never played, and
        // must stay masked.
        if (status !== "waiting") {
          await this.accountAutoSessions(claimed.id);
          await this.revealRoundSeed({
            roundId: claimed.id,
            serverSeedId: claimed.serverSeedId,
            seedHash: claimed.seedHash,
            clientSeed: claimed.clientSeed,
            nonce: claimed.nonce,
            crashPoint: claimed.crashPoint,
          });
        }
        await this.assertFencing();
        await this.redis.del(ROUND_BETS_KEY(claimed.id));
        await this.repo.finishRoundClaim(claimed.id);
      } else {
        allFinal = false;
        await this.repo.releaseRoundClaim(claimed.id, status);
      }
    }
    return allFinal;
  }

  /**
   * Retry refunds for bets that were debited but could not be inserted because
   * the round closed. The terminal row is written *before* the wallet credit, so
   * a process that died mid-refund leaves a durable, idempotently retryable
   * intent instead of a held stake with no record of why.
   */
  async reconcileBetRefunds(): Promise<boolean> {
    let allRefunded = true;
    const pending: BetRollbackRow[] = await this.repo.listPendingBetRollbacks(200);
    for (const row of pending) {
      const paid = await this.wallet.credit({
        userId: row.userId,
        amount: row.amount,
        type: "bet_refund",
        idempotencyKey: row.refundKey,
      });
      if (paid.ok) {
        await this.repo.markBetRollbackRefunded(row.idempotencyKey);
      } else {
        allRefunded = false;
        this.log(`bet refund ${row.idempotencyKey} still pending (${paid.code ?? "WALLET_ERROR"})`);
      }
    }
    return allRefunded;
  }

  private async processAutoCashouts(roundId: string, multiplier: Money, crashPoint: Money): Promise<void> {
    const bets = await this.redis.hgetall(ROUND_BETS_KEY(roundId));
    const mult2 = toDecimal(multiplier);
    const crash2 = toDecimal(crashPoint);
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
      // A tick can overshoot the crash point, but only the *effective* target
      // decides whether the bet won. A target above the final crash multiplier
      // was never reached; a target at or below it was reached before the crash.
      if (!target.lte(crash2)) continue;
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
    // The claim and credit are irreversible, so the lease check has to happen
    // before them. A post-commit fence used to throw after the wallet was paid.
    await this.assertFencing();
    const claim = await this.repo.claimBetCashout(bet.betId, multiplier, payout, roundId);
    if (!claim) return;
    const wm = await this.wallet.credit({
      userId: bet.userId,
      amount: claim.payout,
      type: "payout",
      idempotencyKey: `cashout:${bet.betId}`,
    });
    if (!wm.ok) {
      this.log(`auto-cashout credit failed for bet ${bet.betId}: ${wm.code} ${wm.message ?? ""}`);
      // `ok=false` includes timeout, 5xx, unknown and replay conflicts. Only
      // rejections proving no Wallet movement may restore `placed`; otherwise
      // preserve original claim + payout for same-key recovery. Never recompute.
      const noMovementCodes = new Set([
        "VALIDATION_ERROR",
        "UNAUTHORIZED",
        "WALLET_CLOSED",
        "NO_WALLET",
        "INSUFFICIENT_FUNDS",
      ]);
      if (wm.code !== undefined && noMovementCodes.has(wm.code)) {
        await this.repo.releaseBetCashout(bet.betId, claim.cashoutMultiplier, roundId);
      }
      return;
    }
    await this.cashOutBet(roundId, bet, claim.payout, claim.cashoutMultiplier, true);
  }

  /**
   * Fan out an already-claimed cash-out to live Redis and the event stream.
   *
   * The caller owns the authoritative DB claim and the wallet credit. Writing
   * the bet row again here would let a stale auto-cashout overwrite the payout
   * actually recorded by the request that won the claim.
   */
  async cashOutBet(
    roundId: string,
    bet: LiveBet,
    payout: Money,
    multiplier: Money,
    alreadyClaimed = false,
  ): Promise<void> {
    if (!alreadyClaimed) {
      // Bind the claim to this round so a bet left `placed` after a settlement
      // failure cannot be paid at a later round's multiplier. Callers that have
      // already claimed (the manual route / auto-cashout) pass `true` so a retry
      // never races its own conditional update.
      await this.assertRoundMutationAllowed();
      const claim = await this.repo.claimBetCashout(bet.betId, multiplier, payout, roundId);
      if (!claim) return;
      payout = claim.payout;
      multiplier = claim.cashoutMultiplier;
    }
    // Callers fence *before* the DB claim and wallet credit. Rechecking here
    // would let a lease loss after those irreversible writes drop the event;
    // fanOutSettlement records it durably instead.
    await this.fanOutSettlement(
      {
        betId: bet.betId,
        userId: bet.userId,
        roundId,
        game: this.config.gameCode,
        amount: bet.amount,
        multiplier,
        payout,
        status: "cashed_out",
        timestamp: new Date().toISOString(),
      },
      async () => {
        await this.redis.hset(ROUND_BETS_KEY(roundId), bet.betId, JSON.stringify({ ...bet, status: "cashed_out" }));
      },
    );
  }

  /**
   * Place auto bets at a WAITING boundary. A session can claim a round only
   * once, and every placement reuses the HTTP placement path, so wallet debit,
   * min/max checks, idempotency and settlement are never bypassed.
   */
  private async placeAutoBets(roundId: string): Promise<void> {
    if (!this.autoBetPlacer) return;
    for (const session of await this.repo.listActiveAutoSessions()) {
      const claimed = await this.repo.claimAutoSessionRound(session.id, roundId);
      if (!claimed) continue;
      const others = (await this.repo.listAutoSessions(session.userId)).filter(
        (s) => s.id !== session.id && s.status === "active",
      );
      const combined = others.reduce(
        (sum, s) => sum.plus(toDecimal(s.amount)),
        toDecimal(session.amount),
      );
      if (combined.gt(toDecimal(this.config.maxBet))) {
        // The user configured two panels whose combined stake exceeds the cap.
        // Stop this session rather than place an over-limit bet.
        await this.repo.stopAutoSession(session.id, "failed", "combined_stake_cap");
        continue;
      }
      const idempotencyKey = `auto:${session.id}:${roundId}`;
      const result = await this.autoBetPlacer({
        userId: session.userId,
        roundId,
        panel: session.panel,
        amount: session.amount,
        autoCashout: session.autoCashout ?? session.targetMultiplier,
        idempotencyKey,
      });
      if (!result.ok) {
        await this.repo.releaseAutoSessionRound(session.id, roundId);
        if (result.insufficientFunds) {
          // Never invent a wallet credit or a free bet: a failed debit ends the
          // session instead of retrying with money the user does not have.
          await this.repo.stopAutoSession(session.id, "failed", "insufficient_funds");
        }
      }
    }
  }

  /**
   * Fold each auto-bet's *actual* result into its session after settlement.
   * The idempotency key identifies the owning session without a new bet column.
   */
  private async accountAutoSessions(roundId: string): Promise<void> {
    const profits = new Map<string, ReturnType<typeof toDecimal>>();
    for (const bet of await this.repo.listRoundBets(roundId)) {
      // A cancelled bet was refunded in full: it has no profit/loss to fold in.
      if (bet.status === "cancelled") continue;
      const match = /^auto:([0-9a-f-]+):/i.exec(bet.idempotencyKey);
      if (!match) continue;
      const previous = profits.get(match[1]!) ?? toDecimal(0);
      profits.set(match[1]!, previous.plus(toDecimal(bet.payout)).minus(toDecimal(bet.amount)));
    }
    for (const [sessionId, profit] of profits) {
      await this.repo.completeAutoSessionRound(sessionId, roundId, toMoney(profit));
    }
  }

  // ---------- helpers shared with the HTTP layer ----------

  /**
   * Disclose a finished round's seed. Called only after the crash and after
   * every bet has settled. Each round already owns a fresh seed, so revealing
   * this one cannot predict any other round; no rotation is needed here.
   */
  private async revealRoundSeed(input: {
    roundId: string;
    serverSeedId: string;
    seedHash: string;
    clientSeed: string;
    nonce: string;
    crashPoint: Money;
  }): Promise<{ serverSeed: string; clientSeed: string; nonce: number } | null> {
    const seed = await this.repo.getServerSeed(input.serverSeedId);
    if (!seed) {
      this.log(`cannot reveal round seed ${input.serverSeedId}: seed row missing`);
      return null;
    }
    if (!seed.revealed) {
      await this.repo.revealServerSeed(seed.id);
      this.log(`revealed server seed ${seed.id} after nonce ${input.nonce}`);
    }
    const reveal = { serverSeed: seed.seed, clientSeed: input.clientSeed, nonce: Number(input.nonce) };
    // The crash frame intentionally carries only the outcome. This second,
    // post-settlement event is the only place the deciding tuple is published,
    // so a client cannot use it to predict a round that has not crashed. The
    // DB reveal above is irreversible, so record it before publishing: a bus
    // failure must not silently lose the only disclosure frame.
    const outboxItem: RevealOutboxItem = {
      roundId: input.roundId,
      serverSeedId: seed.id,
      serverSeedHash: input.seedHash,
      serverSeed: seed.seed,
      clientSeed: input.clientSeed,
      nonce: input.nonce,
      crashPoint: input.crashPoint,
      timestamp: new Date().toISOString(),
    };
    await durableRevealFanOut(
      this.redis,
      outboxItem,
      (_type, payload) => this.publish("round.revealed", payload),
      (message) => this.log(message),
    );
    return reveal;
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
  /**
   * Prompt 3 §14 / §7: recover an in-flight round after an engine restart.
   *
   * This complements `reconcileInterruptedRounds`: the live hash is used only
   * to identify the round the previous process was advertising; the durable
   * rows decide every bet outcome. Every still-placed stake is refunded with a
   * stable `void:<betId>` idempotency key, so replaying this method cannot
   * refund twice. Bets whose refund fails stay `placed` for reconciliation,
   * and the round is closed with an auditable `round.settled` event.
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
        // Keep the bet placed: the reconciler can retry the same stable key.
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
        timestamp: new Date().toISOString(),
      });
    }

    await this.repo.setRoundStatus(roundId, "settled", { reason: "in_flight_void" });
    const voided: LiveRound = { ...stored, status: "settled", multiplier: "1" };
    await this.redis.hset(this.roundCurrentKey, this.liveRoundToHash(voided));
    await this.publish("round.settled", { roundId, game: stored.game, voided: true });
    this.log(`voided in-flight round ${roundId} after restart`);
    return voided;
  }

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
    // HSETNX + INCRBYFLOAT in one script: a duplicate placement request can no
    // longer double-count exposure while overwriting the original live record.
    await this.redis.eval(
      ADD_LIVE_BET_SCRIPT,
      2,
      ROUND_BETS_KEY(roundId),
      ROUND_EXPOSURE_KEY(roundId),
      bet.betId,
      JSON.stringify(bet),
      toDecimal(bet.amount).toString(),
    );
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
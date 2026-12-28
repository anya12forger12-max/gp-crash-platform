import { randomBytes, randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import { EventEmitter } from "node:events";
import { CrashDatabase } from "./db.js";
import { WalletService } from "./wallet.js";
import {
  computeCrashPoint,
  serverSeedHash,
  sha256Hex,
  multiplierAtElapsedMs,
} from "./fairness.js";
import {
  type GameConfig,
  DEFAULT_CONFIG,
  type AviatorState,
  type RoundRow,
  type BetRow,
  type Money,
  type BetPanel,
  type RoundId,
  type BetId,
  type PlayerId,
  type OperatorId,
  AVIATOR_ERROR_CODES,
  type AviatorError,
} from "./types.js";

/* ========================================================================
   Game engine — the authoritative round state machine.

   Based on the PDFs (Reference Architecture §4, Features §4, Feature
   Backend Design §1).

   States: WAITING → BETTING → FLYING → CRASHED → SETTLING → WAITING

   Key rules:
   - Crash point fixed before BETTING closes; nothing in flight changes it.
   - Server is the only clock; client displays, server decides cash-out timing.
   - Every transition logged to audit and persisted.
   - One engine instance owns a room (single writer per room).
   ======================================================================== */

interface BetState {
  betId: string;
  playerId: PlayerId;
  operatorId: OperatorId;
  panel: BetPanel;
  stake: Money;
  autoCashout?: Money;
  status: BetRow["status"];
}

interface AutoSessionState {
  id: string;
  stake: Money;
  autoCashout?: Money;
  roundsLeft: number;
  stopRules: string;
}

interface RoomState {
  roomId: string;
  operatorId: string;
  state: AviatorState;
  currentRound: RoundId | null;
  crashPoint: string | null;
  crashMult: string | null;
  serverSeed: string | null;
  clientSeed: string | null;
  nonce: number;
  flightStart: number;
  bettingEndsAt: number;
  tickTimer: NodeJS.Timeout | null;
  bets: Map<string, BetState>;
  autoSessions: Map<BetPanel, AutoSessionState>;
}

const MONEY_RE = /^\d+(\.\d{1,8})?$/;

function validationError(message: string): { status: number; error: AviatorError } {
  return {
    status: 422,
    error: { code: AVIATOR_ERROR_CODES.VALIDATION_FAILED, message },
  };
}

function parseMoney(
  value: unknown,
  field: string,
): { raw: Money; dec: Decimal } {
  let raw: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) throw validationError(`invalid ${field}`);
    raw = String(value);
  } else if (typeof value === "string") {
    raw = value.trim();
  } else {
    throw validationError(`invalid ${field}`);
  }
  if (!MONEY_RE.test(raw)) throw validationError(`invalid ${field}`);
  const dec = new Decimal(raw);
  if (!dec.isFinite() || dec.isNegative()) throw validationError(`invalid ${field}`);
  return { raw, dec };
}

function maskUsername(name: string): string {
  if (!name) return "***";
  if (name.length <= 2) return "***";
  return `${name[0]}***${name[name.length - 1]}`;
}

function getStopRule(dec: Decimal): Decimal | undefined {
  if (!dec.isFinite() || dec.isNegative()) return undefined;
  return dec;
}

export class GameEngine extends EventEmitter {
  private db: CrashDatabase;
  private wallet: WalletService;
  private config: GameConfig;

  // In-memory room state: roomId -> room state
  private rooms = new Map<string, RoomState>();
  // Pending round timers, cleared on shutdown so tests and deploys stop clean.
  private timers = new Set<NodeJS.Timeout>();

  constructor(db: CrashDatabase, wallet: WalletService, config: GameConfig = DEFAULT_CONFIG) {
    super();
    this.db = db;
    this.wallet = wallet;
    this.config = config;
    this.setMaxListeners(100);
    this.recoverOpenRounds();
  }

  getConfig(): GameConfig {
    return this.config;
  }

  /** Room states for read-only surfaces (REST history/top wins). */
  getRooms(): Map<string, RoomState> {
    return this.rooms;
  }

  private audit(
    actorType: string,
    action: string,
    entityType: string,
    entityId: string,
    details: unknown,
  ): void {
    try {
      this.db.insertAudit({
        id: randomUUID(),
        actor_type: actorType,
        action,
        entity_type: entityType,
        entity_id: entityId,
        details: JSON.stringify(details),
      });
    } catch {
      /* Audit must never break the game loop. */
    }
  }

  /** Void/refund bets and rounds that were left open by a previous process. */
  private recoverOpenRounds(): void {
    let openRounds: RoundRow[] = [];
    try {
      openRounds = this.db.getOpenRounds();
    } catch {
      return;
    }
    for (const round of openRounds) {
      const bets = this.db.getBetsForRound(round.id) as BetRow[];
      let allRefunded = true;
      for (const bet of bets) {
        if (bet.status !== "placed" && bet.status !== "pending") continue;
        const debit = this.db.getLedgerByTx(`debit:${bet.id}`);
        // A payout may already have landed before the process died. Never
        // refund the stake on top of it: complete or accept the win instead.
        const credit = this.db.getLedgerByTx(`credit:${bet.id}`);
        if (credit) {
          try {
            if (credit.status === "pending") {
              this.wallet.credit({
                txId: `credit:${bet.id}`,
                betId: bet.id,
                operatorId: bet.operator_id,
                playerId: bet.player_id,
                amount: credit.amount,
                currency: bet.currency,
              });
            } else if (credit.status !== "confirmed") {
              throw new Error(`unexpected credit status ${credit.status}`);
            }
          } catch (err) {
            allRefunded = false;
            console.error(`recovery: completing payout failed for bet ${bet.id}:`, err);
            continue;
          }
          this.db.updateBetStatus(bet.id, "won", {
            payout: credit.amount,
            settledAt: new Date().toISOString(),
          });
          continue;
        }
        if (debit && debit.status === "confirmed") {
          try {
            this.wallet.rollback({
              txId: `rollback:${bet.id}`,
              originalTxId: `debit:${bet.id}`,
              operatorId: bet.operator_id,
              playerId: bet.player_id,
              amount: bet.stake,
              currency: bet.currency,
              reason: "ENGINE_RESTART",
            });
          } catch (err) {
            // Keep the round open so a later restart retries the refund
            // instead of voiding the bet and stranding the stake.
            allRefunded = false;
            console.error(`recovery: refund failed for bet ${bet.id}:`, err);
            continue;
          }
        }
        this.db.updateBetStatus(bet.id, "void", { settledAt: new Date().toISOString() });
      }
      if (!allRefunded) continue;
      this.db.updateRoundState(round.id, "WAITING", {
        settledAt: new Date().toISOString(),
      });
      this.audit("engine", "round_recovered", "round", round.id, {
        reason: "engine_restart",
        previousState: round.state,
      });
    }
  }

  /* ---------- Room lifecycle ---------- */

  private roomKey(operatorId: string, roomId: string): string {
    return `${operatorId}\u0000${roomId}`;
  }

  private getRoom(roomId: string, operatorId = "op_default"): RoomState {
    const key = this.roomKey(operatorId, roomId);
    let room = this.rooms.get(key);
    if (!room) {
      room = {
        roomId,
        operatorId,
        state: "WAITING",
        currentRound: null,
        crashPoint: null,
        crashMult: null,
        serverSeed: null,
        clientSeed: null,
        nonce: 0,
        flightStart: 0,
        bettingEndsAt: 0,
        tickTimer: null,
        bets: new Map(),
        autoSessions: new Map(),
      };
      this.rooms.set(key, room);
    }
    return room;
  }

  private emitRouted(
    event: string,
    frame: Record<string, any>,
    route: { operatorId?: string; playerId?: string; roomId?: string },
  ): void {
    this.emit(event, {
      ...frame,
      _roomId: route.roomId,
      _operatorId: route.operatorId,
      _playerId: route.playerId,
    });
  }

  /* ---------- Start a new round ---------- */

  startRound(operatorId: string, roomId: string): RoundRow {
    const room = this.getRoom(roomId, operatorId);

    // Only start if no active round
    if (room.currentRound && room.state !== "WAITING") {
      throw {
        status: 409,
        error: { code: AVIATOR_ERROR_CODES.INTERNAL, message: "Round already in progress" },
      };
    }

    if (!this.db.getOperator(operatorId)) {
      this.db.upsertOperator({
        id: operatorId,
        name: `${operatorId} (play money)`,
        wallet_url: "internal://play-money",
      });
    }

    const roundId = randomUUID();
    // Pre-committed seed chain: the seed for this round was fixed during the
    // PREVIOUS round (its hash was published then), so it cannot be chosen
    // after seeing this round's client seed. The client seed is the previous
    // round's revealed server seed, which nobody can change retroactively.
    const pendingSeedKey = `pending_server_seed:${operatorId}:${roomId}`;
    const serverSeed = this.db.getMeta(pendingSeedKey) ?? randomSeedHex();
    const nextSeed = randomSeedHex();
    this.db.setMeta(pendingSeedKey, nextSeed);
    const previousRoundRow = this.db.getLatestRoundForOperator(roomId, operatorId);
    const clientSeed = previousRoundRow?.server_seed
      ? sha256Hex(previousRoundRow.server_seed)
      : randomSeedHex().slice(0, 16);
    const nonce = Date.now();

    // Crash point is fixed NOW, before betting opens. It stays in engine
    // memory only; the DB stores it at crash time so it can never leak early.
    const crashPoint = computeCrashPoint(
      serverSeed,
      clientSeed,
      nonce,
      this.config.houseEdge,
      this.config.crashMax,
    ).toFixed(2);
    const seedHash = serverSeedHash(serverSeed);
    const nextSeedHash = serverSeedHash(nextSeed);
    const bettingEndsAt = Date.now() + this.config.bettingWindowMs;

    this.db.insertRound({
      id: roundId,
      operatorId,
      roomId,
      serverSeed,
      clientSeed,
      nonce,
      houseEdge: this.config.houseEdge,
      seedHash,
      nextSeedHash,
      bettingEndsAt,
    });

    const previousState = room.state;
    const previousRound = room.currentRound;
    room.state = "BETTING";
    room.operatorId = operatorId;
    room.currentRound = roundId;
    room.crashPoint = crashPoint;
    room.crashMult = null;
    room.serverSeed = serverSeed;
    room.clientSeed = clientSeed;
    room.nonce = nonce;
    room.flightStart = 0;
    room.bettingEndsAt = bettingEndsAt;
    room.bets.clear();
    room.autoSessions.clear();

    this.audit("engine", "round_transition", "round", roundId, {
      from: previousRound ? previousState : "WAITING",
      to: "BETTING",
      roomId,
    });

    const roundRow = this.db.getRound(roundId) as RoundRow;

    this.emitRouted(
      "round:start",
      {
        t: "round_start",
        roundId,
        seedHash,
        nextSeedHash,
        bettingEndsAt,
        bettingWindowMs: this.config.bettingWindowMs,
        clientSeed,
        nonce,
        state: "BETTING",
      },
      { roomId, operatorId },
    );

    this.schedule(() => this.beginFlight(operatorId, roomId), this.config.bettingWindowMs);

    // Auto-bet sessions place their stake through the normal bet path at the
    // start of every betting phase (Feature Backend Design §5).
    this.runAutoSessions(operatorId, roomId, roundId, seedHash);

    return roundRow;
  }

  /** Places one bet per active auto session, then applies stop rules. */
  private runAutoSessions(
    operatorId: OperatorId,
    roomId: string,
    roundId: RoundId,
    _seedHash: string,
  ): void {
    const sessions = this.db.getActiveAutoSessions() as any[];
    for (const s of sessions) {
      if (s.operator_id !== operatorId) continue;
      if (s.room_id && s.room_id !== roomId) continue;
      const player = this.db.getPlayer(operatorId, s.player_id);
      if (!player) {
        this.db.upsertAutoSession({ ...s, status: "stopped" });
        this.emitRouted(
          "auto:stopped",
          { t: "auto_stopped", panel: s.panel, reason: "player_missing" },
          { operatorId, playerId: s.player_id, roomId },
        );
        continue;
      }
      if (player.status !== "active") {
        this.db.upsertAutoSession({ ...s, status: "stopped" });
        this.emitRouted(
          "auto:stopped",
          { t: "auto_stopped", panel: s.panel, reason: "player_blocked" },
          { operatorId, playerId: s.player_id, roomId },
        );
        continue;
      }
      const rules = safeParse(s.stop_rules);
      const balance = new Decimal(
        this.wallet.getBalance(operatorId, s.player_id, player.currency),
      );

      if (rules.balanceBelow !== undefined) {
        const below = new Decimal(String(rules.balanceBelow));
        if (balance.lt(below)) {
          this.db.upsertAutoSession({ ...s, status: "finished" });
          this.emitRouted(
            "auto:stopped",
            { t: "auto_stopped", panel: s.panel, reason: "balance_below" },
            { operatorId, playerId: s.player_id, roomId },
          );
          continue;
        }
      }

      const lossLimitRaw = rules.lossLimit ?? rules.totalLossLimit;
      if (lossLimitRaw !== undefined) {
        const accumulated = new Decimal(String(rules._loss ?? "0"));
        if (accumulated.gte(new Decimal(String(lossLimitRaw)))) {
          this.db.upsertAutoSession({ ...s, status: "finished" });
          this.emitRouted(
            "auto:stopped",
            { t: "auto_stopped", panel: s.panel, reason: "loss_limit" },
            { operatorId, playerId: s.player_id, roomId },
          );
          continue;
        }
      }

      try {
        this.placeBet({
          roundId,
          playerId: s.player_id,
          operatorId,
          panel: s.panel,
          reqId: `auto_${s.id}_${roundId}`,
          stake: s.stake,
          currency: player.currency,
          autoCashout: s.auto_cashout ?? undefined,
          isDemo: operatorId === "demo_op",
        });
      } catch (err: any) {
        const reason =
          err?.error?.code === AVIATOR_ERROR_CODES.INSUFFICIENT_FUNDS
            ? "insufficient_funds"
            : "bet_rejected";
        this.db.upsertAutoSession({ ...s, status: "stopped" });
        this.emitRouted(
          "auto:stopped",
          { t: "auto_stopped", panel: s.panel, reason },
          { operatorId, playerId: s.player_id, roomId },
        );
        continue;
      }

      const roundsLeft = s.rounds_left - 1;
      const finished = roundsLeft <= 0;
      this.db.upsertAutoSession({
        ...s,
        rounds_left: roundsLeft,
        status: finished ? "finished" : "active",
      });
      if (finished) {
        this.emitRouted(
          "auto:stopped",
          { t: "auto_stopped", panel: s.panel, reason: "rounds_complete" },
          { operatorId, playerId: s.player_id, roomId },
        );
      }
    }
  }

  private beginFlight(operatorId: string, roomId: string): void {
    const room = this.getRoom(roomId, operatorId);
    if (room.state !== "BETTING") return;

    room.state = "FLYING";
    room.flightStart = Date.now();
    this.db.updateRoundState(room.currentRound!, "FLYING", {
      flightStart: new Date(room.flightStart).toISOString(),
    });
    this.audit("engine", "round_transition", "round", room.currentRound!, {
      from: "BETTING",
      to: "FLYING",
    });

    this.emitRouted(
      "round:tick",
      {
        t: "betting_closed",
        roundId: room.currentRound,
        flightStart: room.flightStart,
      },
      { roomId, operatorId: room.operatorId },
    );

    this.startTickLoop(operatorId, roomId);
  }

  private startTickLoop(operatorId: string, roomId: string): void {
    const room = this.getRoom(roomId, operatorId);
    room.tickTimer = setInterval(() => this.tick(operatorId, roomId), this.config.tickIntervalMs);
  }

  private tick(operatorId: string, roomId: string): void {
    const room = this.getRoom(roomId, operatorId);
    if (room.state !== "FLYING") {
      this.stopTickLoop(operatorId, roomId);
      return;
    }

    const elapsedMs = Math.max(0, Date.now() - room.flightStart);
    const mult = multiplierAtElapsedMs(elapsedMs);
    const multDec = new Decimal(mult);
    const crashDec = new Decimal(room.crashPoint!);
    const crashed = multDec.gte(crashDec);

    // Never broadcast a multiplier above the crash point; snap the final
    // tick to the crash multiplier when the boundary is crossed.
    const displayed = crashed ? crashDec.toFixed(2) : mult;
    this.emitRouted(
      "round:tick",
      {
        t: "tick",
        roundId: room.currentRound,
        mult: displayed,
        elapsedMs,
      },
      { roomId, operatorId: room.operatorId },
    );

    // Auto cash-outs are evaluated server-side every tick, BEFORE crash
    // settlement. A target <= crash point pays exactly at the target even
    // when a tick jumps past the crash point.
    const active = [...room.bets.entries()];
    for (const [betId, bet] of active) {
      if (bet.status !== "placed" || !bet.autoCashout) continue;
      let targetDec: Decimal;
      try {
        targetDec = new Decimal(bet.autoCashout);
      } catch {
        continue;
      }
      if (targetDec.lte(1)) continue;
      // Target above the crash point loses normally at settlement.
      if (targetDec.gt(crashDec)) continue;
      if (multDec.gte(targetDec)) {
        try {
          this.settleCashout(betId, bet.autoCashout, "auto");
        } catch (err) {
          // A credit failure is retried on the next tick via the same
          // deterministic txId; other errors must not stop the round.
          console.error("auto cash-out failed:", (err as any)?.error ?? err);
        }
      }
    }

    if (crashed) {
      this.crash(operatorId, roomId);
    }
  }

  private crash(operatorId: string, roomId: string): void {
    const room = this.getRoom(roomId, operatorId);
    if (room.state !== "FLYING") return;

    this.stopTickLoop(operatorId, roomId);
    room.state = "CRASHED";
    const crashMult = room.crashPoint!;
    room.crashMult = crashMult;
    const roundId = room.currentRound!;

    this.db.updateRoundState(roundId, "CRASHED", {
      crashMult,
      crashedAt: new Date().toISOString(),
    });
    this.audit("engine", "round_transition", "round", roundId, {
      from: "FLYING",
      to: "CRASHED",
      crashMult,
    });

    // Reveal the seed only now.
    this.emitRouted(
      "round:crash",
      {
        t: "crash",
        roundId,
        mult: crashMult,
        seed: room.serverSeed,
        clientSeed: room.clientSeed,
        nonce: room.nonce,
      },
      { roomId, operatorId: room.operatorId },
    );

    this.schedule(() => this.settleRound(operatorId, roomId), 0);
  }

  private settleRound(operatorId: string, roomId: string): void {
    const room = this.getRoom(roomId, operatorId);
    if (room.state !== "CRASHED") return;

    room.state = "SETTLING";
    const roundId = room.currentRound!;

    // Every remaining open bet loses.
    const bets = this.db.getBetsForRound(roundId) as BetRow[];
    for (const bet of bets) {
      if (bet.status === "placed" || bet.status === "pending") {
        this.db.updateBetStatus(bet.id, "lost", { settledAt: new Date().toISOString() });
        if (bet.status === "placed") this.applyAutoLoss(bet);
      }
    }
    room.bets.clear();

    const settledAt = new Date().toISOString();
    this.db.updateRoundState(roundId, "SETTLING", { settledAt });
    this.audit("engine", "round_transition", "round", roundId, {
      from: "CRASHED",
      to: "SETTLING",
    });

    this.emitRouted(
      "round:settled",
      { t: "round:settled", roundId, crashMult: room.crashMult },
      { roomId, operatorId: room.operatorId },
    );

    // Transition to WAITING and persist it. Keep the just-completed round
    // fields on the room until the next round starts so reconnecting clients
    // can still see the revealed seed and crash multiplier.
    room.state = "WAITING";
    this.db.updateRoundState(roundId, "WAITING");
    this.audit("engine", "round_transition", "round", roundId, {
      from: "SETTLING",
      to: "WAITING",
    });

    // Next round after the configured pause.
    this.schedule(() => {
      if (room.state !== "WAITING") return;
      const operatorId = room.operatorId;
      try {
        this.startRound(operatorId, roomId);
      } catch (err) {
        console.error("failed to start next round:", err);
      }
    }, this.config.pauseBetweenRoundsMs);
  }

  private stopTickLoop(operatorId: string, roomId: string): void {
    const room = this.getRoom(roomId, operatorId);
    if (room.tickTimer) {
      clearInterval(room.tickTimer);
      room.tickTimer = null;
    }
  }

  /** Configured session length in minutes for reality checks, if any. */
  getSessionMinutes(operatorId: string, playerId: string): number | undefined {
    const limits = this.db.getPlayerLimits(operatorId, playerId);
    return limits?.session_minutes ?? undefined;
  }

  /**
   * Provision a player namespace on first sight and give it starter play
   * credits. Existing players are never topped up or modified.
   */
  ensurePlayer(operatorId: string, playerId: string, currency: string, starter: Money = "10000.00"): void {
    if (!this.db.getOperator(operatorId)) {
      // Play-money namespace: this row only satisfies the players FK.
      this.db.upsertOperator({ id: operatorId, name: `${operatorId} (play money)`, wallet_url: "internal://play-money" });
    }
    const existing = this.db.getPlayer(operatorId, playerId);
    if (!existing) {
      this.db.upsertPlayer({ id: playerId, operator_id: operatorId, currency, display_name: playerId });
    }
    this.wallet.ensureBalance(operatorId, playerId, starter, existing?.currency ?? currency);
  }

  /** Demo sessions use the provider-internal play wallet namespace. */
  ensureDemoPlayer(operatorId: string, playerId: string, currency: string): void {
    this.ensurePlayer(operatorId, playerId, currency, "10000.00");
  }

  /**
   * Keep a playable round alive in the internal demo room. Demo sessions use
   * the play-wallet namespace and are excluded from reporting, but they still
   * need a running game loop to bet on.
   */
  ensureDemoRound(roomId: string): void {
    const room = this.getRoom(roomId, "demo_op");
    // An existing round means the normal loop is (or will be) running.
    if (room.currentRound) return;
    this.startRound("demo_op", roomId);
  }

  /* ---------- Betting ---------- */

  placeBet(input: {
    roundId: RoundId;
    playerId: PlayerId;
    operatorId: OperatorId;
    /** Session room; when given, the round must belong to it. */
    roomId?: string;
    panel: BetPanel;
    reqId: string;
    stake: Money;
    currency: string;
    autoCashout?: Money;
    isDemo?: boolean;
  }): { betId: BetId; balance: Money } {
    // ----- Input validation -----
    if (typeof input.reqId !== "string" || input.reqId.trim().length === 0 || input.reqId.length > 128) {
      throw validationError("reqId is required");
    }
    if (typeof input.roundId !== "string" || !input.roundId) {
      throw validationError("roundId is required");
    }
    if (typeof input.playerId !== "string" || !input.playerId) {
      throw validationError("playerId is required");
    }
    if (typeof input.operatorId !== "string" || !input.operatorId) {
      throw validationError("operatorId is required");
    }
    if (input.panel !== 1 && input.panel !== 2) {
      throw validationError("panel must be 1 or 2");
    }
    if (typeof input.currency !== "string" || !/^[A-Za-z]{3,10}$/.test(input.currency)) {
      throw validationError("invalid currency");
    }
    const stake = parseMoney(input.stake, "stake");
    if (stake.dec.lte(0)) throw validationError("stake must be greater than zero");
    let autoCashout: Money | undefined;
    if (input.autoCashout !== undefined && input.autoCashout !== null && input.autoCashout !== "") {
      const target = parseMoney(input.autoCashout, "autoCashout");
      if (target.dec.lte(1)) {
        throw validationError("autoCashout must be greater than 1.00");
      }
      autoCashout = target.raw;
    }

    // Config stake bounds (per bet).
    if (
      stake.dec.lt(new Decimal(this.config.minBet)) ||
      stake.dec.gt(new Decimal(this.config.maxBet))
    ) {
      throw {
        status: 422,
        error: {
          code: AVIATOR_ERROR_CODES.BET_LIMIT_EXCEEDED,
          message: `Stake must be between ${this.config.minBet} and ${this.config.maxBet}`,
        },
      };
    }

    // Idempotency: a repeated reqId returns the original bet/response, even
    // if the round has since closed or the bet was later settled.
    const existing = this.db.getBetByReq(input.operatorId, input.playerId, input.reqId) as BetRow | null;
    if (existing) {
      if (existing.status === "pending") {
        throw {
          status: 409,
          error: { code: AVIATOR_ERROR_CODES.DUPLICATE_REQUEST, message: "Bet request is already pending" },
        };
      }
      if (existing.status === "void") {
        const debit = this.db.getLedgerByTx(`debit:${existing.id}`);
        if (!debit || debit.status === "failed") {
          // The original request was rejected (insufficient funds etc.).
          throw {
            status: 422,
            error: { code: AVIATOR_ERROR_CODES.INSUFFICIENT_FUNDS, message: "Insufficient funds" },
          };
        }
      }
      const balance = this.wallet.getBalance(input.operatorId, input.playerId, existing.currency);
      const existingRound = this.db.getRound(existing.round_id) as RoundRow | null;
      this.emitRouted(
        "bet:accepted",
        {
          t: "bet_ok",
          reqId: input.reqId,
          betId: existing.id,
          panel: existing.panel,
          amount: existing.stake,
          balance,
        },
        {
          operatorId: input.operatorId,
          playerId: input.playerId,
          roomId: existingRound?.room_id,
        },
      );
      return { betId: existing.id, balance };
    }

    const round = this.db.getRound(input.roundId) as RoundRow | null;
    if (!round) {
      throw { status: 404, error: { code: AVIATOR_ERROR_CODES.INTERNAL, message: "Round not found" } };
    }

    // A round belongs to exactly one operator/room. Without this check a
    // player authenticated in namespace A could bet into (and pollute)
    // namespace B's round by passing its public roundId.
    if (round.operator_id !== input.operatorId) {
      throw { status: 403, error: { code: AVIATOR_ERROR_CODES.FORBIDDEN, message: "Round belongs to another operator" } };
    }
    if (input.roomId !== undefined && round.room_id !== input.roomId) {
      throw { status: 403, error: { code: AVIATOR_ERROR_CODES.FORBIDDEN, message: "Round belongs to another room" } };
    }

    const targetRoom = this.rooms.get(this.roomKey(round.operator_id, round.room_id));
    if (!targetRoom || targetRoom.currentRound !== input.roundId) {
      throw { status: 409, error: { code: AVIATOR_ERROR_CODES.INTERNAL, message: "Round not active" } };
    }

    if (targetRoom.state !== "BETTING") {
      throw {
        status: 409,
        error: { code: AVIATOR_ERROR_CODES.NOT_IN_BETTING_PHASE, message: "Betting is closed" },
      };
    }

    // Player protection (Features PDF §Protection): blocks and limits are
    // checked in the bet path before any money moves.
    const player = this.db.getPlayer(input.operatorId, input.playerId);
    if (!player || player.status !== "active") {
      throw {
        status: 403,
        error: { code: AVIATOR_ERROR_CODES.PLAYER_BLOCKED, message: "Player is blocked or self-excluded" },
      };
    }
    if (player.currency !== input.currency) {
      throw validationError("currency does not match player account");
    }

    // Combined stake across both panels for this player in this round.
    let combinedStake = stake.dec;
    for (const b of targetRoom.bets.values()) {
      if (
        b.operatorId === input.operatorId &&
        b.playerId === input.playerId &&
        b.status === "placed"
      ) {
        combinedStake = combinedStake.plus(new Decimal(b.stake));
      }
    }
    if (combinedStake.gt(new Decimal(this.config.maxBet))) {
      throw {
        status: 422,
        error: {
          code: AVIATOR_ERROR_CODES.BET_LIMIT_EXCEEDED,
          message: `Combined stake across panels cannot exceed ${this.config.maxBet}`,
        },
      };
    }

    const limits = this.db.getPlayerLimits(input.operatorId, input.playerId);
    if (
      limits?.max_stake !== null &&
      limits?.max_stake !== undefined &&
      combinedStake.gt(new Decimal(limits.max_stake))
    ) {
      throw {
        status: 422,
        error: {
          code: AVIATOR_ERROR_CODES.BET_LIMIT_EXCEEDED,
          message: `Stake exceeds your limit of ${limits.max_stake}`,
        },
      };
    }

    if (limits?.daily_loss !== null && limits?.daily_loss !== undefined) {
      let net = new Decimal(0);
      for (const b of this.db.getTodaySettledBets(input.operatorId, input.playerId)) {
        net = net.plus(new Decimal(b.stake)).minus(new Decimal(b.payout));
      }
      const loss = Decimal.max(net, 0);
      const openStake = new Decimal(
        this.db.getTodayOpenStake(input.operatorId, input.playerId),
      );
      if (loss.plus(openStake).plus(stake.dec).gt(new Decimal(limits.daily_loss))) {
        throw {
          status: 422,
          error: { code: AVIATOR_ERROR_CODES.BET_LIMIT_EXCEEDED, message: "Daily loss limit reached" },
        };
      }
    }

    // One bet per panel per round.
    const panelTaken = [...targetRoom.bets.values()].some(
      (b) =>
        b.playerId === input.playerId &&
        b.operatorId === input.operatorId &&
        b.panel === input.panel &&
        (b.status === "placed" || b.status === "pending"),
    );
    if (panelTaken) {
      throw {
        status: 409,
        error: { code: AVIATOR_ERROR_CODES.BET_LIMIT_EXCEEDED, message: "Panel already has a bet this round" },
      };
    }

    // Database Design §7: write the bet as `pending` together with the
    // pending debit, then promote both only after the wallet confirms.
    // The bet id exists first so the ledger row can reference it.
    const betId = randomUUID();
    try {
      this.db.insertBet({
        id: betId,
        roundId: input.roundId,
        operatorId: input.operatorId,
        playerId: input.playerId,
        panel: input.panel,
        reqId: input.reqId,
        stake: stake.raw,
        currency: input.currency,
        autoCashout,
        payout: "0.00",
        status: "pending",
        isDemo: input.isDemo ?? false,
      });
    } catch (err: any) {
      // Unique constraint races: translate to a clean protocol error.
      if (String(err?.message ?? "").includes("UNIQUE")) {
        throw {
          status: 409,
          error: { code: AVIATOR_ERROR_CODES.BET_LIMIT_EXCEEDED, message: "Panel already has a bet this round" },
        };
      }
      throw err;
    }

    let balance: Money;
    try {
      balance = this.wallet.debit({
        txId: `debit:${betId}`,
        betId,
        operatorId: input.operatorId,
        playerId: input.playerId,
        amount: stake.raw,
        currency: input.currency,
        roundId: input.roundId,
      }).balance;
    } catch (err) {
      // No money moved: void the pending bet, keep the row for the trail.
      this.db.updateBetStatus(betId, "void", { settledAt: new Date().toISOString() });
      throw err;
    }
    this.db.updateBetStatus(betId, "placed");

    targetRoom.bets.set(betId, {
      betId,
      playerId: input.playerId,
      operatorId: input.operatorId,
      panel: input.panel,
      stake: stake.raw,
      autoCashout,
      status: "placed",
    });

    this.audit("player", "bet_placed", "bet", betId, {
      roundId: input.roundId,
      playerId: input.playerId,
      operatorId: input.operatorId,
      panel: input.panel,
      stake: stake.raw,
      autoCashout,
      isDemo: input.isDemo ?? false,
    });

    this.emitRouted(
      "bet:accepted",
      {
        t: "bet_ok",
        reqId: input.reqId,
        betId,
        panel: input.panel,
        amount: stake.raw,
        balance,
      },
      { operatorId: input.operatorId, playerId: input.playerId, roomId: round.room_id },
    );
    this.emitRouted(
      "balance:update",
      { t: "balance", amount: balance, currency: input.currency },
      { operatorId: input.operatorId, playerId: input.playerId, roomId: round.room_id },
    );
    this.emitRouted(
      "feed",
      {
        t: "feed",
        list: [
          {
            type: "bet",
            username: maskUsername(input.playerId),
            amount: stake.raw,
            time: Date.now(),
          },
        ],
      },
      { roomId: round.room_id, operatorId: input.operatorId },
    );

    return { betId, balance };
  }

  /**
   * Cancel a bet during the betting window (API Design §4 `cancel_bet`).
   * The bet is voided (never deleted) and its stake refunded through a
   * ledger rollback, so the money trail stays append-only.
   */
  cancelBet(input: { betId: BetId; operatorId: OperatorId; playerId: PlayerId; currency: string }): { balance: Money } {
    if (typeof input.betId !== "string" || !input.betId) throw validationError("betId is required");
    const bet = this.db.getBet(input.betId) as BetRow | null;
    if (!bet) {
      throw { status: 404, error: { code: AVIATOR_ERROR_CODES.INTERNAL, message: "Bet not found" } };
    }
    if (bet.player_id !== input.playerId || bet.operator_id !== input.operatorId) {
      throw { status: 403, error: { code: AVIATOR_ERROR_CODES.FORBIDDEN, message: "Not your bet" } };
    }
    if (bet.status === "void") {
      const rollback = this.db.getRollbackForOriginal(`debit:${bet.id}`);
      if (rollback) {
        // Repeated cancel (possibly with a new reqId): idempotent success,
        // the deterministic rollback txId already refunded the stake once.
        return {
          balance: this.wallet.getBalance(bet.operator_id, bet.player_id, bet.currency),
        };
      }
      throw { status: 409, error: { code: AVIATOR_ERROR_CODES.ROUND_CRASHED, message: "Bet already settled" } };
    }
    if (bet.status !== "placed") {
      throw { status: 409, error: { code: AVIATOR_ERROR_CODES.ROUND_CRASHED, message: "Bet already settled" } };
    }

    let targetRoom: RoomState | null = null;
    for (const room of this.rooms.values()) {
      if (room.bets.has(input.betId)) {
        targetRoom = room;
        break;
      }
    }
    if (!targetRoom || targetRoom.state !== "BETTING") {
      throw {
        status: 409,
        error: { code: AVIATOR_ERROR_CODES.NOT_IN_BETTING_PHASE, message: "Betting is closed" },
      };
    }

    const { balance } = this.wallet.rollback({
      txId: `rollback:${input.betId}`,
      originalTxId: `debit:${input.betId}`,
      operatorId: bet.operator_id,
      playerId: bet.player_id,
      amount: bet.stake,
      currency: bet.currency,
      reason: "BET_CANCELLED",
    });

    this.db.updateBetStatus(input.betId, "void", { settledAt: new Date().toISOString() });
    targetRoom.bets.delete(input.betId);
    this.audit("player", "bet_cancelled", "bet", input.betId, {
      playerId: bet.player_id,
      operatorId: bet.operator_id,
    });
    this.emitRouted(
      "balance:update",
      { t: "balance", amount: balance, currency: bet.currency },
      { operatorId: bet.operator_id, playerId: bet.player_id, roomId: targetRoom.roomId },
    );
    return { balance };
  }

  /* ---------- Cash-out ---------- */

  cashout(input: {
    betId: BetId;
    reqId?: string;
    operatorId?: OperatorId;
    playerId?: PlayerId;
  }): { mult: Money; payout: Money; balance: Money } {
    if (typeof input.betId !== "string" || !input.betId) throw validationError("betId is required");
    return this.settleCashout(
      input.betId,
      undefined,
      "manual",
      input.reqId,
      input.operatorId,
      input.playerId,
    );
  }

  /**
   * The one settlement path for manual and auto cash-outs.
   *
   * Ordering rule (PDF: Feature Backend Design §3): a cash-out is valid only
   * if the server received it before the crash instant. The payout uses the
   * server's multiplier at processing time, never a client-supplied value.
   */
  private settleCashout(
    betId: BetId,
    target: Money | undefined,
    kind: "manual" | "auto",
    reqId?: string,
    operatorId?: OperatorId,
    playerId?: PlayerId,
  ): { mult: Money; payout: Money; balance: Money } {
    const bet = this.db.getBet(betId) as BetRow | null;
    if (!bet) {
      throw { status: 404, error: { code: AVIATOR_ERROR_CODES.INTERNAL, message: "Bet not found" } };
    }
    if (
      (operatorId !== undefined && bet.operator_id !== operatorId) ||
      (playerId !== undefined && bet.player_id !== playerId)
    ) {
      throw { status: 403, error: { code: AVIATOR_ERROR_CODES.FORBIDDEN, message: "Not your bet" } };
    }

    // Idempotent per bet: a repeated/double cash-out returns the original
    // payout (and echoes cashout_ok again for socket retries), never credits twice.
    if (bet.status === "won") {
      const result = {
        mult: bet.cashed_mult ?? "1.00",
        payout: bet.payout,
        balance: this.wallet.getBalance(bet.operator_id, bet.player_id, bet.currency),
      };
      let roomId: string | undefined;
      for (const room of this.rooms.values()) {
        if (room.currentRound === bet.round_id) roomId = room.roomId;
      }
      this.emitRouted(
        "cashout:accepted",
        {
          t: "cashout_ok",
          betId,
          mult: result.mult,
          payout: result.payout,
          balance: result.balance,
          reqId,
          panel: bet.panel,
          amount: bet.stake,
        },
        { operatorId: bet.operator_id, playerId: bet.player_id, roomId },
      );
      return result;
    }
    if (bet.status !== "placed") {
      throw { status: 409, error: { code: AVIATOR_ERROR_CODES.ROUND_CRASHED, message: "Bet already settled" } };
    }

    let targetRoom: RoomState | null = null;
    for (const room of this.rooms.values()) {
      if (room.bets.has(betId)) {
        targetRoom = room;
        break;
      }
    }
    if (!targetRoom) {
      throw { status: 409, error: { code: AVIATOR_ERROR_CODES.INTERNAL, message: "Bet not in an active round" } };
    }

    // Crash boundary: only a crashed/settling round kills a cash-out.
    // A cash-out that arrives before flight (BETTING/WAITING) is simply too
    // early: reject it without touching the bet.
    if (targetRoom.state === "CRASHED" || targetRoom.state === "SETTLING") {
      this.db.updateBetStatus(betId, "lost", { settledAt: new Date().toISOString() });
      targetRoom.bets.delete(betId);
      throw { status: 409, error: { code: AVIATOR_ERROR_CODES.ROUND_CRASHED, message: "Round already crashed" } };
    }
    if (targetRoom.state !== "FLYING") {
      throw { status: 409, error: { code: AVIATOR_ERROR_CODES.NOT_IN_BETTING_PHASE, message: "Round is not flying yet" } };
    }

    const elapsedMs = Math.max(0, Date.now() - targetRoom.flightStart);
    const currentMult = new Decimal(multiplierAtElapsedMs(elapsedMs));
    const crashDec = new Decimal(targetRoom.crashPoint!);

    let payMult: Decimal;
    if (kind === "auto") {
      if (!target) throw validationError("auto cash-out target missing");
      const targetDec = new Decimal(target);
      if (targetDec.lte(1)) throw validationError("auto cash-out target must be above 1.00");
      if (targetDec.gt(crashDec)) {
        // Target above the crash point loses normally.
        this.db.updateBetStatus(betId, "lost", { settledAt: new Date().toISOString() });
        targetRoom.bets.delete(betId);
        throw { status: 409, error: { code: AVIATOR_ERROR_CODES.ROUND_CRASHED, message: "Round crashed" } };
      }
      if (currentMult.lt(targetDec)) {
        throw { status: 409, error: { code: AVIATOR_ERROR_CODES.NOT_IN_BETTING_PHASE, message: "Auto cash-out target not reached" } };
      }
      // Pay exactly at the target multiplier, even if this tick jumped past
      // both the target and the crash point.
      payMult = targetDec;
    } else {
      if (currentMult.gte(crashDec)) {
        // Crash happened between receive and processing: the bet loses.
        this.db.updateBetStatus(betId, "lost", { settledAt: new Date().toISOString() });
        targetRoom.bets.delete(betId);
        throw { status: 409, error: { code: AVIATOR_ERROR_CODES.ROUND_CRASHED, message: "Round crashed" } };
      }
      payMult = currentMult;
    }

    const multStr = payMult.toFixed(2);
    const rawPayout = new Decimal(bet.stake).times(multStr);
    const payout = Decimal.min(rawPayout, new Decimal(this.config.maxWin)).toFixed(2);

    // One atomic commit: the payout and the bet status can never diverge
    // (a crash in between would otherwise refund the stake on restart).
    const balance = this.db.db.transaction(() => {
      const credit = this.wallet.credit({
        txId: `credit:${betId}`,
        betId,
        operatorId: bet.operator_id,
        playerId: bet.player_id,
        amount: payout,
        currency: bet.currency,
      });
      this.db.updateBetStatus(betId, "won", {
        cashedMult: multStr,
        payout,
        settledAt: new Date().toISOString(),
      });
      return credit.balance;
    })();

    targetRoom.bets.delete(betId);
    this.audit("player", "cashout_settled", "bet", betId, {
      playerId: bet.player_id,
      operatorId: bet.operator_id,
      kind,
      mult: multStr,
      payout,
      reqId,
    });

    this.emitRouted(
      "cashout:accepted",
      {
        t: "cashout_ok",
        betId,
        mult: multStr,
        payout,
        balance,
        reqId,
        panel: bet.panel,
        amount: bet.stake,
      },
      { operatorId: bet.operator_id, playerId: bet.player_id, roomId: targetRoom.roomId },
    );
    this.emitRouted(
      "balance:update",
      { t: "balance", amount: balance, currency: bet.currency },
      { operatorId: bet.operator_id, playerId: bet.player_id, roomId: targetRoom.roomId },
    );
    this.emitRouted(
      "feed",
      {
        t: "feed",
        list: [
          {
            type: "cashout",
            username: maskUsername(bet.player_id),
            amount: bet.stake,
            multiplier: multStr,
            payout,
            time: Date.now(),
          },
        ],
      },
      { roomId: targetRoom.roomId, operatorId: bet.operator_id },
    );

    this.applyAutoWin(bet, new Decimal(payout), targetRoom.roomId);

    return { mult: multStr, payout, balance };
  }

  /* ---------- Auto-bet session ---------- */

  startAutoSession(input: {
    operatorId: OperatorId;
    playerId: PlayerId;
    roomId?: string;
    panel: BetPanel;
    stake: Money;
    autoCashout?: Money;
    rounds: number;
    stopRules?: string | Record<string, unknown>;
  }): string {
    if (typeof input.operatorId !== "string" || !input.operatorId) {
      throw validationError("operatorId is required");
    }
    if (typeof input.playerId !== "string" || !input.playerId) {
      throw validationError("playerId is required");
    }
    if (input.panel !== 1 && input.panel !== 2) {
      throw validationError("panel must be 1 or 2");
    }
    const stake = parseMoney(input.stake, "stake");
    if (
      stake.dec.lt(new Decimal(this.config.minBet)) ||
      stake.dec.gt(new Decimal(this.config.maxBet))
    ) {
      throw {
        status: 422,
        error: {
          code: AVIATOR_ERROR_CODES.BET_LIMIT_EXCEEDED,
          message: `Stake must be between ${this.config.minBet} and ${this.config.maxBet}`,
        },
      };
    }
    let autoCashout: Money | undefined;
    if (input.autoCashout !== undefined && input.autoCashout !== null && (input.autoCashout as any) !== "") {
      const target = parseMoney(input.autoCashout, "autoCashout");
      if (target.dec.lte(1)) throw validationError("autoCashout must be greater than 1.00");
      autoCashout = target.raw;
    }
    if (
      !Number.isInteger(input.rounds) ||
      input.rounds < 1 ||
      input.rounds > 100000
    ) {
      throw validationError("rounds must be a positive integer");
    }
    const rules = this.validateStopRules(input.stopRules);
    const player = this.db.getPlayer(input.operatorId, input.playerId);
    if (!player || player.status !== "active") {
      throw {
        status: 403,
        error: { code: AVIATOR_ERROR_CODES.PLAYER_BLOCKED, message: "Player is blocked or does not exist" },
      };
    }
    const active = (this.db.getActiveAutoSessions() as any[]).find(
      (s) =>
        s.operator_id === input.operatorId &&
        s.player_id === input.playerId &&
        s.panel === input.panel,
    );
    if (active) {
      throw {
        status: 409,
        error: {
          code: AVIATOR_ERROR_CODES.DUPLICATE_REQUEST,
          message: "An auto-bet session is already active on this panel",
        },
      };
    }
    const id = randomUUID();
    this.db.upsertAutoSession({
      id,
      operator_id: input.operatorId,
      player_id: input.playerId,
      room_id: input.roomId ?? null,
      panel: input.panel,
      stake: stake.raw,
      auto_cashout: autoCashout ?? null,
      rounds_left: input.rounds,
      stop_rules: JSON.stringify(rules),
      status: "active",
      started_at: new Date().toISOString(),
    } as any);
    this.audit("player", "auto_started", "auto_session", id, {
      operatorId: input.operatorId,
      playerId: input.playerId,
      panel: input.panel,
      rounds: input.rounds,
    });
    return id;
  }

  private validateStopRules(raw: string | Record<string, unknown> | undefined): Record<string, unknown> {
    let parsed: unknown = {};
    if (typeof raw === "string") {
      try {
        parsed = JSON.parse(raw || "{}");
      } catch {
        throw validationError("stopRules must be valid JSON");
      }
    } else if (raw !== undefined && raw !== null) {
      parsed = raw;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw validationError("stopRules must be a JSON object");
    }
    const rules = parsed as Record<string, unknown>;
    const moneyKeys = ["balanceBelow", "singleWinAbove", "winAbove", "lossLimit", "totalLossLimit"];
    const out: Record<string, unknown> = { ...rules };
    for (const key of moneyKeys) {
      if (rules[key] === undefined || rules[key] === null || rules[key] === "") {
        delete out[key];
        continue;
      }
      const value = parseMoney(rules[key], key);
      out[key] = value.raw;
    }
    // _loss is internal server-side accounting, never accepted from clients.
    delete out._loss;
    return out;
  }

  stopAutoSession(playerId: PlayerId, panel: BetPanel, operatorId?: OperatorId, reason = "manual_stop"): void {
    if (panel !== 1 && panel !== 2) throw validationError("panel must be 1 or 2");
    const sessions = this.db.getActiveAutoSessions() as any[];
    for (const session of sessions) {
      if (
        session.player_id === playerId &&
        session.panel === panel &&
        (operatorId === undefined || session.operator_id === operatorId)
      ) {
        this.db.upsertAutoSession({ ...session, status: "stopped" });
        this.audit("player", "auto_stopped", "auto_session", session.id, {
          playerId,
          panel,
          reason,
        });
        this.emitRouted(
          "auto:stopped",
          { t: "auto_stopped", panel: session.panel, reason },
          {
            operatorId: session.operator_id,
            playerId: session.player_id,
            roomId: session.room_id ?? undefined,
          },
        );
      }
    }
  }

  /** Stop every active auto-bet session for one player (block/self-exclusion/disconnect). */
  stopAutoSessionsForPlayer(operatorId: OperatorId, playerId: PlayerId, reason = "manual_stop"): void {
    const sessions = this.db.getActiveAutoSessions() as any[];
    for (const session of sessions) {
      if (session.operator_id !== operatorId || session.player_id !== playerId) continue;
      this.db.upsertAutoSession({ ...session, status: "stopped" });
      this.audit("player", "auto_stopped", "auto_session", session.id, {
        playerId,
        panel: session.panel,
        reason,
      });
      this.emitRouted(
        "auto:stopped",
        { t: "auto_stopped", panel: session.panel, reason },
        {
          operatorId: session.operator_id,
          playerId: session.player_id,
          roomId: session.room_id ?? undefined,
        },
      );
    }
  }

  private findAutoSessionForBet(bet: BetRow): any | undefined {
    const suffix = `_${bet.round_id}`;
    if (!bet.req_id.startsWith("auto_") || !bet.req_id.endsWith(suffix)) return undefined;
    const sessionId = bet.req_id.slice("auto_".length, -suffix.length);
    if (!sessionId) return undefined;
    const session = this.db.getAutoSession(sessionId) as any;
    if (!session || session.operator_id !== bet.operator_id || session.player_id !== bet.player_id) {
      return undefined;
    }
    return session;
  }

  private applyAutoWin(bet: BetRow, payout: Decimal, roomId?: string): void {
    const session = this.findAutoSessionForBet(bet);
    if (!session || session.status !== "active") return;
    const rules = safeParse(session.stop_rules);
    const thresholdRaw = rules.singleWinAbove ?? rules.winAbove;
    if (thresholdRaw === undefined) return;
    let threshold: Decimal;
    try {
      threshold = new Decimal(String(thresholdRaw));
    } catch {
      return;
    }
    if (!threshold.isFinite() || payout.lt(threshold)) return;
    this.db.upsertAutoSession({ ...session, status: "finished" });
    this.emitRouted(
      "auto:stopped",
      { t: "auto_stopped", panel: session.panel, reason: "single_win" },
      { operatorId: session.operator_id, playerId: session.player_id, roomId },
    );
  }

  private applyAutoLoss(bet: BetRow): void {
    const session = this.findAutoSessionForBet(bet);
    if (!session || session.status !== "active") return;
    const rules = safeParse(session.stop_rules);
    const limitRaw = rules.lossLimit ?? rules.totalLossLimit;
    if (limitRaw === undefined) return;
    let limit: Decimal;
    try {
      limit = new Decimal(String(limitRaw));
    } catch {
      return;
    }
    if (!limit.isFinite() || limit.lte(0)) return;
    let loss: Decimal;
    try {
      loss = new Decimal(String(rules._loss ?? "0"));
    } catch {
      loss = new Decimal(0);
    }
    loss = loss.plus(new Decimal(bet.stake));
    const hit = loss.gte(limit);
    const updated = { ...rules, _loss: loss.toFixed(2) };
    this.db.upsertAutoSession({
      ...session,
      stop_rules: JSON.stringify(updated),
      status: hit ? "finished" : session.status,
    });
    if (hit) {
      this.emitRouted(
        "auto:stopped",
        { t: "auto_stopped", panel: session.panel, reason: "loss_limit" },
        {
          operatorId: session.operator_id,
          playerId: session.player_id,
          roomId: this.db.getRound(bet.round_id)?.room_id,
        },
      );
    }
  }

  /* ---------- Chat ---------- */

  /** Persist and return a room chat message with the username masked. */
  addChatMessage(input: {
    operatorId: OperatorId;
    playerId: PlayerId;
    roomId: string;
    text: string;
  }): { t: "chat_msg"; id: string; user: string; text: string; time: number } {
    const id = randomUUID();
    const now = Date.now();
    this.db.insertChatMessage({
      id,
      room_id: input.roomId,
      operator_id: input.operatorId,
      player_id: input.playerId,
      username: input.playerId,
      body: input.text,
      status: "visible",
    });
    return {
      t: "chat_msg",
      id,
      user: maskUsername(input.playerId),
      text: input.text,
      time: now,
    };
  }

  /* ---------- Snapshot ---------- */

  getSnapshot(playerId: PlayerId, operatorId: OperatorId, roomId: string, currency: string): any {
    const room = this.getRoom(roomId, operatorId);
    const roundRow = room.currentRound
      ? (this.db.getRound(room.currentRound) as RoundRow | null)
      : null;

    const roundBets = room.currentRound
      ? (this.db.getBetsForRound(room.currentRound) as BetRow[])
      : [];
    const myBets = roundBets
      .filter(
        (b) =>
          b.player_id === playerId &&
          b.operator_id === operatorId &&
          b.status !== "void",
      )
      .map((b) => ({
        betId: b.id,
        panel: b.panel,
        amount: b.stake,
        autoCashout: b.auto_cashout ?? null,
        status: b.status,
        cashedMult: b.cashed_mult ?? null,
        payout: b.payout,
      }));

    const history = this.db.getRecentCrashMultipliers(20, roomId, operatorId);
    const revealed =
      room.state === "CRASHED" || room.state === "SETTLING" || room.state === "WAITING";
    const chatRows = this.db.getChatMessages(roomId, 50, operatorId).reverse();
    const chat = chatRows.map((m: any) => ({
      id: m.id,
      user: maskUsername(m.username ?? m.player_id),
      text: m.body,
      time: Date.parse(m.created_at) || Date.now(),
    }));

    return {
      t: "snapshot",
      serverTime: Date.now(),
      playerId,
      operatorId,
      round: {
        id: room.currentRound ?? "",
        state: room.state,
        seedHash: roundRow?.seed_hash ?? "",
        nextSeedHash: roundRow?.next_seed_hash ?? undefined,
        bettingEndsAt: room.bettingEndsAt || undefined,
        flightStart: room.flightStart || undefined,
        clientSeed: room.clientSeed ?? roundRow?.client_seed ?? undefined,
        nonce: roundRow?.nonce ?? room.nonce,
        crashMult: revealed ? room.crashMult ?? null : null,
        revealedSeed: revealed ? room.serverSeed ?? null : null,
      },
      balance: { amount: this.wallet.getBalance(operatorId, playerId, currency), currency },
      myBets,
      history,
      limits: {
        minBet: this.config.minBet,
        maxBet: this.config.maxBet,
        maxWin: this.config.maxWin,
        houseEdge: this.config.houseEdge,
        crashMax: this.config.crashMax,
        bettingWindowMs: this.config.bettingWindowMs,
      },
      chat,
    };
  }

  private schedule(fn: () => void, ms: number): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fn();
    }, ms);
    this.timers.add(timer);
  }

  shutdown(): void {
    for (const room of this.rooms.values()) {
      this.stopTickLoop(room.operatorId, room.roomId);
    }
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.rooms.clear();
    this.removeAllListeners();
  }
}

function randomSeedHex(): string {
  return randomBytes(32).toString("hex");
}

function safeParse(json: string | null | undefined): Record<string, any> {  try {
    const parsed = JSON.parse(json || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

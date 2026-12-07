import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { Money } from "@gp/shared-types";
import { serverSeedHash, toDecimal, toMoney } from "@gp/shared-types";
import type { TableState } from "./poker-table.js";

/** pg returns timestamptz as Date; the wire contract is an ISO-8601 string. */
function asIso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

/** Front (`f`) and secondary (`s`) panels, matching the legacy panel ids. */
export type BetPanel = "f" | "s";
export type AutoBetStatus = "active" | "completed" | "stopped" | "failed";

export interface GameRow {
  id: number;
  code: string;
  name: string;
  enabled: boolean;
}

export interface ServerSeedRow {
  id: string;
  seed: string;
  seedHash: string;
  revealed: boolean;
  revealedAt: string | null;
  createdAt: string;
}

export interface UserSeedRow {
  id: string;
  userId: string;
  serverSeedId: string;
  clientSeed: string;
  nonce: string;
  active: boolean;
  createdAt: string;
}

export interface RoundRow {
  id: string;
  gameId: number;
  roundNumber: string;
  serverSeedId: string;
  seedHash: string;
  clientSeed: string;
  nonce: string;
  crashPoint: Money;
  /** `settling` is the transient reconciliation claim; it is never published. */
  status: "waiting" | "running" | "crashed" | "settling" | "settled";
  startedAt: string | null;
  endedAt: string | null;
  createdAt: string;
  /** Lease timestamp for the transient `settling` claim (see claimRoundForReconciliation). */
  reconcileClaimAt?: string | null;
}

/** A decided instant-game win whose wallet credit has not landed yet. */
export interface InstantPayoutRow {
  betId: string;
  userId: string;
  game: string;
  amount: Money;
  multiplier: Money;
  idempotencyKey: string;
  createdAt: string;
}

export type BetRollbackStatus = "pending" | "refunded";

export interface BetRollbackRow {
  /** The client's idempotency key, which is the replay identity of the attempt. */
  idempotencyKey: string;
  /** Stable wallet key stored with the row so recovery never re-derives a different one. */
  refundKey: string;
  userId: string;
  roundId: string;
  amount: Money;
  status: BetRollbackStatus;
  createdAt: string;
  refundedAt: string | null;
}

export interface BetRow {
  id: string;
  userId: string;
  roundId: string;
  gameId: number;
  amount: Money;
  autoCashout: Money | null;
  cashoutMultiplier: Money | null;
  payout: Money;
  status: "placed" | "cashed_out" | "lost" | "cancelled";
  /** Front (`f`) or secondary (`s`) panel; legacy bets default to `f`. */
  panel: BetPanel;
  clientSeed: string;
  nonce: string;
  idempotencyKey: string;
  settledAt: string | null;
  createdAt: string;
}

/** A server-side auto-bet session. Every money field is a decimal string. */
export interface AutoBetSessionRow {
  id: string;
  userId: string;
  panel: BetPanel;
  amount: Money;
  autoCashout: Money | null;
  targetMultiplier: Money | null;
  roundsTotal: number;
  roundsPlayed: number;
  roundsRemaining: number;
  stopOnLoss: boolean;
  stopProfit: Money | null;
  /** Web-client shape: stop when cumulative net reaches this floor. */
  balanceBelow: Money | null;
  /** Web-client shape: stop after a single win above this amount. */
  singleWinAbove: Money | null;
  /** Web-client shape: stop when cumulative losses reach this amount. */
  totalLossLimit: Money | null;
  profit: Money;
  status: AutoBetStatus;
  /** Round this session last claimed at a waiting boundary; blocks duplicates. */
  lastRoundId: string | null;
  /** Round whose payout is already folded into profit; blocks double counting. */
  accountedRoundId: string | null;
  createdAt: string;
  updatedAt: string;
  stoppedAt: string | null;
}

export interface CreateAutoBetSessionInput {
  id: string;
  userId: string;
  panel: BetPanel;
  amount: Money;
  autoCashout: Money | null;
  targetMultiplier: Money | null;
  rounds: number;
  stopOnLoss: boolean;
  stopProfit: Money | null;
  balanceBelow: Money | null;
  singleWinAbove: Money | null;
  totalLossLimit: Money | null;
}

export interface TransitionAuditRow<S extends string> {
  id: string;
  entityId: string;
  fromStatus: S | null;
  toStatus: S;
  reason: string | null;
  createdAt: string;
}

export type RoundTransitionAuditRow = TransitionAuditRow<RoundRow["status"]>;
export type AutoSessionTransitionAuditRow = TransitionAuditRow<AutoBetStatus>;

/**
 * Legal lifecycle: waiting -> running -> crashed -> settled. The `settling`
 * transitions are recovery-only: a crashed leader leaves a lease, and a new
 * leader either finishes the claim or releases it back to its true status.
 */
const LEGAL_ROUND_TRANSITIONS: Record<RoundRow["status"], readonly RoundRow["status"][]> = {
  waiting: ["running", "settling", "settled"],
  running: ["crashed", "settling", "settled"],
  crashed: ["settled", "settling"],
  settling: ["settled", "waiting", "running", "crashed"],
  settled: [],
};

export function isLegalRoundTransition(from: RoundRow["status"], to: RoundRow["status"]): boolean {
  return LEGAL_ROUND_TRANSITIONS[from].includes(to);
}

export class IllegalRoundTransitionError extends Error {
  constructor(public readonly from: RoundRow["status"], public readonly to: RoundRow["status"]) {
    super(`illegal round transition ${from} -> ${to}`);
    this.name = "IllegalRoundTransitionError";
  }
}

export type BlackjackHandStatus = "player_turn" | "settled";
export type BlackjackResult = "won" | "lost" | "push";

/**
 * A hand between requests. The shoe itself is not stored: it is derived from the
 * recorded `serverSeedId` / `clientSeed` / `nonce` triple, so the row only needs
 * to hold what has already been dealt, the position in the shoe, and settlement.
 */
export interface BlackjackHandRow {
  id: string;
  userId: string;
  gameId: number;
  roundId: string;
  betId: string;
  amount: Money;
  status: BlackjackHandStatus;
  playerCards: number[];
  dealerCards: number[];
  deckIndex: number;
  result: BlackjackResult | null;
  multiplier: Money | null;
  payout: Money;
  payoutDelivered: boolean;
  serverSeedId: string;
  serverSeedHash: string;
  clientSeed: string;
  nonce: string;
  idempotencyKey: string;
  settledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InsertBlackjackHandInput {
  id: string;
  userId: string;
  gameId: number;
  roundId: string;
  betId: string;
  amount: Money;
  playerCards: number[];
  dealerCards: number[];
  deckIndex: number;
  serverSeedId: string;
  clientSeed: string;
  nonce: string;
  idempotencyKey: string;
}

export interface BlackjackHandUpdate {
  playerCards: number[];
  dealerCards: number[];
  deckIndex: number;
  status: BlackjackHandStatus;
  result: BlackjackResult | null;
  multiplier: Money | null;
  payout: Money;
  settledAt: string | null;
}

/**
 * The shared poker table between requests: one row for the whole platform.
 *
 * `state` is the pure state machine's output; `version` is the guard every
 * write commits against, so of two requests that both computed a valid next
 * state from the same read, exactly one wins and the other re-reads. The seed
 * triple is the fairness commitment the hand's shoe derives from, and
 * `installment` is the money one chip was worth in the hand currently on the
 * table.
 */
export interface PokerTableRow {
  id: string;
  state: TableState;
  version: number;
  serverSeedId: string;
  clientSeed: string;
  nonce: string;
  installment: Money;
  settledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InsertPokerTableInput {
  id: string;
  state: TableState;
  serverSeedId: string;
  clientSeed: string;
}

export interface ClaimPokerTableInput {
  id: string;
  expectedVersion: number;
  state: TableState;
  installment: Money;
  /** null only for the request that starts a new hand; every other write passes the value it read. */
  settledAt: string | null;
}

export interface CreateRoundInput {
  id: string;
  gameId: number;
  roundNumber: string;
  serverSeedId: string;
  seedHash: string;
  clientSeed: string;
  nonce: string;
  crashPoint: Money;
}

export interface InsertBetInput {
  id: string;
  userId: string;
  roundId: string;
  gameId: number;
  amount: Money;
  autoCashout: Money | null;
  clientSeed: string;
  nonce: string;
  idempotencyKey: string;
  panel?: BetPanel;
}

/** Opaque, stable page key for the reference Aviator REST history. */
export interface BetCursor {
  createdAt: string;
  id: string;
}

export interface GameRepository {
  // games
  listGames(): Promise<GameRow[]>;
  getGameByCode(code: string): Promise<GameRow | null>;

  // server seeds
  createServerSeed(seed: string): Promise<ServerSeedRow>;
  getActiveServerSeed(): Promise<ServerSeedRow | null>;
  getServerSeed(id: string): Promise<ServerSeedRow | null>;
  revealServerSeed(id: string): Promise<void>;
  /**
   * Reveal the current seed and install its replacement as one unit.
   *
   * Doing this as two calls left a committed window in which no server seed
   * was active: a concurrent fairness read could mint an unrelated seed, and a
   * failure after the reveal left the commitment chain with a hole. The
   * transaction here inserts the successor first, then reveals the predecessor,
   * so a failed insert rolls back without ever opening the old seed.
   */
  rotateServerSeed(seed: string): Promise<{ previous: ServerSeedRow | null; next: ServerSeedRow }>;

  // user seeds
  getUserSeed(userId: string, serverSeedId: string): Promise<UserSeedRow | null>;
  getUserSeeds(userId: string): Promise<UserSeedRow[]>;
  getOrCreateUserSeed(userId: string, serverSeedId: string, clientSeed: string, nonce: string): Promise<UserSeedRow>;
  setUserSeedClientSeed(userId: string, serverSeedId: string, clientSeed: string): Promise<UserSeedRow>;
  nextUserSeedNonce(userId: string, serverSeedId: string): Promise<string>;

  // rounds
  createRound(input: CreateRoundInput): Promise<RoundRow>;
  getRound(id: string): Promise<RoundRow | null>;
  getLatestRoundNumber(gameId: number): Promise<string>;
  getLatestRoundId(gameId: number): Promise<string | null>;
  /**
   * Guarded, audited transition. An illegal move is rejected instead of
   * overwriting the durable row; the update and its audit row commit together.
   */
  setRoundStatus(
    id: string,
    status: RoundRow["status"],
    extra?: { startedAt?: string; endedAt?: string; reason?: string },
  ): Promise<void>;
  listRoundTransitions(roundId: string): Promise<RoundTransitionAuditRow[]>;
  listRecentRounds(gameId: number, limit: number): Promise<RoundRow[]>;
  /** Cursor-paginated settled round history (newest first) for the reference API. */
  listRoundsCursor(gameId: number, cursor: BetCursor | null, limit: number, range?: { from?: string; to?: string }): Promise<{ items: RoundRow[]; nextCursor: BetCursor | null }>;
  /**
   * Rounds this game left unfinished by a previous process. The durable row is
   * the only source of truth for recovery: the live Redis hash may be gone after
   * a restart, so settlement that reads only Redis strands the bets forever.
   */
  listUnsettledRounds(gameId: number): Promise<RoundRow[]>;
  /**
   * Claim a round for reconciliation with one conditional update. Only a round
   * still waiting/running/crashed (or one whose lease expired) can be claimed,
   * so two leaders cannot process the same bets. `settling` is an internal lease
   * state, never a published round status.
   */
  claimRoundForReconciliation(id: string): Promise<RoundRow | null>;
  /** Close a claimed round once every bet reached a final state. */
  finishRoundClaim(id: string): Promise<void>;
  /** Return a claimed round to its original status when a retry is still owed. */
  releaseRoundClaim(id: string, status: "waiting" | "running" | "crashed"): Promise<void>;

  // bets
  insertBet(input: InsertBetInput): Promise<BetRow>;
  /** A bet's panel is fixed at placement; it is never rewritten afterwards. */
  setBetPanel(betId: string, panel: BetPanel): Promise<void>;
  /**
   * Insert a bet only if the round row is *still* WAITING. The status predicate
   * lives in the INSERT statement, not in a prior read: a leader that advances
   * the round while the wallet debit is in flight must make the insert fail so
   * the stake can be refunded instead of being stranded in a finished round.
   */
  insertBetIfWaiting(input: InsertBetInput): Promise<BetRow | null>;
  getBet(id: string): Promise<BetRow | null>;
  findBetByIdempotencyKey(key: string, userId: string): Promise<BetRow | null>;
  listRoundBets(roundId: string): Promise<BetRow[]>;
  /** Cursor-paginated player history (newest first), stable while new bets arrive. */
  listUserBets(userId: string, cursor: BetCursor | null, limit: number): Promise<{ items: BetRow[]; nextCursor: BetCursor | null }>;
  /** Settled winning bets for the reference top-wins view; voided rows are excluded. */
  listTopSettledBets(
    limit: number,
    cursor: { multiplier: Money; payout: Money; createdAt: string; id: string } | null,
  ): Promise<BetRow[]>;
  setBetCashout(betId: string, multiplier: Money, payout: Money): Promise<void>;
  /**
   * Transition a bet out of `placed` and return the values actually recorded, or `null`
   * when another request already settled it.
   *
   * The conditional `status = 'placed'` predicate is the whole point. An unconditional
   * update means two concurrent cash-outs both "succeed": the wallet credits only the
   * first (its key is derived from the bet id), while the second overwrites the recorded
   * payout with a *higher* multiplier and emits a second `bet.settled`. The bet row
   * then reports a win larger than the money that was paid, and history, leaderboards
   * and tournament settlement all read that row.
   *
   * Claiming first makes the recorded amount and the paid amount the same amount,
   * because only the request that won the claim credits and publishes.
   *
   * `expectedRoundId` binds the claim to the round whose multiplier was used. A
   * bet left `placed` after a settlement failure must never be paid at a later
   * round's multiplier; the predicate enforces that binding atomically.
   */
  claimBetCashout(
    betId: string,
    multiplier: Money,
    payout: Money,
    expectedRoundId?: string,
  ): Promise<{ cashoutMultiplier: Money; payout: Money } | null>;
  /**
   * Undo a claim whose payout then failed, so the bet stays cashable.
   *
   * Guarded on both the status and the exact multiplier this caller wrote, so a rollback
   * can never clear a settlement some other request has since made.
   */
  releaseBetCashout(betId: string, multiplier: Money, expectedRoundId?: string): Promise<void>;
  setBetLost(betId: string): Promise<void>;
  /**
   * Claim a loss, returning true only for the request that performed it.
   *
   * Settlement must publish `bet.settled` exactly once per bet even when it
   * runs twice -- which it does, because a failed credit leaves the hand
   * unsettled and the GET route retries it. The conditional `status = 'placed'`
   * predicate is that guarantee: the loser of the race sees `false` and stays
   * silent, so history, rewards and tournaments advance once.
   */
  claimBetLost(betId: string): Promise<boolean>;
  setBetCancelled(betId: string): Promise<void>;
  /**
   * Claim a cancellation, returning true only for the request that performed it.
   *
   * Needed because releasing a cancelled bet is not idempotent. `removeLiveBet` deletes
   * the bet from the round hash -- idempotent, a second delete is a no-op -- and then
   * *decrements the round's exposure in Redis*, which is not. So two cancels that both
   * read `placed` both decrement, and the round under-reports how much money is riding
   * on it. The asymmetry between the two lines is the whole hazard: the side effect
   * that looks harmless is the one that corrupts state.
   */
  claimBetCancel(betId: string): Promise<boolean>;
  /** Undo a claim whose refund then failed, so the bet stays cancellable. */
  releaseBetCancel(betId: string): Promise<void>;

  /**
   * Terminal record for a bet whose wallet debit succeeded but whose insert was
   * refused because the window closed (or the insert failed for a real reason).
   * Keyed by the *client* idempotency key so a retry cannot replay the spent
   * wallet debit into a fresh round and receive a free bet.
   */
  insertBetRollback(input: Omit<BetRollbackRow, "status" | "createdAt" | "refundedAt">): Promise<BetRollbackRow>;
  getBetRollback(idempotencyKey: string): Promise<BetRollbackRow | null>;
  markBetRollbackRefunded(idempotencyKey: string): Promise<void>;
  listPendingBetRollbacks(limit: number): Promise<BetRollbackRow[]>;

  // server-side auto-bet sessions
  createAutoSession(input: CreateAutoBetSessionInput): Promise<AutoBetSessionRow>;
  getAutoSession(id: string): Promise<AutoBetSessionRow | null>;
  listAutoSessions(userId: string): Promise<AutoBetSessionRow[]>;
  /** All active sessions, consulted only at a waiting-round boundary. */
  listActiveAutoSessions(): Promise<AutoBetSessionRow[]>;
  listAutoSessionsForRound(roundId: string): Promise<AutoBetSessionRow[]>;
  /**
   * Claim a round for a session. The conditional update prevents two leaders
   * (or a retry after a restart) from placing two bets for the same session and
   * round. It does not move money; placement still goes through the normal path.
   */
  claimAutoSessionRound(id: string, roundId: string): Promise<AutoBetSessionRow | null>;
  /** Undo a claim whose placement failed, so the next waiting round can try again. */
  releaseAutoSessionRound(id: string, roundId: string): Promise<void>;
  /**
   * Fold one round's actual payout/stake into the session, advance counters and
   * evaluate stop rules atomically. `accountedRoundId` makes this idempotent
   * across reconciliation replays.
   */
  completeAutoSessionRound(id: string, roundId: string, roundProfit: Money): Promise<AutoBetSessionRow | null>;
  /** Stop an active session; null when someone else already stopped it. */
  stopAutoSession(id: string, status: Exclude<AutoBetStatus, "active">, reason: string): Promise<AutoBetSessionRow | null>;
  listAutoSessionTransitions(sessionId: string): Promise<AutoSessionTransitionAuditRow[]>;

  // durable instant payouts
  addInstantPayout(input: Omit<InstantPayoutRow, "createdAt">): Promise<void>;
  getInstantPayout(betId: string): Promise<InstantPayoutRow | null>;
  listInstantPayouts(limit: number): Promise<InstantPayoutRow[]>;
  deleteInstantPayout(betId: string): Promise<void>;

  // blackjack hands
  insertBlackjackHand(input: InsertBlackjackHandInput): Promise<BlackjackHandRow>;
  getBlackjackHand(id: string): Promise<BlackjackHandRow | null>;
  findBlackjackHandByIdempotencyKey(key: string, userId: string): Promise<BlackjackHandRow | null>;
  /**
   * Conditional update: only the request that still sees `player_turn` at the
   * expected shoe position may change the hand. Two concurrent hits therefore
   * cannot both draw a card, and two concurrent stands cannot both settle (and
   * both publish `bet.settled`).
   */
  updateBlackjackHand(
    id: string,
    expectedDeckIndex: number,
    next: BlackjackHandUpdate,
  ): Promise<BlackjackHandRow | null>;
  /** Record whether an owed payout/refund actually reached the wallet. */
  setBlackjackPayoutDelivered(id: string, delivered: boolean): Promise<void>;
  /**
   * Atomically flip an unpaid hand to delivered. The winner of this claim is the
   * only caller allowed to publish the final settlement, so a retry that races
   * the original settlement cannot emit two `bet.settled` events.
   */
  claimBlackjackPayoutDelivered(id: string): Promise<boolean>;

  // poker table (one shared row for the whole platform)
  getPokerTable(id: string): Promise<PokerTableRow | null>;
  /** First writer wins the fixed id; a duplicate raises the unique violation, so the caller re-reads. */
  insertPokerTable(input: InsertPokerTableInput): Promise<PokerTableRow>;
  /**
   * Compare-and-swap the table state: only the request that still sees
   * `expectedVersion` may write. Returns null when another request won, in
   * which case the caller must re-read and recompute its transition against
   * the state that actually committed -- otherwise two concurrent joins would
   * both write their own copy of the seat list and one player would vanish.
   */
  claimPokerTable(input: ClaimPokerTableInput): Promise<PokerTableRow | null>;
  /** Mark the current hand's settlement complete; idempotent, and only ever set. */
  setPokerSettled(id: string): Promise<void>;

  // platform config
  getConfig(key: string): Promise<unknown | null>;
  setConfig(key: string, value: unknown): Promise<void>;
}

function numToMoney(v: string): Money {
  return v === null || v === undefined ? "0" : String(v);
}

const BET_ROLLBACK_COLUMNS = `
  idempotency_key AS "idempotencyKey", refund_key AS "refundKey", user_id AS "userId",
  round_id AS "roundId", amount, status, created_at AS "createdAt", refunded_at AS "refundedAt"
`;

/** Column list shared by every blackjack read, so the row shape cannot drift. */
const BLACKJACK_COLUMNS = `
  h.id AS "id", h.user_id AS "userId", h.game_id AS "gameId", h.round_id AS "roundId",
  h.bet_id AS "betId", h.amount AS "amount", h.status AS "status",
  h.player_cards AS "playerCards", h.dealer_cards AS "dealerCards", h.deck_index AS "deckIndex",
  h.result AS "result", h.multiplier AS "multiplier", h.payout AS "payout",
  h.payout_delivered AS "payoutDelivered",
  h.server_seed_id AS "serverSeedId", s.seed_hash AS "serverSeedHash",
  h.client_seed AS "clientSeed", h.nonce AS "nonce", h.idempotency_key AS "idempotencyKey",
  h.settled_at AS "settledAt", h.created_at AS "createdAt", h.updated_at AS "updatedAt"
`;

/** Column list shared by every poker table read, so the row shape cannot drift. */
const POKER_COLUMNS = `
  id, state, version, server_seed_id AS "serverSeedId", client_seed AS "clientSeed",
  nonce::text AS "nonce", installment::text AS "installment",
  settled_at AS "settledAt", created_at AS "createdAt", updated_at AS "updatedAt"
`;

/** Every bet read uses one projection, including the new panel column. */
const BET_COLUMNS = `
  id, user_id AS "userId", round_id AS "roundId", game_id AS "gameId", amount,
  auto_cashout AS "autoCashout", cashout_multiplier AS "cashoutMultiplier", payout,
  status, panel, client_seed AS "clientSeed", nonce, idempotency_key AS "idempotencyKey",
  settled_at AS "settledAt", created_at AS "createdAt"
`;

const AUTO_SESSION_COLUMNS = `
  id, user_id AS "userId", panel, amount, auto_cashout AS "autoCashout",
  target_multiplier AS "targetMultiplier", rounds_total AS "roundsTotal",
  rounds_played AS "roundsPlayed", rounds_remaining AS "roundsRemaining",
  stop_on_loss AS "stopOnLoss", stop_profit AS "stopProfit",
  balance_below AS "balanceBelow", single_win_above AS "singleWinAbove",
  total_loss_limit AS "totalLossLimit", profit, status,
  last_round_id AS "lastRoundId", accounted_round_id AS "accountedRoundId",
  created_at AS "createdAt", updated_at AS "updatedAt", stopped_at AS "stoppedAt"
`;

function mapAutoSession(row: Record<string, unknown>): AutoBetSessionRow {
  const base = row as unknown as AutoBetSessionRow;
  return {
    ...base,
    amount: numToMoney(base.amount as string),
    autoCashout: base.autoCashout === null ? null : numToMoney(base.autoCashout as string),
    targetMultiplier: base.targetMultiplier === null ? null : numToMoney(base.targetMultiplier as string),
    stopProfit: base.stopProfit === null ? null : numToMoney(base.stopProfit as string),
    balanceBelow: base.balanceBelow === null ? null : numToMoney(base.balanceBelow as string),
    singleWinAbove: base.singleWinAbove === null ? null : numToMoney(base.singleWinAbove as string),
    totalLossLimit: base.totalLossLimit === null ? null : numToMoney(base.totalLossLimit as string),
    profit: numToMoney(base.profit as string),
  };
}

export class PgGameRepository implements GameRepository {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  private async one<T>(q: string, params: unknown[] = []): Promise<T | null> {
    const res = await this.pool.query(q, params);
    const row = res.rows[0];
    return (row === undefined || row === null ? null : (row as T));
  }

  async listGames(): Promise<GameRow[]> {
    const res = await this.pool.query<GameRow>("SELECT * FROM games ORDER BY id");
    return res.rows;
  }

  async getGameByCode(code: string): Promise<GameRow | null> {
    return this.one<GameRow>("SELECT * FROM games WHERE code = $1", [code]);
  }

  async createServerSeed(seed: string): Promise<ServerSeedRow> {
    const id = randomUUID();
    return this.one<ServerSeedRow>(
      `INSERT INTO server_seeds (id, seed, seed_hash) VALUES ($1, $2, $3)
       RETURNING id, seed, seed_hash AS "seedHash", revealed, revealed_at AS "revealedAt", created_at AS "createdAt"`,
      [id, seed, serverSeedHash(seed)],
    ).then((r) => r as ServerSeedRow);
  }

  async getActiveServerSeed(): Promise<ServerSeedRow | null> {
    return this.one<ServerSeedRow>(
      `SELECT id, seed, seed_hash AS "seedHash", revealed, revealed_at AS "revealedAt", created_at AS "createdAt"
       FROM server_seeds WHERE revealed = false ORDER BY created_at DESC LIMIT 1`,
    );
  }

  async getServerSeed(id: string): Promise<ServerSeedRow | null> {
    return this.one<ServerSeedRow>(
      `SELECT id, seed, seed_hash AS "seedHash", revealed, revealed_at AS "revealedAt", created_at AS "createdAt"
       FROM server_seeds WHERE id = $1`,
      [id],
    );
  }

  async revealServerSeed(id: string): Promise<void> {
    await this.pool.query(`UPDATE server_seeds SET revealed = true, revealed_at = now() WHERE id = $1`, [id]);
  }

  async rotateServerSeed(seed: string): Promise<{ previous: ServerSeedRow | null; next: ServerSeedRow }> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // Serialise rotations themselves. Without this lock two requests can both
      // read the same predecessor and each install a successor, leaving two
      // unrevealed seeds and a response that advertises a hash another request
      // has already replaced.
      await client.query("SELECT pg_advisory_xact_lock(914203, 1)");
      const found = await client.query<ServerSeedRow>(
        `SELECT id, seed, seed_hash AS "seedHash", revealed, revealed_at AS "revealedAt", created_at AS "createdAt"
         FROM server_seeds WHERE revealed = false ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE`,
      );
      const previous = found.rows[0] ?? null;
      // Insert before revealing. If this fails the transaction rolls back and
      // the old seed remains committed and hidden, rather than being disclosed
      // with no replacement.
      const inserted = await client.query<ServerSeedRow>(
        `INSERT INTO server_seeds (id, seed, seed_hash) VALUES ($1, $2, $3)
         RETURNING id, seed, seed_hash AS "seedHash", revealed, revealed_at AS "revealedAt", created_at AS "createdAt"`,
        [randomUUID(), seed, serverSeedHash(seed)],
      );
      if (previous) {
        await client.query(`UPDATE server_seeds SET revealed = true, revealed_at = now() WHERE id = $1`, [previous.id]);
      }
      await client.query("COMMIT");
      return { previous, next: inserted.rows[0] as ServerSeedRow };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async getUserSeed(userId: string, serverSeedId: string): Promise<UserSeedRow | null> {
    return this.one<UserSeedRow>(
      `SELECT id, user_id AS "userId", server_seed_id AS "serverSeedId", client_seed AS "clientSeed",
              nonce, active, created_at AS "createdAt"
       FROM user_seeds WHERE user_id = $1 AND server_seed_id = $2 AND active = true ORDER BY created_at DESC LIMIT 1`,
      [userId, serverSeedId],
    );
  }

  async getUserSeeds(userId: string): Promise<UserSeedRow[]> {
    const res = await this.pool.query<UserSeedRow>(
      `SELECT id, user_id AS "userId", server_seed_id AS "serverSeedId", client_seed AS "clientSeed",
              nonce, active, created_at AS "createdAt"
       FROM user_seeds WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId],
    );
    return res.rows;
  }

  async getOrCreateUserSeed(userId: string, serverSeedId: string, clientSeed: string, nonce: string): Promise<UserSeedRow> {
    // A single upsert, not a check-then-insert. The check-then-insert was a race:
    // concurrent callers all saw "none exists" and all inserted, and the table
    // carried only a *non-unique* index, so six calls produced six rows. The
    // user-seed row is the player's half of the fairness commitment, so a
    // fragmented one makes a past bet unverifiable.
    //
    // The unique index is what settles a genuine race; ON CONFLICT DO UPDATE is
    // what makes the loser wait for the winner's row rather than error. An
    // existing row is left alone, so a player who already chose a client seed
    // keeps it -- rotation goes through setUserSeedClientSeed, deliberately.
    return this.one<UserSeedRow>(
      `INSERT INTO user_seeds (id, user_id, server_seed_id, client_seed, nonce)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id, server_seed_id) DO UPDATE SET active = user_seeds.active
       RETURNING id, user_id AS "userId", server_seed_id AS "serverSeedId", client_seed AS "clientSeed",
                 nonce, active, created_at AS "createdAt"`,
      [randomUUID(), userId, serverSeedId, clientSeed, nonce],
    ).then((r) => r as UserSeedRow);
  }

  async setUserSeedClientSeed(userId: string, serverSeedId: string, clientSeed: string): Promise<UserSeedRow> {
    // This used to delegate to getOrCreateUserSeed, whose ON CONFLICT branch
    // deliberately leaves client_seed alone. Since /fairness/seeds creates the
    // row on first read, a player's chosen seed was silently discarded in
    // production while the in-memory fake happened to work. Upsert with an
    // explicit client_seed update so the published commitment always reflects
    // the player's choice.
    return this.one<UserSeedRow>(
      `INSERT INTO user_seeds (id, user_id, server_seed_id, client_seed, nonce)
       VALUES ($1, $2, $3, $4, '0')
       ON CONFLICT (user_id, server_seed_id) DO UPDATE SET client_seed = EXCLUDED.client_seed
       RETURNING id, user_id AS "userId", server_seed_id AS "serverSeedId", client_seed AS "clientSeed",
                 nonce, active, created_at AS "createdAt"`,
      [randomUUID(), userId, serverSeedId, clientSeed],
    ).then((r) => r as UserSeedRow);
  }

  async nextUserSeedNonce(userId: string, serverSeedId: string): Promise<string> {
    // The seed row is created by an upsert rather than by
    // INSERT ... WHERE NOT EXISTS: that form is a race, and with the unique
    // index it would turn a concurrent first bet into a unique-violation error
    // rather than into a row. The increment below is atomic, so concurrent
    // callers still receive distinct, contiguous nonces.
    await this.pool.query(
      `INSERT INTO user_seeds (id, user_id, server_seed_id, client_seed, nonce, active)
       VALUES ($1, $2, $3, 'changeme', 0, true)
       ON CONFLICT (user_id, server_seed_id) DO UPDATE SET active = user_seeds.active`,
      [randomUUID(), userId, serverSeedId],
    );
    const res = await this.pool.query(
      `UPDATE user_seeds SET nonce = nonce + 1, active = true
       WHERE user_id = $1 AND server_seed_id = $2 AND active = true
       RETURNING nonce`,
      [userId, serverSeedId],
    );
    if (res.rows.length === 0) return "1";
    return String(res.rows[0].nonce);
  }

  async createRound(input: CreateRoundInput): Promise<RoundRow> {
    return this.one<RoundRow>(
      `INSERT INTO game_rounds (id, game_id, round_number, server_seed_id, seed_hash, client_seed, nonce, crash_point, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'waiting')
       RETURNING id, game_id AS "gameId", round_number AS "roundNumber", server_seed_id AS "serverSeedId",
                 seed_hash AS "seedHash", client_seed AS "clientSeed", nonce, crash_point AS "crashPoint",
                 status, started_at AS "startedAt", ended_at AS "endedAt", created_at AS "createdAt"`,
      [input.id, input.gameId, input.roundNumber, input.serverSeedId, input.seedHash, input.clientSeed, input.nonce, input.crashPoint],
    ).then((r) => r as RoundRow);
  }

  async getRound(id: string): Promise<RoundRow | null> {
    return this.one<RoundRow>(
      `SELECT id, game_id AS "gameId", round_number AS "roundNumber", server_seed_id AS "serverSeedId",
              seed_hash AS "seedHash", client_seed AS "clientSeed", nonce, crash_point AS "crashPoint",
              status, started_at AS "startedAt", ended_at AS "endedAt", created_at AS "createdAt"
       FROM game_rounds WHERE id = $1`,
      [id],
    );
  }

  /**
   * The most recent round's **id**, not its number.
   *
   * `bets.round_id` is a uuid with a foreign key to `game_rounds(id)`, so a round
   * *number* cannot go in it. The instant route was passing `getLatestRoundNumber`
   * here -- a bigint rendered as text, annotated `Promise<string>` so the type
   * checker had nothing to object to -- and every slot bet therefore failed its
   * insert with a uuid syntax error *after* the stake had been debited. The player
   * lost the money and received a 500.
   *
   * The two look interchangeable at the call site and are not, which is why this is
   * named for what it returns rather than left to inference.
   */
  async getLatestRoundId(gameId: number): Promise<string | null> {
    const row = await this.one<{ id: string }>(
      "SELECT id FROM game_rounds WHERE game_id = $1 ORDER BY round_number DESC LIMIT 1",
      [gameId],
    );
    return row?.id ?? null;
  }

  async getLatestRoundNumber(gameId: number): Promise<string> {
    const row = await this.one<{ n: string }>("SELECT COALESCE(MAX(round_number), 0) AS n FROM game_rounds WHERE game_id = $1", [gameId]);
    return row?.n ?? "0";
  }

  /**
   * The single guarded write path for every round status change, including
   * reconciliation. Guard, update and audit commit in one transaction with the
   * row locked, so two leaders cannot both "succeed" or rewrite an illegal
   * transition; recovery claims reuse the exact same append-only audit.
   */
  private async guardedRoundTransition(
    id: string,
    to: RoundRow["status"],
    extra?: { startedAt?: string; endedAt?: string; reason?: string },
    mode: "normal" | "claim" | "finish" | "release" = "normal",
  ): Promise<RoundRow | null> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const found = await client.query<{ status: RoundRow["status"] }>(
        "SELECT status FROM game_rounds WHERE id = $1 FOR UPDATE",
        [id],
      );
      const row = found.rows[0];
      if (!row) throw new Error(`round ${id} not found`);
      const from = row.status;

      let where = "id = $1";
      const params: unknown[] = [id, to];
      if (mode === "claim") {
        // The claim has its own rule: a live lease cannot be stolen, only an
        // expired one may be reclaimed. The conditional UPDATE below enforces
        // it; a zero-row result is "someone else owns this", not an error.
        where += ` AND (status IN ('waiting', 'running', 'crashed')
          OR (status = 'settling' AND reconcile_claim_at < now() - interval '30 seconds'))`;
      } else {
        if (!isLegalRoundTransition(from, to)) throw new IllegalRoundTransitionError(from, to);
        if (mode === "finish" || mode === "release") where += " AND status = 'settling'";
      }
      params.push(
        to === "running" ? (extra?.startedAt ?? "now()") : null,
        to === "crashed" || to === "settled" ? "now()" : null,
      );
      const updated = await client.query<RoundRow>(
        `UPDATE game_rounds SET status = $2,
           started_at = COALESCE($3, started_at),
           ended_at = COALESCE($4, ended_at),
           reconcile_claim_at = CASE WHEN $2 = 'settling' THEN now() ELSE NULL END
         WHERE ${where}
         RETURNING id, game_id AS "gameId", round_number AS "roundNumber", server_seed_id AS "serverSeedId",
                   seed_hash AS "seedHash", client_seed AS "clientSeed", nonce, crash_point AS "crashPoint",
                   status, started_at AS "startedAt", ended_at AS "endedAt", created_at AS "createdAt",
                   reconcile_claim_at AS "reconcileClaimAt"`,
        params,
      );
      if (updated.rows[0]) {
        await client.query(
          `INSERT INTO round_transition_audit (id, round_id, from_status, to_status, reason)
           VALUES ($1, $2, $3, $4, $5)`,
          [randomUUID(), id, from === "settling" ? "settling" : from, to, extra?.reason ?? null],
        );
      }
      await client.query("COMMIT");
      return updated.rows[0] ?? null;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async setRoundStatus(
    id: string,
    status: RoundRow["status"],
    extra?: { startedAt?: string; endedAt?: string; reason?: string },
  ): Promise<void> {
    if (!(await this.guardedRoundTransition(id, status, extra))) {
      throw new Error(`round ${id} could not be transitioned to ${status}`);
    }
  }

  async listRoundTransitions(roundId: string): Promise<RoundTransitionAuditRow[]> {
    const res = await this.pool.query<RoundTransitionAuditRow>(
      `SELECT id, round_id AS "entityId", from_status AS "fromStatus", to_status AS "toStatus",
              reason, created_at AS "createdAt"
       FROM round_transition_audit WHERE round_id = $1 ORDER BY created_at, id`,
      [roundId],
    );
    return res.rows;
  }

  async listRecentRounds(gameId: number, limit: number): Promise<RoundRow[]> {
    const res = await this.pool.query<RoundRow>(
      `SELECT id, game_id AS "gameId", round_number AS "roundNumber", server_seed_id AS "serverSeedId",
              seed_hash AS "seedHash", client_seed AS "clientSeed", nonce, crash_point AS "crashPoint",
              status, started_at AS "startedAt", ended_at AS "endedAt", created_at AS "createdAt"
       FROM game_rounds
       WHERE game_id = $1 AND status IN ('crashed', 'settled')
       ORDER BY round_number DESC LIMIT $2`,
      [gameId, limit],
    );
    return res.rows;
  }

  async listRoundsCursor(
    gameId: number,
    cursor: BetCursor | null,
    limit: number,
    range: { from?: string; to?: string } = {},
  ): Promise<{ items: RoundRow[]; nextCursor: BetCursor | null }> {
    const res = await this.pool.query<RoundRow>(
      `SELECT id, game_id AS "gameId", round_number AS "roundNumber", server_seed_id AS "serverSeedId",
              seed_hash AS "seedHash", client_seed AS "clientSeed", nonce, crash_point AS "crashPoint",
              status, started_at AS "startedAt", ended_at AS "endedAt", created_at AS "createdAt"
       FROM game_rounds
       WHERE game_id = $1 AND status IN ('crashed', 'settled')
         AND ($2::timestamptz IS NULL OR created_at < $2 OR (created_at = $2 AND id < $3))
         AND ($5::timestamptz IS NULL OR created_at >= $5::timestamptz)
         AND ($6::timestamptz IS NULL OR created_at <= $6::timestamptz)
       ORDER BY created_at DESC, id DESC LIMIT $4`,
      [gameId, cursor?.createdAt ?? null, cursor?.id ?? null, limit + 1, range.from ?? null, range.to ?? null],
    );
    const rows = res.rows;
    const items = rows.slice(0, limit);
    const last = items[items.length - 1];
    return {
      items,
      nextCursor: rows.length > limit && last ? { createdAt: asIso(last.createdAt), id: last.id } : null,
    };
  }

  async listUnsettledRounds(gameId: number): Promise<RoundRow[]> {
    const res = await this.pool.query<RoundRow>(
      `SELECT id, game_id AS "gameId", round_number AS "roundNumber", server_seed_id AS "serverSeedId",
              seed_hash AS "seedHash", client_seed AS "clientSeed", nonce, crash_point AS "crashPoint",
              status, started_at AS "startedAt", ended_at AS "endedAt", created_at AS "createdAt"
       FROM game_rounds WHERE game_id = $1 AND status <> 'settled' ORDER BY round_number`,
      [gameId],
    );
    return res.rows;
  }

  async claimRoundForReconciliation(id: string): Promise<RoundRow | null> {
    // Same guarded/audited write path as the live lifecycle. The lease lets a
    // *dead* claimant be retried without letting a live one be stolen.
    return this.guardedRoundTransition(id, "settling", { reason: "reconcile_claim" }, "claim");
  }

  async finishRoundClaim(id: string): Promise<void> {
    await this.guardedRoundTransition(id, "settled", { reason: "reconcile_finish" }, "finish");
  }

  async releaseRoundClaim(id: string, status: "waiting" | "running" | "crashed"): Promise<void> {
    // Only the status changes: restoring started_at/ended_at through the normal
    // setter would erase the crash marker that decides how placed bets settle.
    await this.guardedRoundTransition(id, status, { reason: "reconcile_release" }, "release");
  }

  async insertBet(input: InsertBetInput): Promise<BetRow> {
    return this.one<BetRow>(
      `INSERT INTO bets (id, user_id, round_id, game_id, amount, auto_cashout, client_seed, nonce, idempotency_key, panel)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10, 'f'))
       RETURNING ${BET_COLUMNS}`,
      [input.id, input.userId, input.roundId, input.gameId, input.amount, input.autoCashout, input.clientSeed, input.nonce, input.idempotencyKey, input.panel ?? null],
    ).then((r) => r as BetRow);
  }

  async setBetPanel(betId: string, panel: BetPanel): Promise<void> {
    await this.pool.query("UPDATE bets SET panel = $2 WHERE id = $1", [betId, panel]);
  }

  async insertBetIfWaiting(input: InsertBetInput): Promise<BetRow | null> {
    // One statement: Postgres cannot advance the round between the status read
    // and the insert because both happen in the same snapshot. A concurrent
    // status UPDATE commits after this statement sees the old row (or makes it
    // wait and re-check), so a bet can only ever be recorded for a round that
    // was WAITING at the instant the row was written.
    return this.one<BetRow>(
      `INSERT INTO bets (id, user_id, round_id, game_id, amount, auto_cashout, client_seed, nonce, idempotency_key, panel)
       SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10, 'f')
       FROM game_rounds
       WHERE id = $3 AND status = 'waiting'
       RETURNING ${BET_COLUMNS}`,
      [input.id, input.userId, input.roundId, input.gameId, input.amount, input.autoCashout, input.clientSeed, input.nonce, input.idempotencyKey, input.panel ?? null],
    );
  }

  async getBet(id: string): Promise<BetRow | null> {
    return this.one<BetRow>(
      `SELECT ${BET_COLUMNS}
       FROM bets WHERE id = $1`,
      [id],
    );
  }

  async findBetByIdempotencyKey(key: string, userId: string): Promise<BetRow | null> {
    // Scoped by owner: a client-supplied key is not a secret, and returning a
    // bet that belongs to another player leaks their stake, seeds and outcome.
    return this.one<BetRow>(
      `SELECT ${BET_COLUMNS}
       FROM bets WHERE idempotency_key = $1 AND user_id = $2`,
      [key, userId],
    );
  }

  async listRoundBets(roundId: string): Promise<BetRow[]> {
    const res = await this.pool.query<BetRow>(
      `SELECT ${BET_COLUMNS}
       FROM bets WHERE round_id = $1`,
      [roundId],
    );
    return res.rows;
  }

  async listUserBets(
    userId: string,
    cursor: BetCursor | null,
    limit: number,
  ): Promise<{ items: BetRow[]; nextCursor: BetCursor | null }> {
    // Keyset pagination, not OFFSET: a new bet landing while a player scrolls
    // would shift every later page and either repeat or skip a row.
    const res = await this.pool.query<BetRow>(
      `SELECT ${BET_COLUMNS}
       FROM bets
       WHERE user_id = $1
         AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::uuid))
       ORDER BY created_at DESC, id DESC LIMIT $4`,
      [userId, cursor?.createdAt ?? null, cursor?.id ?? null, limit + 1],
    );
    const hasMore = res.rows.length > limit;
    const items = hasMore ? res.rows.slice(0, limit) : res.rows;
    const last = items[items.length - 1];
    return { items, nextCursor: hasMore && last ? { createdAt: asIso(last.createdAt), id: last.id } : null };
  }

  async listTopSettledBets(
    limit: number,
    cursor: { multiplier: Money; payout: Money; createdAt: string; id: string } | null,
  ): Promise<BetRow[]> {
    const res = await this.pool.query<BetRow>(
      `SELECT ${BET_COLUMNS}
       FROM bets WHERE status = 'cashed_out' AND cashout_multiplier IS NOT NULL
         AND ($1::numeric IS NULL OR (
           cashout_multiplier < $1
           OR (cashout_multiplier = $1 AND payout < $2)
           OR (cashout_multiplier = $1 AND payout = $2 AND created_at < $3::timestamptz)
           OR (cashout_multiplier = $1 AND payout = $2 AND created_at = $3::timestamptz AND id < $4::uuid)
         ))
       ORDER BY cashout_multiplier DESC, payout DESC, created_at DESC, id DESC LIMIT $5`,
      [cursor?.multiplier ?? null, cursor?.payout ?? null, cursor?.createdAt ?? null, cursor?.id ?? null, limit + 1],
    );
    return res.rows;
  }

  async claimBetCashout(
    betId: string,
    multiplier: Money,
    payout: Money,
    expectedRoundId?: string,
  ): Promise<{ cashoutMultiplier: Money; payout: Money } | null> {
    const res = await this.pool.query<{ cashout_multiplier: Money; payout: Money }>(
      `UPDATE bets SET status = 'cashed_out', cashout_multiplier = $2, payout = $3, settled_at = now()
       WHERE id = $1 AND status = 'placed' AND ($4::uuid IS NULL OR round_id = $4::uuid)
       RETURNING cashout_multiplier, payout`,
      [betId, multiplier, payout, expectedRoundId ?? null],
    );
    const row = res.rows[0];
    if (!row) return null;
    return { cashoutMultiplier: row.cashout_multiplier, payout: row.payout };
  }

  async releaseBetCashout(betId: string, multiplier: Money, expectedRoundId?: string): Promise<void> {
    await this.pool.query(
      `UPDATE bets SET status = 'placed', cashout_multiplier = NULL, payout = 0, settled_at = NULL
       WHERE id = $1 AND status = 'cashed_out' AND cashout_multiplier = $2
         AND ($3::uuid IS NULL OR round_id = $3::uuid)`,
      [betId, multiplier, expectedRoundId ?? null],
    );
  }

  async setBetCashout(betId: string, multiplier: Money, payout: Money): Promise<void> {
    // Conditional: another settlement (manual cash-out, auto-cash-out, a retry)
    // may already have won this bet. Their recorded payout is the one that was
    // actually credited, so a late writer must never replace it.
    await this.pool.query(
      `UPDATE bets SET status = 'cashed_out', cashout_multiplier = $2, payout = $3, settled_at = now()
       WHERE id = $1 AND status = 'placed'`,
      [betId, multiplier, payout],
    );
  }

  async setBetLost(betId: string): Promise<void> {
    await this.pool.query(
      `UPDATE bets SET status = 'lost', payout = 0, settled_at = now() WHERE id = $1 AND status = 'placed'`,
      [betId],
    );
  }

  async claimBetLost(betId: string): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE bets SET status = 'lost', payout = 0, settled_at = now() WHERE id = $1 AND status = 'placed'`,
      [betId],
    );
    return res.rowCount === 1;
  }

  async claimBetCancel(betId: string): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE bets SET status = 'cancelled', payout = 0, settled_at = now()
       WHERE id = $1 AND status = 'placed'`,
      [betId],
    );
    return res.rowCount === 1;
  }

  async releaseBetCancel(betId: string): Promise<void> {
    await this.pool.query(
      `UPDATE bets SET status = 'placed', payout = 0, settled_at = NULL
       WHERE id = $1 AND status = 'cancelled'`,
      [betId],
    );
  }

  async setBetCancelled(betId: string): Promise<void> {
    await this.pool.query(`UPDATE bets SET status = 'cancelled', payout = 0, settled_at = now() WHERE id = $1`, [betId]);
  }

  async insertBetRollback(input: Omit<BetRollbackRow, "status" | "createdAt" | "refundedAt">): Promise<BetRollbackRow> {
    // The intent is written BEFORE the wallet credit. ON CONFLICT DO NOTHING
    // makes concurrent replays converge on the same row; the caller validates
    // that the existing row really belongs to the same user and stake.
    const inserted = await this.one<BetRollbackRow>(
      `INSERT INTO bet_rollbacks (idempotency_key, refund_key, user_id, round_id, amount, status)
       VALUES ($1, $2, $3, $4, $5, 'pending')
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING ${BET_ROLLBACK_COLUMNS}`,
      [input.idempotencyKey, input.refundKey, input.userId, input.roundId, input.amount],
    );
    if (inserted) return inserted as BetRollbackRow;
    const existing = await this.getBetRollback(input.idempotencyKey);
    if (!existing) throw new Error("bet rollback insert conflicted but no row was found");
    return existing;
  }

  async getBetRollback(idempotencyKey: string): Promise<BetRollbackRow | null> {
    return this.one<BetRollbackRow>(
      `SELECT ${BET_ROLLBACK_COLUMNS} FROM bet_rollbacks WHERE idempotency_key = $1`,
      [idempotencyKey],
    );
  }

  async markBetRollbackRefunded(idempotencyKey: string): Promise<void> {
    await this.pool.query(
      `UPDATE bet_rollbacks SET status = 'refunded', refunded_at = now()
       WHERE idempotency_key = $1 AND status = 'pending'`,
      [idempotencyKey],
    );
  }

  async listPendingBetRollbacks(limit: number): Promise<BetRollbackRow[]> {
    const res = await this.pool.query<BetRollbackRow>(
      `SELECT ${BET_ROLLBACK_COLUMNS} FROM bet_rollbacks WHERE status = 'pending' ORDER BY created_at LIMIT $1`,
      [limit],
    );
    return res.rows;
  }

  // ---------- server-side auto-bet sessions ----------

  async createAutoSession(input: CreateAutoBetSessionInput): Promise<AutoBetSessionRow> {
    return this.one<AutoBetSessionRow>(
      `INSERT INTO auto_bet_sessions
         (id, user_id, panel, amount, auto_cashout, target_multiplier, rounds_total,
          rounds_remaining, stop_on_loss, stop_profit, balance_below, single_win_above, total_loss_limit)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9, $10, $11, $12)
       RETURNING ${AUTO_SESSION_COLUMNS}`,
      [input.id, input.userId, input.panel, input.amount, input.autoCashout, input.targetMultiplier,
        input.rounds, input.stopOnLoss, input.stopProfit, input.balanceBelow,
        input.singleWinAbove, input.totalLossLimit],
    ).then((r) => mapAutoSession(r as unknown as Record<string, unknown>));
  }

  async getAutoSession(id: string): Promise<AutoBetSessionRow | null> {
    const row = await this.one<Record<string, unknown>>(
      `SELECT ${AUTO_SESSION_COLUMNS} FROM auto_bet_sessions WHERE id = $1`, [id]);
    return row ? mapAutoSession(row) : null;
  }

  async listAutoSessions(userId: string): Promise<AutoBetSessionRow[]> {
    const res = await this.pool.query<Record<string, unknown>>(
      `SELECT ${AUTO_SESSION_COLUMNS} FROM auto_bet_sessions
       WHERE user_id = $1 ORDER BY created_at DESC, id`, [userId]);
    return res.rows.map(mapAutoSession);
  }

  async listActiveAutoSessions(): Promise<AutoBetSessionRow[]> {
    const res = await this.pool.query<Record<string, unknown>>(
      `SELECT ${AUTO_SESSION_COLUMNS} FROM auto_bet_sessions WHERE status = 'active'`, []);
    return res.rows.map(mapAutoSession);
  }

  async listAutoSessionsForRound(roundId: string): Promise<AutoBetSessionRow[]> {
    const res = await this.pool.query<Record<string, unknown>>(
      `SELECT ${AUTO_SESSION_COLUMNS} FROM auto_bet_sessions WHERE last_round_id = $1`, [roundId]);
    return res.rows.map(mapAutoSession);
  }

  async claimAutoSessionRound(id: string, roundId: string): Promise<AutoBetSessionRow | null> {
    const row = await this.one<Record<string, unknown>>(
      `UPDATE auto_bet_sessions SET last_round_id = $2, updated_at = now()
       WHERE id = $1 AND status = 'active' AND (last_round_id IS NULL OR last_round_id <> $2)
       RETURNING ${AUTO_SESSION_COLUMNS}`, [id, roundId]);
    return row ? mapAutoSession(row) : null;
  }

  async releaseAutoSessionRound(id: string, roundId: string): Promise<void> {
    await this.pool.query(
      `UPDATE auto_bet_sessions SET last_round_id = NULL, updated_at = now()
       WHERE id = $1 AND last_round_id = $2 AND status = 'active'`, [id, roundId]);
  }

  async completeAutoSessionRound(
    id: string, roundId: string, roundProfit: Money,
  ): Promise<AutoBetSessionRow | null> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const found = await client.query<Record<string, unknown>>(
        `SELECT ${AUTO_SESSION_COLUMNS} FROM auto_bet_sessions WHERE id = $1 FOR UPDATE`, [id]);
      const current = found.rows[0] ? mapAutoSession(found.rows[0]) : null;
      if (!current) {
        await client.query("ROLLBACK");
        return null;
      }
      if (current.accountedRoundId === roundId) {
        await client.query("COMMIT");
        return current;
      }
      const profit = toMoney(toDecimal(current.profit).plus(toDecimal(roundProfit)));
      const played = current.roundsPlayed + 1;
      const remaining = Math.max(0, current.roundsRemaining - 1);
      const stopOnLoss = current.stopOnLoss && toDecimal(profit).lt(0);
      const stopProfit = current.stopProfit !== null && toDecimal(profit).gte(toDecimal(current.stopProfit));
      // Alternate web shape. `balanceBelow` / `totalLossLimit` are loss floors
      // on cumulative net; `singleWinAbove` is a one-round win threshold.
      const balanceFloor = current.balanceBelow !== null && toDecimal(profit).lte(toDecimal(current.balanceBelow).neg());
      const lossLimit = current.totalLossLimit !== null && toDecimal(profit).lte(toDecimal(current.totalLossLimit).neg());
      const singleWin = current.singleWinAbove !== null && toDecimal(roundProfit).gte(toDecimal(current.singleWinAbove));
      const next: AutoBetStatus = remaining === 0 ? "completed"
        : stopOnLoss || stopProfit || balanceFloor || lossLimit || singleWin ? "stopped" : "active";
      const reason = remaining === 0 ? "rounds_exhausted"
        : lossLimit ? "total_loss_limit"
        : balanceFloor ? "balance_below"
        : singleWin ? "single_win_above"
        : stopOnLoss ? "stop_on_loss"
        : stopProfit ? "stop_profit" : null;
      const updated = await client.query<Record<string, unknown>>(
        `UPDATE auto_bet_sessions
         SET profit = $2, rounds_played = $3, rounds_remaining = $4, accounted_round_id = $5,
             status = $6, stopped_at = CASE WHEN $6 = 'active' THEN NULL ELSE now() END,
             updated_at = now()
         WHERE id = $1 AND status = 'active' AND accounted_round_id IS DISTINCT FROM $5
         RETURNING ${AUTO_SESSION_COLUMNS}`,
        [id, profit, played, remaining, roundId, next],
      );
      const row = updated.rows[0];
      if (row) {
        await client.query(
          `INSERT INTO auto_session_transition_audit (id, session_id, from_status, to_status, reason)
           VALUES ($1, $2, $3, $4, $5)`,
          [randomUUID(), id, current.status, next, reason],
        );
      }
      await client.query("COMMIT");
      return row ? mapAutoSession(row) : null;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async stopAutoSession(
    id: string, status: Exclude<AutoBetStatus, "active">, reason: string,
  ): Promise<AutoBetSessionRow | null> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const found = await client.query<{ status: AutoBetStatus }>(
        "SELECT status FROM auto_bet_sessions WHERE id = $1 FOR UPDATE", [id]);
      const from = found.rows[0]?.status;
      if (!from) {
        await client.query("ROLLBACK");
        return null;
      }
      const updated = await client.query<Record<string, unknown>>(
        `UPDATE auto_bet_sessions SET status = $2, stopped_at = now(), updated_at = now()
         WHERE id = $1 AND status = 'active'
         RETURNING ${AUTO_SESSION_COLUMNS}`, [id, status]);
      const row = updated.rows[0];
      if (row) {
        await client.query(
          `INSERT INTO auto_session_transition_audit (id, session_id, from_status, to_status, reason)
           VALUES ($1, $2, $3, $4, $5)`,
          [randomUUID(), id, from, status, reason],
        );
      }
      await client.query("COMMIT");
      return row ? mapAutoSession(row) : null;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async listAutoSessionTransitions(sessionId: string): Promise<AutoSessionTransitionAuditRow[]> {
    const res = await this.pool.query<AutoSessionTransitionAuditRow>(
      `SELECT id, session_id AS "entityId", from_status AS "fromStatus", to_status AS "toStatus",
              reason, created_at AS "createdAt"
       FROM auto_session_transition_audit WHERE session_id = $1 ORDER BY created_at, id`, [sessionId]);
    return res.rows;
  }

  async addInstantPayout(input: Omit<InstantPayoutRow, "createdAt">): Promise<void> {
    // ON CONFLICT DO NOTHING: a concurrent replay and the original request may
    // both notice the same failed credit; the row describes one debt, not two.
    await this.pool.query(
      `INSERT INTO instant_payouts (bet_id, user_id, game, amount, multiplier, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (bet_id) DO NOTHING`,
      [input.betId, input.userId, input.game, input.amount, input.multiplier, input.idempotencyKey],
    );
  }

  async getInstantPayout(betId: string): Promise<InstantPayoutRow | null> {
    return this.one<InstantPayoutRow>(
      `SELECT bet_id AS "betId", user_id AS "userId", game, amount, multiplier,
              idempotency_key AS "idempotencyKey", created_at AS "createdAt"
       FROM instant_payouts WHERE bet_id = $1`,
      [betId],
    );
  }

  async listInstantPayouts(limit: number): Promise<InstantPayoutRow[]> {
    const res = await this.pool.query<InstantPayoutRow>(
      `SELECT bet_id AS "betId", user_id AS "userId", game, amount, multiplier,
              idempotency_key AS "idempotencyKey", created_at AS "createdAt"
       FROM instant_payouts ORDER BY created_at LIMIT $1`,
      [limit],
    );
    return res.rows;
  }

  async deleteInstantPayout(betId: string): Promise<void> {
    await this.pool.query(`DELETE FROM instant_payouts WHERE bet_id = $1`, [betId]);
  }

  async insertBlackjackHand(input: InsertBlackjackHandInput): Promise<BlackjackHandRow> {
    return this.one<BlackjackHandRow>(
      `WITH inserted AS (
         INSERT INTO blackjack_hands
           (id, user_id, game_id, round_id, bet_id, amount, player_cards, dealer_cards, deck_index,
            server_seed_id, client_seed, nonce, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10, $11, $12, $13)
         RETURNING *
       )
       SELECT ${BLACKJACK_COLUMNS}
       FROM inserted h JOIN server_seeds s ON s.id = h.server_seed_id`,
      [
        input.id,
        input.userId,
        input.gameId,
        input.roundId,
        input.betId,
        input.amount,
        JSON.stringify(input.playerCards),
        JSON.stringify(input.dealerCards),
        input.deckIndex,
        input.serverSeedId,
        input.clientSeed,
        input.nonce,
        input.idempotencyKey,
      ],
    ).then((r) => r as BlackjackHandRow);
  }

  async getBlackjackHand(id: string): Promise<BlackjackHandRow | null> {
    return this.one<BlackjackHandRow>(
      `SELECT ${BLACKJACK_COLUMNS}
       FROM blackjack_hands h JOIN server_seeds s ON s.id = h.server_seed_id
       WHERE h.id = $1`,
      [id],
    );
  }

  async findBlackjackHandByIdempotencyKey(key: string, userId: string): Promise<BlackjackHandRow | null> {
    // Scope the replay to its owner. Idempotency keys are client-supplied, so
    // looking up by key alone let one player replay another player's hand --
    // cards, stake, payout and seeds in the response -- simply by reusing the
    // key. Bet replays already carry the user id; blackjack must too.
    return this.one<BlackjackHandRow>(
      `SELECT ${BLACKJACK_COLUMNS}
       FROM blackjack_hands h JOIN server_seeds s ON s.id = h.server_seed_id
       WHERE h.idempotency_key = $1 AND h.user_id = $2`,
      [key, userId],
    );
  }

  async updateBlackjackHand(
    id: string,
    expectedDeckIndex: number,
    next: BlackjackHandUpdate,
  ): Promise<BlackjackHandRow | null> {
    return this.one<BlackjackHandRow>(
      `WITH updated AS (
         UPDATE blackjack_hands
         SET player_cards = $3::jsonb,
             dealer_cards = $4::jsonb,
             deck_index = $5,
             status = $6,
             result = $7,
             multiplier = $8,
             payout = $9,
             settled_at = $10,
             updated_at = now()
         WHERE id = $1 AND status = 'player_turn' AND deck_index = $2
         RETURNING *
       )
       SELECT ${BLACKJACK_COLUMNS}
       FROM updated h JOIN server_seeds s ON s.id = h.server_seed_id`,
      [
        id,
        expectedDeckIndex,
        JSON.stringify(next.playerCards),
        JSON.stringify(next.dealerCards),
        next.deckIndex,
        next.status,
        next.result,
        next.multiplier,
        next.payout,
        next.settledAt,
      ],
    );
  }

  async setBlackjackPayoutDelivered(id: string, delivered: boolean): Promise<void> {
    await this.pool.query(
      `UPDATE blackjack_hands SET payout_delivered = $2, updated_at = now() WHERE id = $1`,
      [id, delivered],
    );
  }

  async claimBlackjackPayoutDelivered(id: string): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE blackjack_hands SET payout_delivered = true, updated_at = now()
       WHERE id = $1 AND payout_delivered = false`,
      [id],
    );
    return res.rowCount === 1;
  }

  async getPokerTable(id: string): Promise<PokerTableRow | null> {
    return this.one<PokerTableRow>(`SELECT ${POKER_COLUMNS} FROM poker_tables WHERE id = $1`, [id]);
  }

  async insertPokerTable(input: InsertPokerTableInput): Promise<PokerTableRow> {
    // a duplicate id raises the unique violation rather than returning the
    // row: the caller that raced on the fixed id re-reads, which is the same
    // protocol the ledger-round creation follows
    return this.one<PokerTableRow>(
      `INSERT INTO poker_tables (id, state, version, server_seed_id, client_seed, nonce, installment)
       VALUES ($1, $2::jsonb, 0, $3, $4, 0, 0)
       RETURNING ${POKER_COLUMNS}`,
      [input.id, JSON.stringify(input.state), input.serverSeedId, input.clientSeed],
    ).then((r) => {
      if (!r) throw new Error("poker table insert returned no row");
      return r;
    });
  }

  async claimPokerTable(input: ClaimPokerTableInput): Promise<PokerTableRow | null> {
    // the WHERE version = ... predicate is the whole guard: two requests that
    // read version 7 both offer a write, and the second finds no row
    return this.one<PokerTableRow>(
      `UPDATE poker_tables
       SET state = $3::jsonb, version = version + 1, installment = $4, settled_at = $5, updated_at = now()
       WHERE id = $1 AND version = $2
       RETURNING ${POKER_COLUMNS}`,
      [input.id, input.expectedVersion, JSON.stringify(input.state), input.installment, input.settledAt],
    );
  }

  async setPokerSettled(id: string): Promise<void> {
    // `AND settled_at IS NULL` keeps a retry from moving the marker of a hand
    // that is already closed
    await this.pool.query(`UPDATE poker_tables SET settled_at = now() WHERE id = $1 AND settled_at IS NULL`, [id]);
  }

  async getConfig(key: string): Promise<unknown | null> {
    const row = await this.one<{ value: unknown }>("SELECT value FROM platform_config WHERE key = $1", [key]);
    return row?.value ?? null;
  }

  async setConfig(key: string, value: unknown): Promise<void> {
    await this.pool.query(
      `INSERT INTO platform_config (key, value) VALUES ($1, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [key, JSON.stringify(value)],
    );
  }

  async mirrorAdminConfig(keys: readonly string[]): Promise<number> {
    try {
      // The admin service is the authority. A value changed while this process
      // was down has no live event to replay, so startup copies the authoritative
      // rows into the local mirror before any engine or route reads it.
      const res = await this.pool.query(
        `INSERT INTO platform_config (key, value, updated_at)
         SELECT key, value, now() FROM admin.platform_config WHERE key = ANY($1::text[])
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        [[...keys]],
      );
      return res.rowCount ?? 0;
    } catch (err) {
      // A deployment that has not migrated admin yet still boots with the
      // game-local defaults. Every other failure must surface: silently
      // serving stale financial limits is worse than a loud failed start.
      const code = (err as { code?: string }).code;
      if (code === "42P01" || code === "3F000") return 0;
      throw err;
    }
  }
}

// ---- PostgreSQL numeric columns come back as strings/lookups; tidy for domain use ----
export { numToMoney };
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { Money } from "@gp/shared-types";
import { serverSeedHash } from "@gp/shared-types";
import type { TableState } from "./poker-table.js";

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
  clientSeed: string;
  nonce: string;
  idempotencyKey: string;
  settledAt: string | null;
  createdAt: string;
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
  setRoundStatus(id: string, status: RoundRow["status"], extra?: { startedAt?: string; endedAt?: string }): Promise<void>;
  listRecentRounds(gameId: number, limit: number): Promise<RoundRow[]>;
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
   */
  claimBetCashout(betId: string, multiplier: Money, payout: Money, roundId: string): Promise<{ cashoutMultiplier: Money; payout: Money } | null>;
  /**
   * Undo a claim whose payout then failed, so the bet stays cashable.
   *
   * Guarded on both the status and the exact multiplier this caller wrote, so a rollback
   * can never clear a settlement some other request has since made.
   */
  releaseBetCashout(betId: string, multiplier: Money): Promise<void>;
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
  claimBetCancel(betId: string, roundId: string): Promise<boolean>;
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

  async setRoundStatus(id: string, status: RoundRow["status"], extra?: { startedAt?: string; endedAt?: string }): Promise<void> {
    const started = extra?.startedAt ?? (status === "running" ? "now()" : null);
    await this.pool.query(
      `UPDATE game_rounds SET status = $2, started_at = COALESCE($3, started_at), ended_at = $4 WHERE id = $1`,
      [
        id,
        status,
        status === "running" ? (started ?? "now()") : null,
        status === "crashed" || status === "settled" ? "now()" : null,
      ],
    );
  }

  async listRecentRounds(gameId: number, limit: number): Promise<RoundRow[]> {
    const res = await this.pool.query<RoundRow>(
      `SELECT id, game_id AS "gameId", round_number AS "roundNumber", server_seed_id AS "serverSeedId",
              seed_hash AS "seedHash", client_seed AS "clientSeed", nonce, crash_point AS "crashPoint",
              status, started_at AS "startedAt", ended_at AS "endedAt", created_at AS "createdAt"
       FROM game_rounds WHERE game_id = $1 ORDER BY round_number DESC LIMIT $2`,
      [gameId, limit],
    );
    return res.rows;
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
    // The lease lets a *dead* claimant be retried without letting a live one be
    // stolen. Bets use conditional claims too, so even a stale lease that races
    // a slow worker cannot refund or settle a bet twice.
    return this.one<RoundRow>(
      `UPDATE game_rounds SET status = 'settling', reconcile_claim_at = now()
       WHERE id = $1 AND (
         status IN ('waiting', 'running', 'crashed')
         OR (status = 'settling' AND reconcile_claim_at < now() - interval '30 seconds')
       )
       RETURNING id, game_id AS "gameId", round_number AS "roundNumber", server_seed_id AS "serverSeedId",
                 seed_hash AS "seedHash", client_seed AS "clientSeed", nonce, crash_point AS "crashPoint",
                 status, started_at AS "startedAt", ended_at AS "endedAt", created_at AS "createdAt",
                 reconcile_claim_at AS "reconcileClaimAt"`,
      [id],
    );
  }

  async finishRoundClaim(id: string): Promise<void> {
    await this.pool.query(
      `UPDATE game_rounds SET status = 'settled', reconcile_claim_at = NULL WHERE id = $1 AND status = 'settling'`,
      [id],
    );
  }

  async releaseRoundClaim(id: string, status: "waiting" | "running" | "crashed"): Promise<void> {
    // Only the status changes: restoring started_at/ended_at through the generic
    // setter would erase the crash marker that decides how placed bets settle.
    await this.pool.query(
      `UPDATE game_rounds SET status = $2, reconcile_claim_at = NULL WHERE id = $1 AND status = 'settling'`,
      [id, status],
    );
  }

  async insertBet(input: InsertBetInput): Promise<BetRow> {
    return this.one<BetRow>(
      `INSERT INTO bets (id, user_id, round_id, game_id, amount, auto_cashout, client_seed, nonce, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, user_id AS "userId", round_id AS "roundId", game_id AS "gameId", amount AS "amount",
                 auto_cashout AS "autoCashout", cashout_multiplier AS "cashoutMultiplier", payout,
                 status, client_seed AS "clientSeed", nonce, idempotency_key AS "idempotencyKey",
                 settled_at AS "settledAt", created_at AS "createdAt"`,
      [input.id, input.userId, input.roundId, input.gameId, input.amount, input.autoCashout, input.clientSeed, input.nonce, input.idempotencyKey],
    ).then((r) => r as BetRow);
  }

  async insertBetIfWaiting(input: InsertBetInput): Promise<BetRow | null> {
    // One statement: Postgres cannot advance the round between the status read
    // and the insert because both happen in the same snapshot. A concurrent
    // status UPDATE commits after this statement sees the old row (or makes it
    // wait and re-check), so a bet can only ever be recorded for a round that
    // was WAITING at the instant the row was written.
    return this.one<BetRow>(
      `INSERT INTO bets (id, user_id, round_id, game_id, amount, auto_cashout, client_seed, nonce, idempotency_key)
       SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9
       FROM game_rounds
       WHERE id = $3 AND status = 'waiting'
       RETURNING id, user_id AS "userId", round_id AS "roundId", game_id AS "gameId", amount,
                 auto_cashout AS "autoCashout", cashout_multiplier AS "cashoutMultiplier", payout,
                 status, client_seed AS "clientSeed", nonce, idempotency_key AS "idempotencyKey",
                 settled_at AS "settledAt", created_at AS "createdAt"`,
      [input.id, input.userId, input.roundId, input.gameId, input.amount, input.autoCashout, input.clientSeed, input.nonce, input.idempotencyKey],
    );
  }

  async getBet(id: string): Promise<BetRow | null> {
    return this.one<BetRow>(
      `SELECT id, user_id AS "userId", round_id AS "roundId", game_id AS "gameId", amount AS "amount",
              auto_cashout AS "autoCashout", cashout_multiplier AS "cashoutMultiplier", payout,
              status, client_seed AS "clientSeed", nonce, idempotency_key AS "idempotencyKey",
              settled_at AS "settledAt", created_at AS "createdAt"
       FROM bets WHERE id = $1`,
      [id],
    );
  }

  async findBetByIdempotencyKey(key: string, userId: string): Promise<BetRow | null> {
    // Scoped by owner: a client-supplied key is not a secret, and returning a
    // bet that belongs to another player leaks their stake, seeds and outcome.
    return this.one<BetRow>(
      `SELECT id, user_id AS "userId", round_id AS "roundId", game_id AS "gameId", amount AS "amount",
              auto_cashout AS "autoCashout", cashout_multiplier AS "cashoutMultiplier", payout,
              status, client_seed AS "clientSeed", nonce, idempotency_key AS "idempotencyKey",
              settled_at AS "settledAt", created_at AS "createdAt"
       FROM bets WHERE idempotency_key = $1 AND user_id = $2`,
      [key, userId],
    );
  }

  async listRoundBets(roundId: string): Promise<BetRow[]> {
    const res = await this.pool.query<BetRow>(
      `SELECT id, user_id AS "userId", round_id AS "roundId", game_id AS "gameId", amount AS "amount",
              auto_cashout AS "autoCashout", cashout_multiplier AS "cashoutMultiplier", payout,
              status, client_seed AS "clientSeed", nonce, idempotency_key AS "idempotencyKey",
              settled_at AS "settledAt", created_at AS "createdAt"
       FROM bets WHERE round_id = $1`,
      [roundId],
    );
    return res.rows;
  }

  async claimBetCashout(betId: string, multiplier: Money, payout: Money, roundId: string): Promise<{ cashoutMultiplier: Money; payout: Money } | null> {
    const res = await this.pool.query<{ cashout_multiplier: Money; payout: Money }>(
      `UPDATE bets SET status = 'cashed_out', cashout_multiplier = $2, payout = $3, settled_at = now()
       WHERE id = $1 AND status = 'placed' AND round_id = $4
       RETURNING cashout_multiplier, payout`,
      [betId, multiplier, payout, roundId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return { cashoutMultiplier: row.cashout_multiplier, payout: row.payout };
  }

  async releaseBetCashout(betId: string, multiplier: Money): Promise<void> {
    await this.pool.query(
      `UPDATE bets SET status = 'placed', cashout_multiplier = NULL, payout = 0, settled_at = NULL
       WHERE id = $1 AND status = 'cashed_out' AND cashout_multiplier = $2`,
      [betId, multiplier],
    );
  }

  async setBetCashout(betId: string, multiplier: Money, payout: Money): Promise<void> {
    await this.pool.query(
      `UPDATE bets SET status = 'cashed_out', cashout_multiplier = $2, payout = $3, settled_at = now() WHERE id = $1`,
      [betId, multiplier, payout],
    );
  }

  async setBetLost(betId: string): Promise<void> {
    await this.pool.query(`UPDATE bets SET status = 'lost', payout = 0, settled_at = now() WHERE id = $1`, [betId]);
  }

  async claimBetLost(betId: string): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE bets SET status = 'lost', payout = 0, settled_at = now() WHERE id = $1 AND status = 'placed'`,
      [betId],
    );
    return res.rowCount === 1;
  }

  async claimBetCancel(betId: string, roundId: string): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE bets SET status = 'cancelled', payout = 0, settled_at = now()
       WHERE id = $1 AND status = 'placed' AND round_id = $2`,
      [betId, roundId],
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
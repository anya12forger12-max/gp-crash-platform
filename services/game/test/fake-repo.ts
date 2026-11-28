import { randomUUID } from "node:crypto";
import type {
  GameRepository,
  GameRow,
  ServerSeedRow,
  UserSeedRow,
  RoundRow,
  BetRow,
  BetCursor,
  CreateRoundInput,
  InsertBetInput,
  BlackjackHandRow,
  InsertBlackjackHandInput,
  BlackjackHandUpdate,
  PokerTableRow,
  InsertPokerTableInput,
  ClaimPokerTableInput,
} from "../src/repo.js";
import type { Money } from "@gp/shared-types";
import { serverSeedHash, toDecimal, toMoney } from "@gp/shared-types";

/** numeric(20,8) reads back at fixed precision, so the fake stores it that way. */
const money8 = (value: Money): Money => toDecimal(value).toFixed(8);

let seq = 0;
const nextId = (): string => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
const now = (): string => new Date().toISOString();

/** The error shape the game service treats as a unique violation (pg code 23505). */
function uniqueViolation(): Error & { code: string } {
  const err = new Error("duplicate key value violates unique constraint") as Error & { code: string };
  err.code = "23505";
  return err;
}

export class FakeGameRepository implements GameRepository {
  games: GameRow[] = [
    { id: 1, code: "crash", name: "Crash", enabled: true },
    { id: 2, code: "slot", name: "Reel Slots", enabled: true },
  ];
  serverSeeds: ServerSeedRow[] = [];
  userSeeds: UserSeedRow[] = [];
  rounds: RoundRow[] = [];
  bets: BetRow[] = [];
  config: Map<string, unknown> = new Map([
    ["min_bet", "1"],
    ["max_bet", "1000000"],
    ["max_payout", "1000000"],
    ["house_edge", "0.01"],
    ["betting_window_ms", "5000"],
    ["tick_interval_ms", "100"],
  ]);

  async listGames(): Promise<GameRow[]> {
    return [...this.games];
  }

  async getGameByCode(code: string): Promise<GameRow | null> {
    return this.games.find((g) => g.code === code) ?? null;
  }

  async createServerSeed(seed: string): Promise<ServerSeedRow> {
    const row: ServerSeedRow = {
      id: randomUUID(),
      seed,
      seedHash: serverSeedHash(seed),
      revealed: false,
      revealedAt: null,
      createdAt: now(),
    };
    this.serverSeeds.push(row);
    return row;
  }

  async getActiveServerSeed(): Promise<ServerSeedRow | null> {
    return (
      this.serverSeeds
        .filter((s) => !s.revealed)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null
    );
  }

  async getServerSeed(id: string): Promise<ServerSeedRow | null> {
    return this.serverSeeds.find((s) => s.id === id) ?? null;
  }

  async revealServerSeed(id: string): Promise<void> {
    const seed = this.serverSeeds.find((s) => s.id === id);
    if (seed) {
      seed.revealed = true;
      seed.revealedAt = now();
    }
  }

  async getUserSeed(userId: string, serverSeedId: string): Promise<UserSeedRow | null> {
    return (
      this.userSeeds
        .filter((s) => s.userId === userId && s.serverSeedId === serverSeedId && s.active)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null
    );
  }

  async getUserSeeds(userId: string): Promise<UserSeedRow[]> {
    return this.userSeeds.filter((s) => s.userId === userId);
  }

  async getOrCreateUserSeed(userId: string, serverSeedId: string, clientSeed: string, nonce: string): Promise<UserSeedRow> {
    const existing = await this.getUserSeed(userId, serverSeedId);
    if (existing) return existing;
    const row: UserSeedRow = {
      id: nextId(),
      userId,
      serverSeedId,
      clientSeed,
      nonce,
      active: true,
      createdAt: now(),
    };
    this.userSeeds.push(row);
    return row;
  }

  async setUserSeedClientSeed(userId: string, serverSeedId: string, clientSeed: string): Promise<UserSeedRow> {
    return this.getOrCreateUserSeed(userId, serverSeedId, clientSeed, "0");
  }

  async nextUserSeedNonce(userId: string, serverSeedId: string): Promise<string> {
    const existing = await this.getUserSeed(userId, serverSeedId);
    if (!existing) {
      await this.getOrCreateUserSeed(userId, serverSeedId, "changeme", "0");
      return "1";
    }
    const next = String(Number(existing.nonce) + 1);
    existing.nonce = next;
    return next;
  }

  async createRound(input: CreateRoundInput): Promise<RoundRow> {
    const row: RoundRow = {
      id: input.id,
      gameId: input.gameId,
      roundNumber: input.roundNumber,
      serverSeedId: input.serverSeedId,
      seedHash: input.seedHash,
      clientSeed: input.clientSeed,
      nonce: input.nonce,
      crashPoint: input.crashPoint,
      status: "waiting",
      startedAt: null,
      endedAt: null,
      createdAt: now(),
    };
    this.rounds.push(row);
    return row;
  }

  async getRound(id: string): Promise<RoundRow | null> {
    return this.rounds.find((r) => r.id === id) ?? null;
  }

  /**
   * The most recent round of the given game, by round number -- ignoring
   * other games. A fake that returns a constant regardless of gameId would
   * mask a caller that looks up the wrong game's round, which is exactly
   * the cross-game attribution bug the slot route had.
   */
  async getLatestRoundId(gameId: number): Promise<string | null> {
    const mine = this.rounds.filter((r) => r.gameId === gameId);
    if (!mine.length) return null;
    return mine.sort((a, b) => Number(b.roundNumber) - Number(a.roundNumber))[0]!.id;
  }

  async getLatestRoundNumber(gameId: number): Promise<string> {
    const numbers = this.rounds.filter((r) => r.gameId === gameId).map((r) => Number(r.roundNumber));
    return numbers.length ? String(Math.max(...numbers)) : "0";
  }

  async setRoundStatus(id: string, status: RoundRow["status"], extra?: { startedAt?: string; endedAt?: string }): Promise<void> {
    const round = this.rounds.find((r) => r.id === id);
    if (!round) return;
    round.status = status;
    if (extra?.startedAt) round.startedAt = extra.startedAt;
    if (extra?.endedAt) round.endedAt = extra.endedAt;
    if ((status === "crashed" || status === "settled") && !round.endedAt) round.endedAt = now();
  }

  async listRecentRounds(gameId: number, limit: number): Promise<RoundRow[]> {
    // mirrors the query in PgRepo: only finished rounds are public history,
    // because an active round's crash point must never be exposed there
    return this.rounds
      .filter((r) => r.gameId === gameId && (r.status === "crashed" || r.status === "settled"))
      .sort((a, b) => Number(b.roundNumber) - Number(a.roundNumber))
      .slice(0, limit);
  }

  async listRoundsCursor(
    gameId: number,
    cursor: BetCursor | null,
    limit: number,
  ): Promise<{ items: RoundRow[]; nextCursor: BetCursor | null }> {
    const rows = this.rounds
      .filter((r) => r.gameId === gameId && (r.status === "crashed" || r.status === "settled"))
      .filter((r) => !cursor || r.createdAt < cursor.createdAt || (r.createdAt === cursor.createdAt && r.id < cursor.id))
      .sort((a, b) => (a.createdAt === b.createdAt ? b.id.localeCompare(a.id) : b.createdAt.localeCompare(a.createdAt)));
    const items = rows.slice(0, limit);
    const last = items[items.length - 1];
    return {
      items,
      nextCursor: rows.length > limit && last ? { createdAt: last.createdAt, id: last.id } : null,
    };
  }

  /** Set to make the next inserts throw, emulating a database failure mid-placement. */
  failInserts = false;

  async insertBet(input: InsertBetInput): Promise<BetRow> {
    if (this.failInserts) throw new Error("simulated insert failure");
    // bets has a primary key on id and a unique idempotency key; a duplicate
    // request that lost the wallet race must see the same violation Postgres
    // raises so the route can replay the winner instead of recording a twin
    if (this.bets.some((b) => b.id === input.id || b.idempotencyKey === input.idempotencyKey)) {
      throw uniqueViolation();
    }
    const row: BetRow = {
      id: input.id,
      userId: input.userId,
      roundId: input.roundId,
      gameId: input.gameId,
      amount: toMoney(input.amount),
      autoCashout: input.autoCashout,
      cashoutMultiplier: null,
      payout: toMoney(0),
      status: "placed",
      clientSeed: input.clientSeed,
      nonce: input.nonce,
      idempotencyKey: input.idempotencyKey,
      settledAt: null,
      createdAt: now(),
    };
    this.bets.push(row);
    return row;
  }

  async getBet(id: string): Promise<BetRow | null> {
    return this.bets.find((b) => b.id === id) ?? null;
  }

  async findBetByIdempotencyKey(key: string, userId: string): Promise<BetRow | null> {
    return this.bets.find((b) => b.idempotencyKey === key && b.userId === userId) ?? null;
  }

  async listRoundBets(roundId: string): Promise<BetRow[]> {
    return this.bets.filter((b) => b.roundId === roundId);
  }

  async listUserBets(
    userId: string,
    cursor: BetCursor | null,
    limit: number,
  ): Promise<{ items: BetRow[]; nextCursor: BetCursor | null }> {
    const rows = this.bets
      .filter((b) => b.userId === userId)
      .filter((b) => !cursor || b.createdAt < cursor.createdAt || (b.createdAt === cursor.createdAt && b.id < cursor.id))
      .sort((a, b) => (a.createdAt === b.createdAt ? b.id.localeCompare(a.id) : b.createdAt.localeCompare(a.createdAt)));
    const items = rows.slice(0, limit);
    const last = items[items.length - 1];
    return {
      items,
      nextCursor: rows.length > limit && last ? { createdAt: last.createdAt, id: last.id } : null,
    };
  }

  async listTopSettledBets(limit: number): Promise<BetRow[]> {
    return this.bets
      .filter((b) => b.status === "cashed_out" && b.cashoutMultiplier !== null)
      .sort((a, b) => {
        const mul = toDecimal(b.cashoutMultiplier ?? "0").comparedTo(toDecimal(a.cashoutMultiplier ?? "0"));
        if (mul !== 0) return mul;
        const payout = toDecimal(b.payout).comparedTo(toDecimal(a.payout));
        return payout !== 0 ? payout : b.createdAt.localeCompare(a.createdAt);
      })
      .slice(0, limit);
  }

  async setBetCashout(betId: string, multiplier: Money, payout: Money): Promise<void> {
    const bet0 = this.bets.find((b) => b.id === betId);
    if (bet0 && bet0.status === "placed") {
      bet0.status = "cashed_out";
      bet0.cashoutMultiplier = multiplier;
      bet0.payout = payout;
      bet0.settledAt = now();
    }
  }

  async claimBetCashout(
    betId: string,
    multiplier: Money,
    payout: Money,
    expectedRoundId?: string,
  ): Promise<{ cashoutMultiplier: Money; payout: Money } | null> {
    const b = this.bets.find((x) => x.id === betId);
    // mirrors the SQL predicate: only a bet still `placed` in the round whose
    // multiplier was used can be claimed, so neither a second cash-out nor a
    // stale bet from an older round can overwrite the recorded payout
    if (!b || b.status !== "placed" || (expectedRoundId && b.roundId !== expectedRoundId)) return null;
    b.status = "cashed_out";
    b.cashoutMultiplier = multiplier;
    b.payout = payout;
    b.settledAt = now();
    return { cashoutMultiplier: multiplier, payout };
  }

  async releaseBetCashout(betId: string, multiplier: Money, expectedRoundId?: string): Promise<void> {
    const b = this.bets.find((x) => x.id === betId);
    if (b && b.status === "cashed_out" && b.cashoutMultiplier === multiplier && (!expectedRoundId || b.roundId === expectedRoundId)) {
      b.status = "placed";
      b.cashoutMultiplier = null;
      b.payout = "0.00000000";
    }
  }


  async setBetLost(betId: string): Promise<void> {
    const bet = this.bets.find((b) => b.id === betId);
    if (bet && bet.status === "placed") {
      bet.status = "lost";
      bet.payout = toMoney(0);
      bet.settledAt = now();
    }
  }

  async claimBetLost(betId: string): Promise<boolean> {
    const bet = this.bets.find((b) => b.id === betId);
    // mirrors the SQL predicate: only a bet still `placed` can be claimed, so a
    // settlement retried after a failed credit cannot publish the loss twice
    if (!bet || bet.status !== "placed") return false;
    bet.status = "lost";
    // padded, as a NUMERIC(20,8) column returns it
    bet.payout = "0.00000000";
    bet.settledAt = now();
    return true;
  }

  async claimBetCancel(betId: string): Promise<boolean> {
    const bet = this.bets.find((b) => b.id === betId);
    // mirrors the SQL predicate: only a bet still `placed` can be claimed, which is what
    // keeps a duplicate cancel from releasing the round's exposure twice
    if (!bet || bet.status !== "placed") return false;
    bet.status = "cancelled";
    bet.payout = toMoney(0);
    bet.settledAt = now();
    return true;
  }

  async releaseBetCancel(betId: string): Promise<void> {
    const bet = this.bets.find((b) => b.id === betId);
    if (bet && bet.status === "cancelled") {
      bet.status = "placed";
      bet.settledAt = null;
    }
  }

  async setBetCancelled(betId: string): Promise<void> {
    const bet = this.bets.find((b) => b.id === betId);
    if (bet) {
      bet.status = "cancelled";
      bet.payout = toMoney(0);
      bet.settledAt = now();
    }
  }

  blackjackHands: BlackjackHandRow[] = [];

  async insertBlackjackHand(input: InsertBlackjackHandInput): Promise<BlackjackHandRow> {
    // mirrors the unique idempotency key on blackjack_hands: the loser of a
    // double-tap must hit this and replay, not insert a second hand
    if (
      this.blackjackHands.some((h) => h.id === input.id || h.idempotencyKey === input.idempotencyKey)
    ) {
      throw uniqueViolation();
    }
    const row: BlackjackHandRow = {
      id: input.id,
      userId: input.userId,
      gameId: input.gameId,
      roundId: input.roundId,
      betId: input.betId,
      amount: money8(input.amount),
      status: "player_turn",
      playerCards: [...input.playerCards],
      dealerCards: [...input.dealerCards],
      deckIndex: input.deckIndex,
      result: null,
      multiplier: null,
      payout: money8("0"),
      payoutDelivered: false,
      serverSeedId: input.serverSeedId,
      serverSeedHash: this.serverSeeds.find((s) => s.id === input.serverSeedId)?.seedHash ?? "",
      clientSeed: input.clientSeed,
      nonce: input.nonce,
      idempotencyKey: input.idempotencyKey,
      settledAt: null,
      createdAt: now(),
      updatedAt: now(),
    };
    this.blackjackHands.push(row);
    return row;
  }

  async getBlackjackHand(id: string): Promise<BlackjackHandRow | null> {
    return this.blackjackHands.find((h) => h.id === id) ?? null;
  }

  async findBlackjackHandByIdempotencyKey(key: string, userId: string): Promise<BlackjackHandRow | null> {
    return this.blackjackHands.find((h) => h.idempotencyKey === key && h.userId === userId) ?? null;
  }

  async updateBlackjackHand(
    id: string,
    expectedDeckIndex: number,
    next: BlackjackHandUpdate,
  ): Promise<BlackjackHandRow | null> {
    const hand = this.blackjackHands.find((h) => h.id === id);
    // mirrors the SQL predicate: only a hand still waiting at the expected shoe
    // position may be changed, so concurrent hits/stands cannot both win
    if (!hand || hand.status !== "player_turn" || hand.deckIndex !== expectedDeckIndex) return null;
    hand.playerCards = [...next.playerCards];
    hand.dealerCards = [...next.dealerCards];
    hand.deckIndex = next.deckIndex;
    hand.status = next.status;
    hand.result = next.result;
    hand.multiplier = next.multiplier;
    hand.payout = money8(next.payout);
    hand.settledAt = next.settledAt;
    hand.updatedAt = now();
    return hand;
  }

  async setBlackjackPayoutDelivered(id: string, delivered: boolean): Promise<void> {
    const hand = this.blackjackHands.find((h) => h.id === id);
    if (hand) {
      hand.payoutDelivered = delivered;
      hand.updatedAt = now();
    }
  }

  pokerTables: PokerTableRow[] = [];

  /** Deep-copy the state so a caller cannot mutate the stored row in place. */
  private static copyState(state: PokerTableRow["state"]): PokerTableRow["state"] {
    return JSON.parse(JSON.stringify(state)) as PokerTableRow["state"];
  }

  async getPokerTable(id: string): Promise<PokerTableRow | null> {
    const row = this.pokerTables.find((t) => t.id === id);
    if (!row) return null;
    return { ...row, state: FakeGameRepository.copyState(row.state) };
  }

  async insertPokerTable(input: InsertPokerTableInput): Promise<PokerTableRow> {
    // mirrors the primary key on poker_tables: the loser of the fixed-id race
    // must see the same violation Postgres raises so it re-reads
    if (this.pokerTables.some((t) => t.id === input.id)) throw uniqueViolation();
    const row: PokerTableRow = {
      id: input.id,
      state: FakeGameRepository.copyState(input.state),
      version: 0,
      serverSeedId: input.serverSeedId,
      clientSeed: input.clientSeed,
      nonce: "0",
      installment: money8("0"),
      settledAt: null,
      createdAt: now(),
      updatedAt: now(),
    };
    this.pokerTables.push(row);
    return { ...row, state: FakeGameRepository.copyState(row.state) };
  }

  async claimPokerTable(input: ClaimPokerTableInput): Promise<PokerTableRow | null> {
    const row = this.pokerTables.find((t) => t.id === input.id);
    // mirrors `WHERE id = $1 AND version = $2`: a stale read finds no row
    if (!row || row.version !== input.expectedVersion) return null;
    row.state = FakeGameRepository.copyState(input.state);
    row.version += 1;
    row.installment = money8(input.installment);
    row.settledAt = input.settledAt;
    row.updatedAt = now();
    return { ...row, state: FakeGameRepository.copyState(row.state) };
  }

  async setPokerSettled(id: string): Promise<void> {
    const row = this.pokerTables.find((t) => t.id === id);
    if (row && row.settledAt === null) row.settledAt = now();
  }

  async getConfig(key: string): Promise<unknown | null> {
    return this.config.get(key) ?? null;
  }

  async setConfig(key: string, value: unknown): Promise<void> {
    this.config.set(key, value);
  }
}
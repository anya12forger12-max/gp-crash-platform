import { registerErrorHandler } from "@gp/config";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import type { Redis } from "ioredis";
import type { GameInfo, GameRules, RoundState, RoundSnapshotPayload, FairnessSeeds, FairnessVerifyResult, Money } from "@gp/shared-types";
import {
  ERROR_CODES,
  blackjackHandBodySchema,
  clientSeedSchema,
  crashBetBodySchema,
  instantBetBodySchema,
  moneyMul,
  multiplierAtElapsedMs,
  pokerActBodySchema,
  pokerSeatBodySchema,
  serviceTokenOk,
  moneySchema,
  toMoney,
  toDecimal,
} from "@gp/shared-types";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { EventBus } from "@gp/event-bus";
import type { GameEnv } from "./env.js";
import { createGameMetrics, type GameMetrics } from "./metrics.js";
import type { GameRepository, BetRow, RoundRow, ServerSeedRow, BlackjackHandRow, PokerTableRow, InstantPayoutRow, BetPanel, AutoBetSessionRow } from "./repo.js";
import { CANCELLED_MULTIPLIER } from "./engine.js";
import type { CrashRoundEngine, PublishEvent } from "./engine.js";
import {
  SETTLEMENT_OUTBOX_KEY,
  durableSettlementFanOut,
  parseSettlementOutboxItem,
  settlementEvent,
  type SettlementOutboxItem,
} from "./settlement-outbox.js";
import {
  REVEAL_OUTBOX_KEY,
  parseRevealOutboxItem,
  revealEvent,
} from "./reveal-outbox.js";
import { pad8, stakePayout, type GameRegistry } from "./engines/index.js";
import type { WalletClient, WalletMoveResult } from "./wallet.js";
import type { UsernameLookup } from "./user-lookup.js";
import { withSettlementUsername } from "./user-lookup.js";
import {
  cardFromIndex,
  dealInitialHands,
  deriveDeck,
  handValue,
  playDealer,
  resolveNatural,
  resolveStand,
} from "./blackjack.js";
import {
  TableError,
  act as actTable,
  createTable as createPokerTable,
  join as joinTable,
  leave as leaveTable,
  potChips,
  startHand as startTableHand,
  publicView,
  type TableAction,
  type TableErrorCode,
  type TableState,
} from "./poker-table.js";

export interface GameConfig {
  minBet: Money;
  maxBet: Money;
  maxPayout: Money;
  houseEdge: number;
  bettingWindowMs: number;
  tickIntervalMs: number;
}

/**
 * `settling` is a reconciliation lease, not a game state clients understand.
 * Map it back to the durable timeline so the public rounds list never exposes
 * an internal claim (or hides a crash point that was already decided).
 */
function publicRoundStatus(round: RoundRow): Exclude<RoundRow["status"], "settling"> {
  if (round.status !== "settling") return round.status;
  if (round.endedAt !== null) return "crashed";
  return round.startedAt !== null ? "running" : "waiting";
}

export interface GameBuildOptions {
  env: GameEnv;
  /**
   * The registry of playable games. Optional so the crash-only route surface
   * still boots, but the instant-game route is unreachable without it -- the
   * alternative is a route that 500s on a game nobody registered.
   */
  registry?: GameRegistry;
  repo: GameRepository;
  redis: Redis;
  engine: CrashRoundEngine;
  wallet: WalletClient;
  publish?: PublishEvent;
  /** Opt-in enrichment for standalone/test apps; production wraps publish at the entrypoint. */
  usernameLookup?: UsernameLookup;
  /** Shared with the round engine so /metrics reports the same registry. */
  metrics?: GameMetrics;
}

function denom(reply: FastifyReply, status: number, code: string, message: string, details?: unknown): FastifyReply {
  return reply.code(status).send({ request_id: "", error: { code, message, ...(details ? { details } : {}) } });
}

function pub(reply: FastifyReply, data: object): FastifyReply {
  return reply.code(200).send({ request_id: "", success: true, data });
}

function toGameInfo(row: { id: number; code: string; name: string; enabled: boolean }): GameInfo {
  return { id: row.id, code: row.code, name: row.name, enabled: row.enabled };
}

/**
 * A stable uuid for an arbitrary string, so a deterministic idempotency key can still
 * satisfy a uuid column. The same input always yields the same uuid, which is what
 * makes it usable as a key rather than just a hash.
 */
function deterministicUuid(input: string): string {
  const h = createHash("sha256").update(input).digest("hex").slice(0, 32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/**
 * Auto-session ingress. Two shapes are accepted: the platform's original flat
 * fields and the web client's `stopRules` object. Both map onto the same
 * server-side session; money fields use the shared strict money grammar so a
 * zero, negative or over-precision stake can never be stored.
 */
const autoSessionBodySchema = z.object({
  panel: z.enum(["f", "s"]),
  amount: moneySchema,
  rounds: z.number().int().min(1).max(1000),
  autoCashout: moneySchema.optional(),
  targetMultiplier: moneySchema.optional(),
  stopOnLoss: z.boolean().optional(),
  stopProfit: moneySchema.optional(),
  stopRules: z.object({
    balanceBelow: moneySchema.optional(),
    singleWinAbove: moneySchema.optional(),
    totalLossLimit: moneySchema.optional(),
  }).strict().optional(),
}).strict();

type RouteLogger = Pick<FastifyRequest["log"], "warn" | "error">;

/**
 * Record a terminal "this bet was debited but never inserted" outcome BEFORE
 * crediting it back. A one-shot refund used to leave no row: if the credit
 * failed, the stake was stranded, and if it succeeded a same-key retry could
 * replay the spent wallet debit into a new round and get a free bet. The row is
 * keyed by the client's idempotency key, so every retry receives the same
 * answer and the leader can retry a pending refund from the durable record.
 */
async function recordBetRollbackAndRefund(
  repo: Pick<GameRepository, "insertBetRollback" | "markBetRollbackRefunded">,
  wallet: Pick<WalletClient, "credit">,
  input: { key: string; refundKey: string; userId: string; roundId: string; amount: Money },
  log: RouteLogger,
): Promise<"refunded" | "pending" | "conflict"> {
  const row = await repo.insertBetRollback({
    idempotencyKey: input.key,
    refundKey: input.refundKey,
    userId: input.userId,
    roundId: input.roundId,
    amount: input.amount,
  });
  if (row.userId !== input.userId || !toDecimal(row.amount).eq(toDecimal(input.amount))) {
    log.error({ key: input.key, userId: input.userId }, "bet rollback idempotency key belongs to another attempt");
    return "conflict";
  }
  if (row.status === "refunded") return "refunded";
  const credit = await wallet.credit({
    userId: row.userId,
    amount: row.amount,
    type: "bet_refund",
    idempotencyKey: row.refundKey,
  });
  if (!credit.ok) {
    log.warn(
      { key: input.key, code: credit.code ?? "WALLET_ERROR" },
      "stake refund pending; durable rollback record retained for retry",
    );
    return "pending";
  }
  await repo.markBetRollbackRefunded(row.idempotencyKey);
  return "refunded";
}

/**
 * UUID v4 as mandated by OPENCODE_REST_API_MASTER_PROMPT.md §1 for the
 * `Idempotency-Key` header. The version/variant nibbles matter: a plain
 * 36-character check would also admit v1/v3/v5 values the contract disallows.
 */
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Resolve replay protection for a player-facing, balance-changing route.
 *
 * The REST contract puts the key in the `Idempotency-Key` header. Older web
 * clients sent `idempotencyKey` in the body instead, so both are accepted: the
 * header wins when present (so a retry that changes only the body cannot move
 * money twice), and a malformed header is refused rather than silently ignored.
 * The returned body has the key merged in so the existing zod schemas -- which
 * validate every other field -- remain the single source of body validation.
 */
function idempotentBody(req: FastifyRequest, raw: unknown): { ok: true; body: unknown; key: string } | { ok: false } {
  const header = req.headers["idempotency-key"];
  if (header !== undefined) {
    if (typeof header !== "string" || !UUID_V4.test(header)) return { ok: false };
    const body = typeof raw === "object" && raw !== null
      ? { ...(raw as Record<string, unknown>), idempotencyKey: header }
      : { idempotencyKey: header };
    return { ok: true, body, key: header };
  }
  const key = typeof raw === "object" && raw !== null
    ? (raw as Record<string, unknown>).idempotencyKey
    : undefined;
  // same bounds as betPlacementBodySchema; the schema still re-checks it
  return typeof key === "string" && key.length >= 8 && key.length <= 128
    ? { ok: true, body: raw, key }
    : { ok: false };
}

const INVALID_IDEMPOTENCY_KEY = "invalid or missing Idempotency-Key";

/**
 * Find the bet a duplicate request belongs to, waiting briefly for it to appear.
 *
 * The wallet conflict that identifies the loser of a double-tap is raised when the
 * winner's **wallet movement** commits -- which happens *before* the winner inserts its
 * bet row. So a lookup issued at that moment legitimately finds nothing, and the loser
 * used to answer `409 IDEMPOTENCY_CONFLICT` with no bet id: the player's stake was held
 * exactly once and their bet genuinely existed, but the client was told the bet failed.
 * That is not a cosmetic problem -- a player who believes the bet failed will place
 * another one, and this time it really will take the money twice.
 *
 * So poll for a bounded moment. The row appears microseconds later; if it still is not
 * there after the window, answering without it is the honest answer rather than a guess.
 */
export async function findReplayBet(
  repo: Pick<GameRepository, "findBetByIdempotencyKey">,
  key: string,
  userId: string,
  opts: { attempts?: number; delayMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<BetRow | null> {
  if (!userId) return null;
  /**
   * Bounded by the *client's* acknowledgement budget, not by a round number.
   *
   * The web client gives up after 8s and then tells the player "nothing was confirmed",
   * which is strictly worse than waiting: the bet is real and the stake is held. So the
   * wait must finish comfortably inside that, with headroom for the network.
   *
   * The first attempt at 20 x 25ms (500ms) was a guess and it was too short -- the
   * winner still owes three database round trips after its debit commits, and under load
   * that exceeds half a second, so the loser gave up and answered a conflict with no bet
   * id. Two clean runs did not disprove it; the flake returned a dozen runs later.
   *
   * 60 x 50ms is ~3s: three seconds is ample for those queries while still leaving 5s of
   * the client's 8s untouched. A duplicate is by definition rare and always means the
   * player *did* place a bet, so spending a moment to say so is the right trade -- and
   * the happy path, where there is no duplicate, does none of this waiting.
   */
  const attempts = opts.attempts ?? 60;
  const delayMs = opts.delayMs ?? 50;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const bet = await repo.findBetByIdempotencyKey(key, userId);
      if (bet) return bet;
      lastError = undefined;
    } catch (err) {
      // a lookup that errors is "not visible yet", not "absent": the player's stake is
      // already held once and a blip here must not be reported as a failed bet
      lastError = err;
    }
    if (i < attempts - 1) await sleep(delayMs);
  }
  /**
   * Every attempt errored, so we never actually observed an absent bet -- we observed an
   * outage. Re-throwing lets the route answer 503, which is honest; returning null would
   * produce a 409 conflict and assert a twin exists when we have no evidence of one.
   */
  if (lastError !== undefined) throw lastError;
  return null;
}

/**
 * Repair the live fan-out for a replayed bet that is still `placed`.
 *
 * A duplicate placement used to return the DB row without putting it into the
 * round's Redis hash, so the bet would never auto-cash-out and its stake was
 * invisible to exposure checks. The add is idempotent (HSETNX in one script),
 * so a replay cannot double-count exposure. A bet whose round has already been
 * settled is returned as recorded: re-adding it to a dead round would make a
 * client believe it is still live.
 */
export async function restoreReplayBet(
  engine: Pick<CrashRoundEngine, "readCurrentRound" | "addLiveBet">,
  bet: BetRow,
): Promise<BetRow> {
  if (bet.status !== "placed") return bet;
  const current = await engine.readCurrentRound();
  if (!current || current.roundId !== bet.roundId) return bet;
  if (current.status !== "waiting" && current.status !== "running") return bet;
  await engine.addLiveBet(bet.roundId, {
    betId: bet.id,
    userId: bet.userId,
    amount: bet.amount,
    autoCashout: bet.autoCashout,
    status: "placed",
  });
  return bet;
}

/** The blackjack equivalent of findReplayBet, scoped to the hand's owner. */
export async function findReplayBlackjackHand(
  repo: Pick<GameRepository, "findBlackjackHandByIdempotencyKey">,
  key: string,
  userId: string,
  opts: { attempts?: number; delayMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<BlackjackHandRow | null> {
  // Idempotency keys are client-supplied. Without an owner, a replay lookup
  // could return another player's hand (cards, stake, payout and seeds).
  if (!userId) return null;
  const attempts = opts.attempts ?? 60;
  const delayMs = opts.delayMs ?? 50;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 0; i < attempts; i++) {
    const hand = await repo.findBlackjackHandByIdempotencyKey(key, userId);
    if (hand) return hand;
    if (i < attempts - 1) await sleep(delayMs);
  }
  return null;
}

/**
 * Credit a payout, retrying a *transient* failure.
 *
 * Scoped deliberately. The instant games decide their outcome in the same request that
 * places the bet, so a wallet blip leaves nothing for the client to retry: the outcome
 * is already decided, the stake is already held, and a single failed credit means the
 * win is never paid. Retrying is safe precisely because the idempotency key is stable --
 * a second attempt replays rather than paying twice -- and it removes the common case
 * (a wallet briefly unavailable under load) from the state where a recorded win has no
 * money behind it.
 *
 * What this is *not*: a durable retry queue. A wallet that is genuinely down still fails
 * after the window, and that case stays a logged reconciliation item rather than
 * something this loop pretends to have solved.
 */
export async function creditWithRetry(
  wallet: Pick<WalletClient, "credit">,
  input: { userId: string; amount: Money; type: "payout" | "bet_refund"; idempotencyKey: string },
  opts: { attempts?: number; delayMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<WalletMoveResult> {
  const attempts = opts.attempts ?? 3;
  const delayMs = opts.delayMs ?? 50;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let last: WalletMoveResult = { ok: false, balance: null, code: "WALLET_UNAVAILABLE", message: "payout not attempted" };
  for (let i = 0; i < attempts; i++) {
    last = await wallet.credit(input);
    if (last.ok) return last;
    if (i < attempts - 1) await sleep(delayMs);
  }
  return last;
}

/** Postgres unique-violation, which is how a lost idempotency race announces itself. */
function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && (err as { code?: unknown }).code === "23505";
}

export async function buildGameService(opts: GameBuildOptions): Promise<FastifyInstance> {
  const { env, repo, redis, engine, wallet } = opts;
  const metrics = opts.metrics ?? createGameMetrics();
  const registry = opts.registry;
  // One shared EventBus for the fallback path. Building a new bus per publish
  // created 4 Redis connections per event (producer/consumer/pub/sub), which
  // leaked under load; the production entrypoint passes its own shared bus,
  // but standalone/test builds hit this default. Lazy so apps that inject
  // their own publish never open connections they don't use.
  let fallbackBus: EventBus | null = null;
  const getFallbackBus = (): EventBus => (fallbackBus ??= new EventBus(env.REDIS_URL));
  const basePublish: PublishEvent = opts.publish ?? (async (type, payload) => getFallbackBus().publish(type, payload));
  const publish: PublishEvent = opts.usernameLookup
    ? withSettlementUsername(basePublish, opts.usernameLookup)
    : basePublish;
  void redis;

  const app = Fastify({ logger: { level: env.LOG_LEVEL } });
  registerErrorHandler(app as any);
  app.addHook("onClose", async () => {
    await fallbackBus?.close();
  });

  const authedUserId = (req: { headers: Record<string, unknown> }): string | null => {
    const userId = req.headers["x-user-id"];
    return typeof userId === "string" && userId.length > 0 ? userId : null;
  };
  const serviceAuthed = (req: { headers: Record<string, unknown> }): boolean => {
    return serviceTokenOk(req.headers, env.SERVICE_TOKEN);
  };

  const game = await repo.getGameByCode("crash") ?? { id: 0, code: "crash", name: "Crash", enabled: true };

  const loadConfig = async (): Promise<GameConfig> => {
    const [minBetRaw, maxBetRaw, maxPayoutRaw, houseEdgeRaw, bettingWindowRaw, tickRaw] = await Promise.all([
      repo.getConfig("min_bet"),
      repo.getConfig("max_bet"),
      repo.getConfig("max_payout"),
      repo.getConfig("house_edge"),
      repo.getConfig("betting_window_ms"),
      repo.getConfig("tick_interval_ms"),
    ]);
    return {
      minBet: toMoney(String(minBetRaw ?? "1")),
      maxBet: toMoney(String(maxBetRaw ?? "1000000")),
      maxPayout: toMoney(String(maxPayoutRaw ?? "1000000")),
      houseEdge: Number(houseEdgeRaw ?? 0.01),
      bettingWindowMs: Number(bettingWindowRaw ?? 5000),
      tickIntervalMs: Number(tickRaw ?? 100),
    };
  };


  /**
   * The client seed the published commitment will be read against.
   *
   * It must be one value, and it is: `user_seeds.client_seed` defaults to
   * 'changeme' when the row is first created (see `nextUserSeedNonce`), and a
   * player overrides it through POST /v1/games/fairness/client-seed. The three
   * places that derive an outcome -- the fairness endpoint, an instant bet and
   * a blackjack hand -- each had their own `userSeed?.clientSeed ?? randomUUID()`
   * instead, so the seed a player was *shown* and the seed the outcome was
   * *derived from* were two different random UUIDs. The proof only worked for a
   * player who had set a seed by hand; for everyone else, the cards they were
   * dealt could not be reproduced from the published commitment at all.
   */
  const clientSeedFor = (userSeed: { clientSeed: string } | null): string =>
    userSeed?.clientSeed ?? "changeme";

  const activeSeed = async (): Promise<ServerSeedRow> => {
    const seed = await repo.getActiveServerSeed();
    if (seed) return seed;
    return repo.createServerSeed(randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, ""));
  };

  const resolveUserSeed = async (userId: string): Promise<FairnessSeeds> => {
    const seed = await activeSeed();
    const userSeed = await repo.getUserSeed(userId, seed.id);
    const clientSeed = clientSeedFor(userSeed);
    const nonce = Number(userSeed?.nonce ?? "0");
    return { serverSeedHash: seed.seedHash, clientSeed, nonce };
  };

  // ---------- blackjack helpers ----------
  //
  // Blackjack is stateful: a hand is dealt, acted on and only then settled. It
  // deliberately does not go through `resolveBet` (see src/blackjack.ts), so the
  // routes below are the whole service surface for it.

  /**
   * The round a hand-style bet is recorded against.
   *
   * `bets.round_id` is NOT NULL, but a hand game has no round lifecycle, so the
   * first hand creates a ledger round for the game. Without this the game is
   * unreachable in a fresh database: the route would refuse every deal because
   * no round of that game exists. `skipped`/`waiting` is irrelevant -- nothing
   * reads this round for an outcome.
   *
   * The unique `(game_id, round_number)` index settles a race between two first
   * hands: the loser re-reads and uses the winner's round rather than failing.
   * `label` is the round's client seed -- the marker that says which game's
   * ledger this is when the round is later inspected.
   */
  const ensureLedgerRound = async (gameId: number, label: string): Promise<string> => {
    const existing = await repo.getLatestRoundId(gameId);
    if (existing) return existing;
    const seed = await activeSeed();
    const next = String(Number(await repo.getLatestRoundNumber(gameId)) + 1);
    try {
      const round = await repo.createRound({
        id: randomUUID(),
        gameId,
        roundNumber: next,
        serverSeedId: seed.id,
        seedHash: seed.seedHash,
        clientSeed: label,
        nonce: "0",
        crashPoint: "0",
      });
      return round.id;
    } catch (err) {
      if (isUniqueViolation(err)) {
        const raced = await repo.getLatestRoundId(gameId);
        if (raced) return raced;
      }
      throw err;
    }
  };

  const blackjackView = (hand: BlackjackHandRow) => {
    const settled = hand.status === "settled";
    const playerValue = handValue(hand.playerCards);
    // the hole card is the dealer's second card; it stays hidden until settlement
    const visibleDealer = settled ? hand.dealerCards : hand.dealerCards.slice(0, 1);
    const dealerValue = handValue(visibleDealer);
    return {
      id: hand.id,
      betId: hand.betId,
      amount: pad8(hand.amount),
      status: hand.status,
      playerCards: hand.playerCards.map(cardFromIndex),
      dealerCards: hand.dealerCards.map((card, index) =>
        !settled && index === 1 ? { hidden: true } : cardFromIndex(card),
      ),
      playerTotal: playerValue.total,
      playerSoft: playerValue.soft,
      dealerTotal: dealerValue.total,
      dealerSoft: dealerValue.soft,
      result: hand.result,
      // numeric column formatting differs by driver (10 vs 10.00000000); the API
      // settles on one shape so a client never has to parse both
      multiplier: hand.multiplier === null ? null : pad8(hand.multiplier),
      // an owed payout that never reached the wallet is not shown as money won
      payout: pad8(hand.payoutDelivered ? hand.payout : "0"),
      payoutDelivered: hand.payoutDelivered,
      serverSeedHash: hand.serverSeedHash,
      clientSeed: hand.clientSeed,
      nonce: Number(hand.nonce),
      settledAt: hand.settledAt,
      createdAt: hand.createdAt,
    };
  };

  const blackjackOutcome = (hand: BlackjackHandRow) => ({
    status: hand.result,
    multiplier: pad8(hand.multiplier ?? 0),
    payout: pad8(hand.payoutDelivered ? hand.payout : "0"),
    detail: {
      playerTotal: handValue(hand.playerCards).total,
      dealerTotal: handValue(hand.dealerCards).total,
      playerCards: hand.playerCards.map(cardFromIndex),
      dealerCards: hand.dealerCards.map(cardFromIndex),
    },
  });

  /**
   * Settle a hand exactly once, then pay it.
   *
   * The conditional update is the claim: only the request that still sees
   * `player_turn` at `expectedDeckIndex` settles. That matters for the same reason
   * it does on the crash cash-out path -- a second settlement would publish a
   * second `bet.settled`, and rewards, tournaments and history all advance from
   * that event.
   */
  const settleBlackjack = async (
    hand: BlackjackHandRow,
    expectedDeckIndex: number,
    state: { playerCards: number[]; dealerCards: number[]; deckIndex: number },
    result: "won" | "lost" | "push",
    multiplier: number,
  ): Promise<{ hand: BlackjackHandRow; balance: string | null; payoutDelivered: boolean; settledNow: boolean }> => {
    const multiplierText = pad8(multiplier);
    const payout = result === "lost" ? pad8(0) : stakePayout(hand.amount, multiplierText);
    const claimed = await repo.updateBlackjackHand(hand.id, expectedDeckIndex, {
      ...state,
      status: "settled",
      result,
      multiplier: multiplierText,
      payout,
      settledAt: new Date().toISOString(),
    });
    if (!claimed) {
      const current = (await repo.getBlackjackHand(hand.id)) ?? hand;
      return { hand: current, balance: null, payoutDelivered: current.payoutDelivered, settledNow: false };
    }

    let balance: string | null = null;
    let payoutDelivered = false;
    let finalStatus: "lost" | "cancelled" | "cashed_out" | null = null;
    if (result === "lost") {
      // A loss owes no credit, so it is final immediately. The claim still
      // guards the event: a concurrent retry must not publish a second one.
      if (await repo.claimBlackjackPayoutDelivered(claimed.id)) {
        await repo.setBetLost(claimed.betId);
        finalStatus = "lost";
      }
      payoutDelivered = true;
    } else {
      const credit = await creditWithRetry(wallet, {
        userId: claimed.userId,
        amount: payout,
        type: result === "push" ? "bet_refund" : "payout",
        idempotencyKey: `${result === "push" ? "blackjack-refund" : "blackjack-payout"}:${claimed.id}`,
      });
      if (!credit.ok) {
        // The hand is settled and the outcome is decided, but no money moved.
        // Publish nothing: History keys on bet_id with ON CONFLICT DO NOTHING,
        // so a `placed` placeholder would permanently block the real win from
        // being recorded once the retry pays it. Leave the hand unpaid so the
        // next stand retries the same idempotency key.
        app.log.error(
          { handId: claimed.id, userId: claimed.userId, code: credit.code },
          "blackjack payout failed after retries",
        );
      } else if (await repo.claimBlackjackPayoutDelivered(claimed.id)) {
        balance = credit.balance ?? null;
        payoutDelivered = true;
        if (result === "push") {
          await repo.setBetCancelled(claimed.betId);
          finalStatus = "cancelled";
        } else {
          await repo.setBetCashout(claimed.betId, multiplierText, payout);
          finalStatus = "cashed_out";
        }
      }
    }

    // The bet row is the record history, leaderboards and the live feed read, so it
    // must agree with the money: an unpaid win stays `placed` with a zero payout
    // and is not published at all. Exactly one caller wins the payout claim and
    // publishes the one final settlement, with the amount actually credited.
    if (finalStatus) {
      await publish("bet.settled", {
        betId: claimed.betId,
        userId: claimed.userId,
        roundId: claimed.roundId,
        game: "blackjack",
        amount: claimed.amount,
        multiplier: multiplierText,
        payout: finalStatus === "lost" ? "0.00000000" : payout,
        won: result === "won",
        status: finalStatus,
      });
    }

    return {
      hand: { ...claimed, payoutDelivered },
      balance,
      payoutDelivered,
      settledNow: true,
    };
  };

  /**
   * Retry the payout of a settled hand whose credit failed.
   *
   * Standing again on a settled hand is harmless and is the only retry surface a
   * player has: the idempotency key is derived from the hand id, so a retry can
   * never pay twice, and a successful retry clears the reconciliation warning.
   */
  const retryBlackjackPayout = async (
    hand: BlackjackHandRow,
  ): Promise<{ hand: BlackjackHandRow; balance: string | null; payoutDelivered: boolean }> => {
    if (
      hand.status !== "settled" ||
      hand.result === "lost" ||
      hand.payoutDelivered ||
      toDecimal(hand.payout).lte(0)
    ) {
      return { hand, balance: null, payoutDelivered: hand.payoutDelivered };
    }
    const credit = await creditWithRetry(wallet, {
      userId: hand.userId,
      amount: hand.payout,
      type: hand.result === "push" ? "bet_refund" : "payout",
      idempotencyKey: `${hand.result === "push" ? "blackjack-refund" : "blackjack-payout"}:${hand.id}`,
    });
    if (!credit.ok) return { hand, balance: null, payoutDelivered: false };
    // The retry is the only surface that can publish the missing settlement.
    // Claim payout_delivered atomically so two concurrent stands cannot both
    // announce a final result to History (which keeps the first row it sees).
    if (!(await repo.claimBlackjackPayoutDelivered(hand.id))) {
      return { hand: { ...hand, payoutDelivered: true }, balance: credit.balance ?? null, payoutDelivered: true };
    }
    const status = hand.result === "push" ? "cancelled" : "cashed_out";
    if (hand.result === "push") await repo.setBetCancelled(hand.betId);
    else await repo.setBetCashout(hand.betId, hand.multiplier ?? pad8(0), hand.payout);
    await publish("bet.settled", {
      betId: hand.betId,
      userId: hand.userId,
      roundId: hand.roundId,
      game: "blackjack",
      amount: hand.amount,
      multiplier: hand.multiplier ?? pad8(0),
      payout: hand.payout,
      won: hand.result === "won",
      status,
    });
    return { hand: { ...hand, payoutDelivered: true }, balance: credit.balance ?? null, payoutDelivered: true };
  };

  // ---------- multiplayer poker: one shared table ----------
  //
  // Poker is the first game where several players act on the same row between
  // requests. The pure state machine in src/poker-table.ts decides what a
  // request *means*; everything below owns the three things it deliberately
  // does not: moving money for a post, committing the next state against the
  // table's version, and telling every seat what changed.

  /** The single shared table, at a fixed id so every client finds the same one. */
  const POKER_TABLE_ID = deterministicUuid("poker-table:main");

  /**
   * TableError codes to HTTP, in one table so the mapping cannot drift
   * between routes. The 409s keep their raw codes: `NOT_YOUR_TURN` and
   * `TABLE_FULL` are the client's actual problem, and translating them into a
   * generic conflict would make the client guess.
   */
  const TABLE_ERROR_HTTP: Record<TableErrorCode, { status: number; code: string }> = {
    SEAT_NOT_FOUND: { status: 404, code: ERROR_CODES.NOT_FOUND },
    TABLE_FULL: { status: 409, code: "TABLE_FULL" },
    ALREADY_SEATED: { status: 409, code: "ALREADY_SEATED" },
    HAND_IN_PROGRESS: { status: 409, code: "HAND_IN_PROGRESS" },
    TABLE_NOT_EMPTY: { status: 409, code: "TABLE_NOT_EMPTY" },
    NOT_YOUR_TURN: { status: 409, code: "NOT_YOUR_TURN" },
    ALREADY_FOLDED: { status: 409, code: "ALREADY_FOLDED" },
    ALREADY_POSTED: { status: 409, code: "ALREADY_POSTED" },
    NEED_MORE_SEATS: { status: 422, code: ERROR_CODES.VALIDATION_ERROR },
    HAND_NOT_PLAYING: { status: 422, code: ERROR_CODES.BET_WINDOW_CLOSED },
    DECK_TOO_SHORT: { status: 500, code: ERROR_CODES.INTERNAL_ERROR },
  };

  const tableError = (reply: FastifyReply, err: TableError): FastifyReply => {
    const mapped = TABLE_ERROR_HTTP[err.code];
    return denom(reply, mapped.status, mapped.code, err.message);
  };

  /**
   * The table row, creating it on first touch.
   *
   * A read creates the table rather than 404ing: the client's first act on
   * the poker screen is a GET, and telling a player "no table" because
   * nobody has joined yet would be a strange answer to "show me the table".
   * The fixed id means two concurrent first-touches race on the primary key,
   * and the loser of that race simply re-reads the winner's row.
   */
  const ensurePokerTable = async (): Promise<PokerTableRow> => {
    const existing = await repo.getPokerTable(POKER_TABLE_ID);
    if (existing) return existing;
    try {
      return await repo.insertPokerTable({
        id: POKER_TABLE_ID,
        state: createPokerTable(),
        serverSeedId: (await activeSeed()).id,
        clientSeed: "poker-table",
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const raced = await repo.getPokerTable(POKER_TABLE_ID);
        if (raced) return raced;
      }
      throw err;
    }
  };

  /** The table as one player may see it: their own hole cards, nobody else's. */
  const pokerTablePayload = (row: PokerTableRow, viewerId: string) => ({
    tableId: row.id,
    installment: pad8(row.installment),
    // padded like every other money field: `toMoney` renders "20", the API
    // contract says money travels as an 8-decimal string
    potAmount: pad8(moneyMul(row.installment, String(potChips(row.state)))),
    settled: row.settledAt !== null,
    view: publicView(row.state, viewerId),
  });

  /**
   * Publish the table to the room and each seat's own view to that seat.
   *
   * A Stream event reaches every subscriber of a room equally, so hole cards
   * cannot be per-recipient in one frame: `poker.table` carries the spectator
   * view (no hole cards at all) to `poker:{tableId}`, and `poker.hand`
   * carries each seat's view to their own `user:{id}` room. A client merges
   * the two -- the same split blackjack's hole card relies on, per seat.
   *
   * Failures are logged, not thrown: the state is already committed, and
   * failing the request would tell a player their successful action failed.
   */
  const publishPokerState = async (row: PokerTableRow): Promise<void> => {
    try {
      await publish("poker.table", { tableId: row.id, view: publicView(row.state, null) });
      for (const seat of row.state.seats) {
        await publish("poker.hand", {
          tableId: row.id,
          userId: seat.userId,
          view: publicView(row.state, seat.userId),
        });
      }
    } catch (err) {
      app.log.error({ err, tableId: row.id }, "poker fan-out publish failed");
    }
  };

  /**
   * Settle the hand on the table, exactly once per bet.
   *
   * Three properties this has to hold, and each explains where something is:
   *
   * - **Money before claims, for winners.** A winner's credit is idempotent
   *   (keyed by table, hand and seat), so a retry re-pays nothing; the bet
   *   rows are only claimed *after* the credit lands, because a
   *   claimed-but-unpaid win is the one state a retry cannot repair -- the
   *   claim would report it settled and skip it forever.
   * - **Conditional claims publish once.** Every bet leaves `placed` exactly
   *   once (`claimBetLost` / `claimBetCashout`), and only the request that
   *   won the claim publishes `bet.settled`. A settlement that fails halfway
   *   and is retried from GET therefore cannot double-count in history,
   *   rewards, tournaments or the feed.
   * - **`settled_at` is the completion marker**, written only after every bet
   *   of the hand has transitioned, so a failed settlement stays visibly
   *   unfinished and the GET route keeps retrying it.
   *
   * Returns false when a winner's credit failed; true when there was nothing
   * left to do. Throws on a database or publish error, which callers log and
   * leave for the same retry path.
   */
  const settlePokerHand = async (row: PokerTableRow): Promise<boolean> => {
    if (row.settledAt) return true;
    const state = row.state;
    if (!state.result) return true;
    const stake = row.installment;
    const handNo = state.handNo;
    const winners = new Set(state.result.map((r) => r.userId));
    const chipsWon = new Map(state.result.map((r) => [r.userId, r.chips]));

    /** The bet rows one seat posted this hand: posts happen in round order, so posts k means rounds 0..k-1. */
    const betsOf = (seat: { userId: string; posts: number }): string[] =>
      Array.from({ length: seat.posts }, (_, round) =>
        deterministicUuid(`poker-bet:${row.id}:${handNo}:${seat.userId}:${round}`),
      );

    // Resolved only when something is published: a pot nobody posted to has
    // no bets to settle and never needs the ledger.
    let ledgerRoundId: string | null = null;
    const roundForPublish = async (): Promise<string> => {
      if (ledgerRoundId) return ledgerRoundId;
      const gameRow = await repo.getGameByCode("poker");
      if (!gameRow) throw new Error("poker game row missing; cannot settle the hand");
      ledgerRoundId = await ensureLedgerRound(gameRow.id, "poker-ledger");
      return ledgerRoundId;
    };

    // Losers first: no money moves in this half, so it cannot fail halfway
    // and leave a winner unpaid while their claim already went through.
    for (const seat of state.seats) {
      if (winners.has(seat.userId)) continue;
      for (const betId of betsOf(seat)) {
        if (await repo.claimBetLost(betId)) {
          await publish("bet.settled", {
            betId,
            userId: seat.userId,
            roundId: await roundForPublish(),
            game: "poker",
            amount: pad8(stake),
            multiplier: pad8(0),
            payout: pad8(0),
            won: false,
            status: "lost",
          });
        }
      }
    }

    for (const seat of state.seats) {
      const chips = chipsWon.get(seat.userId);
      if (chips === undefined || chips <= 0) continue;
      const bets = betsOf(seat);
      const payout = pad8(moneyMul(stake, String(chips)));
      const credit = await creditWithRetry(wallet, {
        userId: seat.userId,
        amount: payout,
        type: "payout",
        idempotencyKey: `poker-payout:${deterministicUuid(`${row.id}:${handNo}:${seat.userId}`)}`,
      });
      if (!credit.ok) {
        app.log.error(
          { tableId: row.id, handNo, userId: seat.userId, code: credit.code },
          "poker payout failed; hand stays unsettled",
        );
        return false;
      }
      if (bets.length === 0) {
        // unreachable -- a seat that wins chips has posted, since a live seat
        // must act (and therefore post or fold) before the hand can end -- but
        // an unrecorded win would be money paid with no history behind it
        app.log.error({ tableId: row.id, handNo, userId: seat.userId, chips }, "poker winner has no bet rows");
        continue;
      }
      // Split the winner's chips across their own posts: one chip per bet,
      // the indivisible remainder to the last, so the shares sum to exactly
      // what was credited. A chip lost here would be a player's stake.
      const share = Math.floor(chips / bets.length);
      const remainder = chips - share * bets.length;
      for (let i = 0; i < bets.length; i++) {
        const won = share + (i < remainder ? 1 : 0);
        const wonPayout = pad8(moneyMul(stake, String(won)));
        const claimed = await repo.claimBetCashout(bets[i]!, pad8(won), wonPayout, await roundForPublish());
        if (claimed) {
          await publish("bet.settled", {
            betId: bets[i]!,
            userId: seat.userId,
            roundId: await roundForPublish(),
            game: "poker",
            amount: pad8(stake),
            multiplier: pad8(won),
            payout: wonPayout,
            won: true,
            status: "cashed_out",
          });
        }
      }
    }

    await repo.setPokerSettled(row.id);
    return true;
  };

  /**
   * Run the settlement if the hand has ended but not finished paying, and
   * return the table as it now stands. Used by the read route and after an
   * action: a credit that failed leaves the hand unsettled on purpose, and
   * this is the retry that closes it.
   */
  const settlePokerIfDone = async (req: { log: FastifyInstance["log"] }, row: PokerTableRow): Promise<PokerTableRow> => {
    if (!row.state.result || row.settledAt) return row;
    try {
      if (await settlePokerHand(row)) {
        return (await repo.getPokerTable(row.id)) ?? row;
      }
    } catch (err) {
      req.log.error({ err, tableId: row.id }, "poker settlement failed; will retry on the next read");
    }
    return row;
  };

  // ---------- health / metrics ----------
  app.get("/health", async (_req, reply) => {
    return reply.code(200).send({ status: "ok", service: "game" });
  });

  app.get("/metrics", async (_req, reply) => {
    return reply.type("text/plain; version=0.0.4; charset=utf-8").send(metrics.registry.render());
  });

  // ---------- public: games ----------
  app.get("/v1/games", async (_req, reply) => {
    const rows = await repo.listGames();
    return pub(reply, { items: rows.map(toGameInfo) });
  });

  /**
   * The PDF rules surface: one read-only disclosure with the how-to, theoretical
   * RTP and the same limits the bet routes enforce. It is public because a player
   * should be able to read the terms before signing in, and it deliberately
   * publishes no seed, outcome or wallet value.
   *
   * RTP is derived from the configured house edge rather than asserted as a
   * certified statistic. The client must show it as a theoretical figure; no
   * settlement code reads this route.
   */
  app.get("/v1/games/rules", async (_req, reply) => {
    const config = await loadConfig();
    const declared = toMoney(toDecimal(1).minus(toDecimal(config.houseEdge)).times(100));
    const rules: GameRules = {
      game: game.code,
      summary:
        "A multiplier climbs while the round is live. Cash out before it stops to win your stake times that multiplier; if it crashes first, the stake is lost.",
      howToPlay: [
        "Place a stake while the round is waiting. The crash point is fixed before betting closes.",
        "Watch the multiplier rise, then cash out at or below the live multiplier. The server decides every settlement.",
        "Optionally set an auto cash-out target above 1.00×. It still pays only if the round reaches that target.",
      ],
      rtp: {
        declared,
        houseEdge: toMoney(config.houseEdge),
        basis:
          "Theoretical long-run return derived from the configured house edge. It is not an observed return, a prediction, or a guarantee for any session.",
      },
      limits: {
        minBet: config.minBet,
        maxBet: config.maxBet,
        maxPayout: config.maxPayout,
        autoCashoutMin: "1.01000000",
        autoCashoutMax: "1000.00000000",
      },
      fairness: {
        algorithm: "HMAC-SHA256 / first 52 bits / floor to 2 decimals",
        commitment: "SHA-256 of the server seed is published before betting closes.",
        derivation:
          "crash = floor(100 × (1 - houseEdge) × 2^52 / (2^52 - r)) / 100, where r is the first 52 bits of HMAC-SHA256(serverSeed, clientSeed:nonce).",
        reveal:
          "After the crash the server seed, client seed and nonce are exposed so the commitment and crash point can be recomputed independently.",
      },
      responsibleGaming:
        "Stakes use your wallet balance. Set limits or take a break under Play Responsibly before you play.",
    };
    return pub(reply, rules);
  });

  app.get("/v1/games/crash/current", async (_req, reply) => {
    // cached read: this route is polled per client per second, so the uncached
    // Redis HGETALL would dominate its traffic; the TTL bounds staleness
    const current = await engine.readCurrentRoundCached();
    if (!current) return denom(reply, 404, ERROR_CODES.NOT_FOUND, "no active round");
    const state: RoundState = {
      roundId: current.roundId,
      game: current.game,
      status: current.status,
      roundNumber: Number(current.roundNumber),
      serverSeedHash: current.serverSeedHash,
      startsAt: current.startsAt ?? undefined,
      startedAt: current.startedAt ?? undefined,
      // The crash point is the outcome every bet in this round is decided on.
      // The websocket protocol only reveals it in `round.crashed`; returning it
      // here for a WAITING/RUNNING round lets a player bet with foreknowledge
      // (and set auto-cashout just below a known result). The engine still keeps
      // the value in Redis for settlement -- only this public response masks it.
      ...(current.status === "crashed" || current.status === "settled"
        ? { crashPoint: current.crashPoint }
        : {}),
    };
    return pub(reply, { state });
  });

  app.get("/v1/games/crash/rounds", async (req, reply) => {
    const limit = Math.min(Math.max(Number((req.query as { limit?: string }).limit ?? 20) || 20, 1), 100);
    const rows = await repo.listRecentRounds(game.id, limit);
    const items = rows.map((r) => {
      const status = publicRoundStatus(r);
      return {
        roundId: r.id,
        roundNumber: Number(r.roundNumber),
        // Recent rounds include the one being played right now. Mask its outcome
        // just like /crash/current does -- this endpoint is equally public.
        crashPoint: status === "crashed" || status === "settled" ? r.crashPoint : null,
        status,
        startedAt: r.startedAt,
        endedAt: r.endedAt,
      };
    });
    return pub(reply, { items });
  });

  // ---------- public: fairness ----------
  // ---- instant games ----
  //
  // A timed game has a round that opens, accepts bets, and then ticks. An
  // instant game has none of that: the outcome is a function of the bet, so
  /**
   * Pay a decided instant-game win from the durable outbox.
   *
   * The wallet key is the one decided when the bet was placed, so a retry can
   * never pay twice. The bet claim (conditional on `placed`) is what publishes
   * the event, so a crash after the credit cannot produce two settlements.
   */
  const settleInstantPayout = async (payout: InstantPayoutRow, log: FastifyInstance["log"]): Promise<boolean> => {
    const bet = await repo.getBet(payout.betId);
    if (!bet) {
      log.error({ betId: payout.betId }, "instant payout has no bet row");
      return false;
    }
    const paid = await creditWithRetry(wallet, {
      userId: payout.userId,
      amount: payout.amount,
      type: "payout",
      idempotencyKey: payout.idempotencyKey,
    });
    if (!paid.ok) {
      log.error({ betId: payout.betId, code: paid.code }, "instant payout retry failed; debt stays in the outbox");
      return false;
    }
    const claimed = await repo.claimBetCashout(payout.betId, payout.multiplier, payout.amount, bet.roundId);
    if (!claimed) {
      const current = await repo.getBet(payout.betId);
      if (current?.status !== "cashed_out") {
        // money moved but the row cannot be finalised: keep the outbox entry so
        // an operator is not told the debt is gone
        log.error({ betId: payout.betId, status: current?.status }, "paid instant win cannot be recorded as cash-out");
        return false;
      }
    } else {
      await publish("bet.settled", {
        betId: bet.id,
        userId: bet.userId,
        roundId: bet.roundId,
        game: payout.game,
        amount: bet.amount,
        multiplier: payout.multiplier,
        payout: payout.amount,
        won: true,
        status: "cashed_out",
      });
    }
    await repo.deleteInstantPayout(payout.betId);
    return true;
  };

  // there is no round window to check, no cash-out, and no ticker. The route is
  // shaped around that difference rather than pretending a slot is a crash round
  // with a very short timer -- which is the mistake a shared "place a bet"
  // endpoint invites, because it would have to invent a round and then either
  // settle it early or leave it hanging.
  app.post("/v1/games/instant/:code/bets", async (req, reply) => {
    if (!registry) {
      return denom(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "no game registry configured");
    }
    const code = (req.params as { code: string }).code;
    const engineFor = registry.get(code);
    if (!engineFor) return denom(reply, 404, ERROR_CODES.NOT_FOUND, "unknown game");
    if (engineFor.mode !== "instant") {
      // a timed game reached through this route would have no round to attach
      // the bet to, so it is refused rather than half-handled
      return denom(reply, 422, ERROR_CODES.VALIDATION_ERROR, `${code} is a timed game; use the crash bet route`);
    }

    const idem = idempotentBody(req, req.body);
    if (!idem.ok) return denom(reply, 400, ERROR_CODES.VALIDATION_ERROR, INVALID_IDEMPOTENCY_KEY);
    const parsedBet = instantBetBodySchema.safeParse(idem.body);
    if (!parsedBet.success) {
      // shape and money-grammar failures are a 400 naming the problem, never a
      // debit -- the player must not pay for a request that never named a valid
      // bet
      return denom(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid bet");
    }
    const body = parsedBet.data;
    // The stake is debited from `body.userId`, so letting the body name a
    // different player than the verified caller would spend someone else's
    // balance. The gateway injects x-user-id from the JWT; the body must agree.
    const caller = authedUserId(req);
    if (!caller) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    if (body.userId !== caller) {
      return denom(reply, 403, ERROR_CODES.FORBIDDEN, "userId must match the authenticated caller");
    }
    const config = await loadConfig();
    const amount = toMoney(body.amount);
    if (toDecimal(amount).lt(toDecimal(config.minBet)) || toDecimal(amount).gt(toDecimal(config.maxBet))) {
      return denom(reply, 422, ERROR_CODES.BET_LIMIT, "amount outside min/max bet");
    }

    // idempotency is checked before the wallet is touched, so a retried request
    // replays the stored outcome rather than betting the stake twice
    const existing = await repo.findBetByIdempotencyKey(idem.key, body.userId);
    if (existing) {
      // A replay is also the repair surface for a win whose credit failed on
      // the first attempt. The outbox row is durable, so a client retry (or an
      // operator drain) can finish the payment without betting a second stake.
      const pending = await repo.getInstantPayout(existing.id);
      if (pending && (await settleInstantPayout(pending, req.log))) {
        return pub(reply, {
          bet: (await repo.getBet(existing.id)) ?? existing,
          replay: true,
          balance: null,
          payoutDelivered: true,
        });
      }
      return pub(reply, { bet: existing, replay: true, balance: null });
    }

    const gameRow = await repo.getGameByCode(code);
    if (!gameRow || !gameRow.enabled) {
      return denom(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, `game ${code} is not enabled`);
    }

    // resolved before the wallet is touched: a bet cannot be recorded without a round
    // to record it against, and discovering that after the debit would take the
    // player's money and then refuse to store it
    const latestRoundId = await repo.getLatestRoundId(gameRow.id);
    if (!latestRoundId) {
      return denom(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "no round exists yet, cannot record a bet");
    }

    // The wager is validated before it reaches the wallet. An unusable bet must
    // be a 400, not a debit followed by a settlement the player never asked for.
    let wager: unknown;
    if (typeof engineFor.validateBet === "function") {
      try {
        wager = engineFor.validateBet(body.bet);
      } catch (err) {
        const message = err instanceof Error ? err.message : "invalid bet";
        return denom(reply, 400, ERROR_CODES.VALIDATION_ERROR, message);
      }
    }

    const seed = await activeSeed();
    const userSeed = await repo.getUserSeed(body.userId, seed.id);
    const clientSeed = clientSeedFor(userSeed);
    const nonce = await repo.nextUserSeedNonce(body.userId, seed.id);

    // Resolve the outcome BEFORE the wallet is touched. Each of these can fail
    // (a mis-declared engine, a corrupt nonce, a throwing resolver), and after
    // a debit every one of them left the stake in escrow with no bet row and no
    // decided result -- a 500 only support could unwind.
    // The outcome is derived from the same commitment the fairness endpoints
    // already expose, so a second game inherits provable fairness rather than
    // needing its own proof surface.
    // Called as a method, deliberately. Detaching it into a local and calling
    // that loses `this`, and the engine's reel configuration is instance state --
    // the detached call threw on `this.reels` and turned every instant bet into
    // a 500. assertEngineShape already guarantees this exists for an instant
    // engine; the guard is here so a registry built without it refuses loudly.
    if (typeof engineFor.resolveBet !== "function") {
      return denom(reply, 500, ERROR_CODES.INTERNAL_ERROR, "instant engine cannot resolve bets");
    }
    // The repository stores the nonce as text, because that is the fairness
    // commitment recorded against the bet; the engine derives from it as a
    // number. Converting here, and failing loudly on nonsense, keeps a corrupt
    // nonce from silently becoming nonce 0 for every such bet.
    const nonceNumber = Number(nonce);
    if (!Number.isSafeInteger(nonceNumber) || nonceNumber < 0) {
      return denom(reply, 500, ERROR_CODES.INTERNAL_ERROR, "stored nonce is not a usable number");
    }
    const outcome = engineFor.resolveBet({
      serverSeed: seed.seed,
      clientSeed,
      nonce: nonceNumber,
      stake: amount,
      houseEdge: config.houseEdge,
    }, wager);
    const payout = outcome.status === "lost" ? "0.00000000" : stakePayout(amount, outcome.multiplier);

    const betId = randomUUID();
    // Derive the wallet key from the client's key, not the random bet id, so
    // two concurrent requests with the same idempotency key cannot debit twice.
    const walletKey = `bet:${deterministicUuid(idem.key)}`;
    const wm = await wallet.debit({
      userId: body.userId,
      amount,
      type: "bet",
      idempotencyKey: walletKey,
    });
    if (!wm.ok) {
      const status =
        wm.code === "INSUFFICIENT_FUNDS" ? 422 : wm.code === "IDEMPOTENCY_CONFLICT" ? 409 : 500;
      return denom(reply, status, (wm.code ?? ERROR_CODES.SERVICE_UNAVAILABLE) as string, wm.message ?? "wallet debit failed");
    }

    let bet: BetRow;
    try {
      bet = await repo.insertBet({
        id: betId,
        userId: body.userId,
        // An instant game has no round of its own, so the bet is recorded against the
        // most recent round *of that same game* purely so the row satisfies its NOT NULL
        // constraint and history queries keep working; the round is not part of the
        // outcome. It must be that round's **id** (bets.round_id is a uuid FK to
        // game_rounds(id)) and it must be the slot game's round, not crash's: passing
        // game.id here recorded every slot bet against a crash round, so any consumer
        // joining bets -> game_rounds -> games read the spin as a crash bet.
        roundId: latestRoundId,
        gameId: gameRow.id,
        amount,
        autoCashout: null,
        clientSeed,
        nonce,
        idempotencyKey: idem.key,
      });
    } catch (err) {
      // A unique violation means a concurrent twin won the insert race. The
      // deterministic wallet key already deduped the debit, so replay the
      // winner's row instead of returning a 500 and leaving the stake held
      // against a bet we refuse to name.
      if (isUniqueViolation(err)) {
        const twin = await findReplayBet(repo, idem.key, body.userId);
        if (twin) return pub(reply, { bet: twin, replay: true, balance: null });
      }
      // A real insert failure means there is no bet to replay: the stake would
      // sit in escrow forever. Return it with a key derived from the same
      // client idempotency key, so a retry cannot refund a second time.
      const refund = await wallet.credit({
        userId: body.userId,
        amount,
        type: "bet_refund",
        idempotencyKey: `bet-rollback:${deterministicUuid(idem.key)}`,
      });
      req.log.error(
        { err, userId: body.userId, game: code, refunded: refund.ok },
        "instant bet insert failed; stake returned",
      );
      throw err;
    }

    let paidBalance: string | null = null;
    let payoutDelivered = false;
    let publishSettlement = false;
    if (outcome.status === "won") {
      const payoutKey = `instant-payout:${betId}`;
      /**
       * The decided win is written to the durable outbox BEFORE the wallet is
       * touched. A crash between the credit and the old "write on failure" step
       * left money paid with no record of what it was for; a replay could then
       * neither prove the debt nor close it. The wager is not stored on an
       * instant bet, so this row is the only durable description of the win.
       */
      try {
        await repo.addInstantPayout({
          betId,
          userId: body.userId,
          game: code,
          amount: payout,
          multiplier: outcome.multiplier,
          idempotencyKey: payoutKey,
        });
      } catch (err) {
        // A unique conflict means a concurrent replay of this same bet already
        // queued the identical, keyed payout; that is safe to credit. Any other
        // failure means the debt cannot be recorded, so return the stake rather
        // than paying money nobody can reconcile.
        if (!isUniqueViolation(err)) {
          const refund = await wallet.credit({
            userId: body.userId,
            amount,
            type: "bet_refund",
            idempotencyKey: `bet-rollback:${betId}`,
          });
          req.log.error({ err, betId, refunded: refund.ok }, "instant payout could not be queued; stake returned");
          throw err;
        }
      }
      const paid = await creditWithRetry(wallet, {
        userId: body.userId,
        amount: payout,
        type: "payout",
        idempotencyKey: payoutKey,
      });
      if (!paid.ok) {
        // Still unpaid after the retry window. The bet stays `placed` and the
        // outbox row stays until a replay or operator drain finishes it; no
        // settlement event is published for money that did not move.
        req.log.error({ betId, userId: body.userId, code: paid.code }, "instant payout failed after retries; debt stays in the outbox");
      } else {
        // Claim the transition before doing anything visible. A concurrent
        // replay may already have claimed and published this bet; in that case
        // the wallet key deduped the credit and the outbox is already closed.
        const claimed = await repo.claimBetCashout(betId, outcome.multiplier, payout, bet.roundId);
        if (claimed) {
          paidBalance = paid.balance ?? null;
          payoutDelivered = true;
          publishSettlement = true;
          await repo.deleteInstantPayout(betId);
        } else {
          const current = await repo.getBet(betId);
          if (current?.status === "cashed_out") {
            paidBalance = paid.balance ?? null;
            payoutDelivered = true;
            await repo.deleteInstantPayout(betId);
          } else {
            req.log.error({ betId, status: current?.status }, "paid instant win cannot be finalised; debt stays in the outbox");
          }
        }
      }
    } else {
      await repo.setBetLost(betId);
      publishSettlement = true;
    }

    if (publishSettlement) {
      await publish("bet.settled", {
        betId,
        userId: body.userId,
        // the round this bet was recorded against. History drops a settlement
        // whose roundId is absent (`if (!p.roundId ...) return`), so without
        // this the spin never reached the ledger even though it was paid.
        roundId: latestRoundId,
        game: code,
        amount,
        // A win that has not been paid publishes nothing. History keys on betId
        // with ON CONFLICT DO NOTHING: a `placed` placeholder would permanently
        // block the real win from being recorded once the outbox pays it.
        payout,
        won: outcome.status === "won",
        multiplier: outcome.multiplier,
        status: outcome.status === "won" ? "cashed_out" : "lost",
      });
    }
    // The single bet.settled publish above is what rewards and tournaments both
    // advance off, so a slot spin counts towards milestones and tournament
    // standings exactly as a crash bet does. Publishing it once is the point:
    // a second event would double a player's bet counters. An unpaid win is
    // deliberately silent until the durable outbox finishes the credit.

    // The API response is constructed from what actually happened, not from what
    // the engine hoped would happen. A win whose payout never reached the wallet
    // is reported as still `placed` with a zero payout, matching the DB row, so
    // neither the client nor a leaderboard reader can be told money moved when
    // it did not.
    return pub(reply, {
      bet: {
        ...bet,
        status: payoutDelivered ? "cashed_out" : outcome.status === "won" ? "placed" : "lost",
        payout: payoutDelivered ? payout : "0.00000000",
        multiplier: outcome.multiplier,
      },
      outcome: {
        status: outcome.status,
        multiplier: outcome.multiplier,
        payout: payoutDelivered ? payout : "0.00000000",
        ...(outcome.detail ? { detail: outcome.detail } : {}),
      },
      balance: paidBalance ?? wm.balance,
      payoutDelivered,
    });
  });

  app.get("/v1/games/instant", async (_req, reply) => {
    if (!registry) {
      return reply.code(200).send({ request_id: "", success: true, data: { items: [] } });
    }
    return pub(reply, {
      items: registry.codes().map((c) => {
        const e = registry.require(c);
        return {
          code: e.code,
          displayName: e.displayName,
          mode: e.mode,
          supportsAutoCashout: e.supportsAutoCashout,
        };
      }),
      timed: registry.timedGames(),
      instant: registry.instantGames(),
    });
  });

  // ---------- blackjack: multi-step hand state ----------
  //
  // A hand is dealt once, then the player hits or stands across separate
  // requests. It is not an instant bet: the outcome is not known at deal time
  // (unless a natural settles it), and it is not a timed round either. The hand
  // row is the state between calls; the shoe is derived from the seed triple
  // stored on that row, so no card order is invented mid-hand.

  // Deal an opening hand and debit the stake.
  app.post("/v1/games/blackjack/hands", async (req, reply) => {
    const idem = idempotentBody(req, req.body);
    if (!idem.ok) return denom(reply, 400, ERROR_CODES.VALIDATION_ERROR, INVALID_IDEMPOTENCY_KEY);
    const parsedHand = blackjackHandBodySchema.safeParse(idem.body);
    if (!parsedHand.success) {
      // the deal debits the stake, so an unshapeable body must be refused before
      // any wallet movement -- the same fail-closed rule the instant route uses
      return denom(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid bet");
    }
    const body = parsedHand.data;
    // the stake is debited from body.userId, so the body must agree with the
    // identity the gateway injected
    const caller = authedUserId(req);
    if (!caller) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    if (body.userId !== caller) {
      return denom(reply, 403, ERROR_CODES.FORBIDDEN, "userId must match the authenticated caller");
    }

    // idempotency before the wallet, so a retried deal replays the hand rather
    // than staking the player twice
    const existing = await repo.findBlackjackHandByIdempotencyKey(body.idempotencyKey, body.userId);
    if (existing) {
      return pub(reply, {
        hand: blackjackView(existing),
        balance: null,
        replay: true,
        ...(existing.status === "settled"
          ? { outcome: blackjackOutcome(existing), payoutDelivered: existing.payoutDelivered }
          : {}),
      });
    }

    const config = await loadConfig();
    const amount = toMoney(body.amount);
    if (toDecimal(amount).lt(toDecimal(config.minBet)) || toDecimal(amount).gt(toDecimal(config.maxBet))) {
      return denom(reply, 422, ERROR_CODES.BET_LIMIT, "amount outside min/max bet");
    }

    const gameRow = await repo.getGameByCode("blackjack");
    if (!gameRow || !gameRow.enabled) {
      return denom(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "game blackjack is not enabled");
    }

    let roundId: string;
    try {
      roundId = await ensureLedgerRound(gameRow.id, "blackjack-ledger");
    } catch (err) {
      req.log.error({ err }, "could not resolve a blackjack ledger round");
      return denom(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "could not prepare a blackjack round");
    }

    const seed = await activeSeed();
    const userSeed = await repo.getUserSeed(body.userId, seed.id);
    const clientSeed = clientSeedFor(userSeed);
    const nonce = await repo.nextUserSeedNonce(body.userId, seed.id);
    const nonceNumber = Number(nonce);
    if (!Number.isSafeInteger(nonceNumber) || nonceNumber < 0) {
      return denom(reply, 500, ERROR_CODES.INTERNAL_ERROR, "stored nonce is not a usable number");
    }

    // Deterministic from the client key: a double-tap produces the same bet id,
    // so the wallet's own idempotency dedupes the debit instead of taking two
    // stakes, and the losing request can replay the winner's hand.
    const betId = deterministicUuid(`blackjack-bet:${body.userId}:${body.idempotencyKey}`);
    const wm = await wallet.debit({ userId: body.userId, amount, type: "bet", idempotencyKey: `bet:${betId}` });
    if (!wm.ok) {
      if (wm.code === "IDEMPOTENCY_CONFLICT") {
        const twin = await findReplayBlackjackHand(repo, body.idempotencyKey, body.userId);
        if (twin) {
          return pub(reply, {
            hand: blackjackView(twin),
            balance: null,
            replay: true,
            ...(twin.status === "settled"
              ? { outcome: blackjackOutcome(twin), payoutDelivered: twin.payoutDelivered }
              : {}),
          });
        }
      }
      const status = wm.code === "INSUFFICIENT_FUNDS" ? 422 : wm.code === "IDEMPOTENCY_CONFLICT" ? 409 : 500;
      return denom(reply, status, (wm.code ?? ERROR_CODES.SERVICE_UNAVAILABLE) as string, wm.message ?? "wallet debit failed");
    }

    try {
      await repo.insertBet({
        id: betId,
        userId: body.userId,
        roundId,
        gameId: gameRow.id,
        amount,
        autoCashout: null,
        clientSeed,
        nonce,
        idempotencyKey: body.idempotencyKey,
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const twin = await findReplayBlackjackHand(repo, body.idempotencyKey, body.userId);
        if (twin) {
          return pub(reply, {
            hand: blackjackView(twin),
            balance: null,
            replay: true,
            ...(twin.status === "settled"
              ? { outcome: blackjackOutcome(twin), payoutDelivered: twin.payoutDelivered }
              : {}),
          });
        }
        return denom(reply, 409, "IDEMPOTENCY_CONFLICT", "a duplicate hand is still being created");
      }
      // no hand exists and the stake is already held: return it rather than leave
      // the money in escrow for a hand that cannot be recorded
      const refund = await wallet.credit({
        userId: body.userId,
        amount,
        type: "bet_refund",
        idempotencyKey: `blackjack-rollback:${betId}`,
      });
      req.log.error({ err, userId: body.userId, refunded: refund.ok }, "blackjack bet insert failed; stake returned");
      throw err;
    }

    const deck = deriveDeck(seed.seed, clientSeed, nonceNumber);
    const dealt = dealInitialHands(deck);
    const natural = resolveNatural(dealt.playerCards, dealt.dealerCards);

    let hand: BlackjackHandRow;
    try {
      hand = await repo.insertBlackjackHand({
        id: randomUUID(),
        userId: body.userId,
        gameId: gameRow.id,
        roundId,
        betId,
        amount,
        playerCards: dealt.playerCards,
        dealerCards: dealt.dealerCards,
        deckIndex: dealt.deckIndex,
        serverSeedId: seed.id,
        clientSeed,
        nonce,
        idempotencyKey: body.idempotencyKey,
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const twin = await findReplayBlackjackHand(repo, body.idempotencyKey, body.userId);
        if (twin) {
          return pub(reply, {
            hand: blackjackView(twin),
            balance: null,
            replay: true,
            ...(twin.status === "settled"
              ? { outcome: blackjackOutcome(twin), payoutDelivered: twin.payoutDelivered }
              : {}),
          });
        }
      }
      // the bet row exists but the hand does not: cancel it and give the stake
      // back, so the ledger never holds money for a hand nobody can play
      await repo.setBetCancelled(betId);
      const refund = await wallet.credit({
        userId: body.userId,
        amount,
        type: "bet_refund",
        idempotencyKey: `blackjack-rollback:${betId}`,
      });
      req.log.error({ err, userId: body.userId, refunded: refund.ok }, "blackjack hand insert failed; stake returned");
      throw err;
    }

    if (natural) {
      const settlement = await settleBlackjack(
        hand,
        dealt.deckIndex,
        { playerCards: dealt.playerCards, dealerCards: dealt.dealerCards, deckIndex: dealt.deckIndex },
        natural.result,
        natural.multiplier,
      );
      return pub(reply, {
        hand: blackjackView(settlement.hand),
        outcome: blackjackOutcome(settlement.hand),
        balance: settlement.balance ?? wm.balance,
        payoutDelivered: settlement.payoutDelivered,
        replay: !settlement.settledNow,
      });
    }

    return pub(reply, { hand: blackjackView(hand), balance: wm.balance, replay: false });
  });

  // Draw one card for the player.
  app.post("/v1/games/blackjack/hands/:id/hit", async (req, reply) => {
    const caller = authedUserId(req);
    if (!caller) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const hand = await repo.getBlackjackHand((req.params as { id: string }).id);
    if (!hand) return denom(reply, 404, ERROR_CODES.NOT_FOUND, "hand not found");
    if (hand.userId !== caller) return denom(reply, 403, ERROR_CODES.FORBIDDEN, "hand belongs to another user");
    if (hand.status === "settled") {
      return denom(reply, 422, ERROR_CODES.BET_WINDOW_CLOSED, "hand is already settled");
    }

    const seed = await repo.getServerSeed(hand.serverSeedId);
    if (!seed) return denom(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "hand seed is unavailable");
    const deck = deriveDeck(seed.seed, hand.clientSeed, Number(hand.nonce));
    const card = deck[hand.deckIndex];
    if (card === undefined) return denom(reply, 500, ERROR_CODES.INTERNAL_ERROR, "the shoe is exhausted");

    const playerCards = [...hand.playerCards, card];
    const deckIndex = hand.deckIndex + 1;

    if (handValue(playerCards).total > 21) {
      // a bust is settled on the hit that caused it; the dealer never acts on a
      // busted player hand
      const settlement = await settleBlackjack(
        hand,
        hand.deckIndex,
        { playerCards, dealerCards: hand.dealerCards, deckIndex },
        "lost",
        0,
      );
      return pub(reply, {
        hand: blackjackView(settlement.hand),
        outcome: blackjackOutcome(settlement.hand),
        balance: null,
        payoutDelivered: settlement.payoutDelivered,
        replay: !settlement.settledNow,
      });
    }

    const updated = await repo.updateBlackjackHand(hand.id, hand.deckIndex, {
      playerCards,
      dealerCards: hand.dealerCards,
      deckIndex,
      status: "player_turn",
      result: null,
      multiplier: null,
      payout: hand.payout,
      settledAt: null,
    });
    if (!updated) {
      // another hit won the conditional update; report the state that actually won
      const current = (await repo.getBlackjackHand(hand.id)) ?? hand;
      return pub(reply, { hand: blackjackView(current), balance: null, replay: true });
    }
    return pub(reply, { hand: blackjackView(updated), balance: null, replay: false });
  });

  // Stand: the dealer plays, then the hand settles.
  app.post("/v1/games/blackjack/hands/:id/stand", async (req, reply) => {
    const caller = authedUserId(req);
    if (!caller) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const hand = await repo.getBlackjackHand((req.params as { id: string }).id);
    if (!hand) return denom(reply, 404, ERROR_CODES.NOT_FOUND, "hand not found");
    if (hand.userId !== caller) return denom(reply, 403, ERROR_CODES.FORBIDDEN, "hand belongs to another user");

    if (hand.status === "settled") {
      // a retry is the only way a player can recover a win whose credit failed;
      // the payout key is stable, so this can never pay twice
      const retried = await retryBlackjackPayout(hand);
      return pub(reply, {
        hand: blackjackView(retried.hand),
        outcome: blackjackOutcome(retried.hand),
        balance: retried.balance,
        payoutDelivered: retried.payoutDelivered,
        replay: true,
      });
    }

    const seed = await repo.getServerSeed(hand.serverSeedId);
    if (!seed) return denom(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "hand seed is unavailable");
    const deck = deriveDeck(seed.seed, hand.clientSeed, Number(hand.nonce));
    const played = playDealer(hand.dealerCards, deck, hand.deckIndex);
    const resolution = resolveStand(hand.playerCards, played.dealerCards);

    const settlement = await settleBlackjack(
      hand,
      hand.deckIndex,
      { playerCards: hand.playerCards, dealerCards: played.dealerCards, deckIndex: played.deckIndex },
      resolution.result,
      resolution.multiplier,
    );
    return pub(reply, {
      hand: blackjackView(settlement.hand),
      outcome: blackjackOutcome(settlement.hand),
      balance: settlement.balance,
      payoutDelivered: settlement.payoutDelivered,
      replay: !settlement.settledNow,
    });
  });

  // Read a hand. The hole card stays hidden until settlement, so this is also
  // safe to poll or to revisit after a reconnect.
  app.get("/v1/games/blackjack/hands/:id", async (req, reply) => {
    const caller = authedUserId(req);
    if (!caller) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const hand = await repo.getBlackjackHand((req.params as { id: string }).id);
    if (!hand) return denom(reply, 404, ERROR_CODES.NOT_FOUND, "hand not found");
    if (hand.userId !== caller) return denom(reply, 403, ERROR_CODES.FORBIDDEN, "hand belongs to another user");
    return pub(reply, { hand: blackjackView(hand) });
  });

  // ---------- multiplayer poker: the table surface ----------
  //
  // Five routes around one shared row. Every mutation reads the row, computes
  // the next state with the pure state machine, and commits it with a
  // compare-and-swap on `version`; the loser of a race re-reads and
  // recomputes against the state that won rather than overwriting it.

  // Read the table. Also the settlement retry: a hand that ended owes its
  // payouts, and a credit that failed is repaired here -- the player has no
  // other surface that can safely re-run settlement.
  app.get("/v1/games/poker/table", async (req, reply) => {
    const caller = authedUserId(req);
    if (!caller) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    let row = await ensurePokerTable();
    row = await settlePokerIfDone(req, row);
    return pub(reply, pokerTablePayload(row, caller));
  });

  // Seat a player. A duplicate join replays rather than conflicts: the state
  // the request asked for is already the state that holds.
  app.post("/v1/games/poker/table/join", async (req, reply) => {
    const parsed = pokerSeatBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return denom(reply, 400, ERROR_CODES.VALIDATION_ERROR, "userId must be a valid identifier");
    }
    const body = parsed.data;
    const caller = authedUserId(req);
    if (!caller) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    if (body.userId !== caller) {
      return denom(reply, 403, ERROR_CODES.FORBIDDEN, "userId must match the authenticated caller");
    }

    let row = await ensurePokerTable();
    for (let attempt = 0; attempt < 3; attempt++) {
      let next: TableState;
      try {
        next = joinTable(row.state, body.userId);
      } catch (err) {
        if (!(err instanceof TableError)) throw err;
        if (err.code === "ALREADY_SEATED") {
          return pub(reply, { ...pokerTablePayload(row, caller), replay: true });
        }
        return tableError(reply, err);
      }
      const claimed = await repo.claimPokerTable({
        id: row.id,
        expectedVersion: row.version,
        state: next,
        installment: row.installment,
        settledAt: row.settledAt,
      });
      if (claimed) {
        await publishPokerState(claimed);
        return pub(reply, { ...pokerTablePayload(claimed, caller), replay: false });
      }
      row = (await repo.getPokerTable(row.id)) ?? row;
    }
    return denom(reply, 409, ERROR_CODES.DUPLICATE, "the table changed concurrently; retry");
  });

  // Stand up. Only between hands -- the state machine refuses a seat with
  // money in a live pot, which is the same guard the rules enforce.
  app.post("/v1/games/poker/table/leave", async (req, reply) => {
    const parsed = pokerSeatBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return denom(reply, 400, ERROR_CODES.VALIDATION_ERROR, "userId must be a valid identifier");
    }
    const body = parsed.data;
    const caller = authedUserId(req);
    if (!caller) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    if (body.userId !== caller) {
      return denom(reply, 403, ERROR_CODES.FORBIDDEN, "userId must match the authenticated caller");
    }

    let row = await ensurePokerTable();
    for (let attempt = 0; attempt < 3; attempt++) {
      let next: TableState;
      try {
        next = leaveTable(row.state, body.userId);
      } catch (err) {
        if (!(err instanceof TableError)) throw err;
        // not being seated is the state leaving asks for
        if (err.code === "SEAT_NOT_FOUND") {
          return pub(reply, { ...pokerTablePayload(row, caller), replay: true });
        }
        return tableError(reply, err);
      }
      const claimed = await repo.claimPokerTable({
        id: row.id,
        expectedVersion: row.version,
        state: next,
        installment: row.installment,
        settledAt: row.settledAt,
      });
      if (claimed) {
        await publishPokerState(claimed);
        return pub(reply, { ...pokerTablePayload(claimed, caller), replay: false });
      }
      row = (await repo.getPokerTable(row.id)) ?? row;
    }
    return denom(reply, 409, ERROR_CODES.DUPLICATE, "the table changed concurrently; retry");
  });

  // Deal a hand. Any seated player may; the hand's fixed installment is
  // captured from config here, so a config change mid-hand cannot reprice it.
  app.post("/v1/games/poker/table/hands", async (req, reply) => {
    const caller = authedUserId(req);
    if (!caller) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    let row = await ensurePokerTable();
    if (!row.state.seats.some((s) => s.userId === caller)) {
      return denom(reply, 404, ERROR_CODES.NOT_FOUND, "join the table before dealing a hand");
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      // The previous hand must be fully settled first: starting clears the
      // result the settlement reads, so an unsettled payout would be lost
      // with it. A credit that failed stops the deal rather than skipping it.
      if (row.state.result && !row.settledAt) {
        const settled = await settlePokerIfDone(req, row);
        if (!settled.settledAt) {
          return denom(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "the previous hand has not finished settling");
        }
        row = settled;
        continue;
      }

      const config = await loadConfig();
      const seed = await repo.getServerSeed(row.serverSeedId);
      if (!seed) return denom(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "table seed is unavailable");
      // The shoe for the hand about to be dealt: nonce = the hand number it
      // is about to become, so every hand on the table derives a different
      // deck from the same recorded commitment.
      const deck = deriveDeck(seed.seed, row.clientSeed, row.state.handNo + 1);

      let next: TableState;
      try {
        next = startTableHand(row.state, deck);
      } catch (err) {
        if (!(err instanceof TableError)) throw err;
        return tableError(reply, err);
      }

      const claimed = await repo.claimPokerTable({
        id: row.id,
        expectedVersion: row.version,
        state: next,
        installment: config.minBet,
        settledAt: null,
      });
      if (!claimed) {
        row = (await repo.getPokerTable(row.id)) ?? row;
        continue;
      }
      await publishPokerState(claimed);
      return pub(reply, { ...pokerTablePayload(claimed, caller), replay: false });
    }
    return denom(reply, 409, ERROR_CODES.DUPLICATE, "the table changed concurrently; retry");
  });

  // Fold or post, for the seat whose turn it is.
  app.post("/v1/games/poker/table/acts", async (req, reply) => {
    const parsed = pokerActBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return denom(reply, 400, ERROR_CODES.VALIDATION_ERROR, "action must be fold or post");
    }
    const body = parsed.data;
    const caller = authedUserId(req);
    if (!caller) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    if (body.userId !== caller) {
      return denom(reply, 403, ERROR_CODES.FORBIDDEN, "userId must match the authenticated caller");
    }
    const action: TableAction = body.action;

    let row = await ensurePokerTable();

    for (let attempt = 0; attempt < 3; attempt++) {
      const state = row.state;
      const handNo = state.handNo;
      const readRound = state.round;
      const seat = state.seats.find((s) => s.userId === body.userId);

      // A duplicate whose action is already in the state replays instead of
      // conflicting -- and, for a post, instead of being accepted as a fresh
      // action: once the round has moved on the state machine would post
      // again, taking a second stake for one decision.
      if (seat && readRound >= 0) {
        const applied = action === "fold" ? seat.folded : seat.posts === readRound + 1;
        if (applied) {
          return pub(reply, { ...pokerTablePayload(row, caller), replay: true });
        }
      }

      let next: TableState;
      try {
        next = actTable(state, body.userId, action);
      } catch (err) {
        if (!(err instanceof TableError)) throw err;
        return tableError(reply, err);
      }

      /**
       * A post's stake moves before the state commits.
       *
       * The order matters: a committed post with no money behind it would
       * inflate the pot past the money held and the settlement would pay out
       * more than was ever debited. Holding the stake first has the opposite
       * failure -- money escrowed against a post that never commits -- and
       * every path below either commits the post, replays it, or returns the
       * stake.
       */
      let betId: string | null = null;
      let ledgerRoundId: string | null = null;
      let postBalance: string | null = null;
      if (action === "post") {
        // Deterministic in table, hand, seat and round: a duplicate post hits
        // the wallet's own idempotency and can never take a second stake.
        const postKey = `poker-bet:${row.id}:${handNo}:${body.userId}:${readRound}`;
        betId = deterministicUuid(postKey);

        const gameRow = await repo.getGameByCode("poker");
        if (!gameRow || !gameRow.enabled) {
          return denom(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "game poker is not enabled");
        }
        ledgerRoundId = await ensureLedgerRound(gameRow.id, "poker-ledger");

        let bet = await repo.findBetByIdempotencyKey(postKey, body.userId);
        if (!bet) {
          const wm = await wallet.debit({
            userId: body.userId,
            amount: row.installment,
            type: "bet",
            idempotencyKey: `bet:${betId}`,
          });
          if (!wm.ok) {
            if (wm.code === "IDEMPOTENCY_CONFLICT") {
              // the twin's debit committed before its bet row; wait for the
              // row so the loser reports the post that exists, not a conflict
              const twin = await findReplayBet(repo, postKey, body.userId);
              if (twin) bet = twin;
            }
            if (!bet) {
              req.log.error(
                { userId: body.userId, code: wm.code, postKey },
                "poker post debit failed with no bet row to replay",
              );
              const status =
                wm.code === "INSUFFICIENT_FUNDS" ? 422 : wm.code === "IDEMPOTENCY_CONFLICT" ? 409 : 500;
              return denom(
                reply,
                status,
                (wm.code ?? ERROR_CODES.SERVICE_UNAVAILABLE) as string,
                wm.message ?? "wallet debit failed",
              );
            }
          } else {
            postBalance = wm.balance ?? null;
            try {
              await repo.insertBet({
                id: betId,
                userId: body.userId,
                roundId: ledgerRoundId,
                gameId: gameRow.id,
                amount: row.installment,
                autoCashout: null,
                clientSeed: row.clientSeed,
                nonce: String(handNo),
                idempotencyKey: postKey,
              });
            } catch (err) {
              if (isUniqueViolation(err)) {
                const twin = await repo.findBetByIdempotencyKey(postKey, body.userId);
                if (twin) bet = twin;
              }
              if (!bet) {
                // no bet row can be written and the stake is held: return it
                // rather than leave money escrowed against an unrecordable post
                const refund = await wallet.credit({
                  userId: body.userId,
                  amount: row.installment,
                  type: "bet_refund",
                  idempotencyKey: `poker-rollback:${betId}`,
                });
                req.log.error({ err, refunded: refund.ok }, "poker post insert failed; stake returned");
                throw err;
              }
            }
          }
        }
      }

      const claimed = await repo.claimPokerTable({
        id: row.id,
        expectedVersion: row.version,
        state: next,
        installment: row.installment,
        settledAt: row.settledAt,
      });

      if (!claimed) {
        const fresh = (await repo.getPokerTable(row.id)) ?? row;
        row = fresh;
        const freshSeat = fresh.state.seats.find((s) => s.userId === body.userId);

        /**
         * Refuse an action whose stake was just returned.
         *
         * Once the post's key has been refunded, accepting that post later
         * would debit the same wallet key again -- which replays as success
         * without moving money -- so a stake-less post must be impossible
         * from here on. Re-running the state machine is what proves that:
         * it refuses a finished hand and a folded seat, which is exactly
         * where a refund is issued.
         */
        const refuse = (): FastifyReply => {
          try {
            // captured rather than read from `body` inside the closure: TS
            // resets property narrowing in a nested function
            actTable(fresh.state, caller, action);
          } catch (err) {
            if (err instanceof TableError) return tableError(reply, err);
            throw err;
          }
          return denom(reply, 409, ERROR_CODES.DUPLICATE, "the action could not be applied; retry");
        };

        if (betId !== null) {
          const bet = await repo.getBet(betId);
          const held = bet !== null && bet.status === "placed";

          if (fresh.state.handNo !== handNo) {
            // the hand moved on. A post that reached the settled hand is
            // settled with it; one that did not must not keep the stake.
            if (held) {
              await repo.setBetCancelled(betId);
              const refund = await wallet.credit({
                userId: body.userId,
                amount: fresh.installment,
                type: "bet_refund",
                idempotencyKey: `poker-rollback:${betId}`,
              });
              req.log.error({ betId, refunded: refund.ok }, "poker post lost its hand; stake returned");
            }
            return pub(reply, { ...pokerTablePayload(fresh, caller), replay: true });
          }

          if (freshSeat) {
            const applied = action === "fold" ? freshSeat.folded : freshSeat.posts > readRound;
            if (applied) {
              return pub(reply, { ...pokerTablePayload(fresh, caller), replay: true });
            }
            if (held && (fresh.state.status !== "playing" || freshSeat.folded)) {
              // this post can never enter a pot: the hand is over or the seat
              // is out, so the stake goes back instead of sitting forever
              // against a post nothing will ever read
              await repo.setBetCancelled(betId);
              const refund = await wallet.credit({
                userId: body.userId,
                amount: fresh.installment,
                type: "bet_refund",
                idempotencyKey: `poker-rollback:${betId}`,
              });
              req.log.error({ betId, refunded: refund.ok }, "poker post can no longer apply; stake returned");
              return refuse();
            }
          }
          // not applied but still possible: recompute against the state that
          // won. The stake is already held under this post's key, so the next
          // attempt finds the bet row and skips the debit -- which is also how
          // a twin that died between its debit and its claim gets repaired.
          continue;
        }

        // a fold has no money to worry about: recompute, or report what the
        // winning state now says about this seat
        if (freshSeat) {
          const applied = action === "fold" ? freshSeat.folded : freshSeat.posts > readRound;
          if (applied) {
            return pub(reply, { ...pokerTablePayload(fresh, caller), replay: true });
          }
          if (fresh.state.handNo !== handNo || fresh.state.status !== "playing") {
            return pub(reply, { ...pokerTablePayload(fresh, caller), replay: true });
          }
        }
        continue;
      }

      if (action === "post" && betId !== null && ledgerRoundId !== null) {
        await publish("bet.placed", {
          betId,
          userId: body.userId,
          roundId: ledgerRoundId,
          game: "poker",
          amount: row.installment,
        });
      }

      // A hand that just ended pays out here. A failed credit leaves it
      // unsettled on purpose; the read route retries until it completes.
      let responseRow = claimed;
      if (next.result !== null) {
        responseRow = await settlePokerIfDone(req, claimed);
      }
      await publishPokerState(responseRow);
      return pub(reply, {
        ...pokerTablePayload(responseRow, caller),
        balance: postBalance,
        replay: false,
      });
    }
    return denom(reply, 409, ERROR_CODES.DUPLICATE, "the action could not be applied; retry");
  });

  app.get("/v1/games/fairness/seeds", async (req, reply) => {
    const userId = authedUserId(req);
    if (!userId) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const seeds = await resolveUserSeed(userId);
    await repo.getOrCreateUserSeed(userId, (await activeSeed()).id, seeds.clientSeed, "0");
    return pub(reply, seeds);
  });

  app.post("/v1/games/fairness/client-seed", async (req, reply) => {
    const userId = authedUserId(req);
    if (!userId) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const parsed = clientSeedSchema.safeParse((req.body as { clientSeed?: string })?.clientSeed);
    if (!parsed.success) return denom(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid client seed");
    const seed = await activeSeed();
    await repo.setUserSeedClientSeed(userId, seed.id, parsed.data);
    return pub(reply, await resolveUserSeed(userId));
  });

  app.post("/v1/games/fairness/rotate", async (req, reply) => {
    /**
     * Rotation reveals the previous server seed to everyone, so a player token
     * must never be enough to trigger it. This is an internal operation: only
     * a service token (held by internal callers/admin tooling) can rotate.
     */
    if (!serviceAuthed(req)) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const current = await engine.readCurrentRound();
    if (current && (current.status === "waiting" || current.status === "running")) {
      return denom(reply, 422, ERROR_CODES.BET_WINDOW_CLOSED, "cannot rotate server seed while a round is active");
    }
    const oldSeed = await activeSeed();
    await repo.revealServerSeed(oldSeed.id);
    const newSeed = await repo.createServerSeed(randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, ""));
    return pub(reply, {
      revealedSeed: oldSeed.seed,
      revealedSeedHash: oldSeed.seedHash,
      serverSeedHash: newSeed.seedHash,
    });
  });

  app.get("/v1/games/fairness/verify/:roundId", async (req, reply) => {
    const round = await repo.getRound((req.params as { roundId: string }).roundId);
    if (!round) return denom(reply, 404, ERROR_CODES.NOT_FOUND, "round not found");
    const serverSeed = await repo.getServerSeed(round.serverSeedId);
    const revealed = serverSeed?.revealed === true;
    // The shared contract predates staged disclosure, so this local extension
    // adds the committed hash and nullable pre-reveal fields without editing a
    // package owned by another agent. Everything the verifier needs arrives
    // together, and nothing identifying the round is disclosed before reveal.
    interface RevealedVerifyResult extends Omit<FairnessVerifyResult, "clientSeed" | "nonce"> {
      serverSeedHash: string | null;
      clientSeed: string | null;
      nonce: number | null;
    }
    const result: RevealedVerifyResult = {
      roundId: round.id,
      game: game.code,
      serverSeed: revealed ? serverSeed!.seed : null,
      serverSeedHash: revealed ? serverSeed!.seedHash : null,
      clientSeed: revealed ? round.clientSeed : null,
      nonce: revealed ? Number(round.nonce) : null,
      // The crash point is the secret the hash commits to. Withhold it -- and
      // the client seed/nonce that reproduce it -- until the seed is revealed.
      crashPoint: revealed ? round.crashPoint : null,
      verifiedAt: new Date().toISOString(),
    };
    return pub(reply, result);
  });

  /**
   * Authoritative reconnect state for one player.
   *
   * Realtime is a transport and must not read Game's Redis or Postgres directly,
   * so it asks for a read model here. Nothing in this payload can place a bet or
   * move money: the current round's crash point is masked until it is over, and no
   * raw server seed is ever returned. Balance is added by Realtime from Wallet.
   */
  app.get("/internal/snapshot/:userId", async (req, reply) => {
    if (!serviceAuthed(req)) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const userId = (req.params as { userId: string }).userId;
    if (!userId) return denom(reply, 400, ERROR_CODES.VALIDATION_ERROR, "missing user id");

    const config = await loadConfig();
    const current = await engine.readCurrentRound();
    const isTerminal = current?.status === "crashed" || current?.status === "settled";
    const roundBets = current ? await repo.listRoundBets(current.roundId) : [];
    const myBets = roundBets
      .filter((bet) => bet.userId === userId)
      .map((bet) => ({
        betId: bet.id,
        roundId: bet.roundId,
        amount: bet.amount,
        autoCashout: bet.autoCashout,
        status: bet.status,
        clientSeed: bet.clientSeed,
        nonce: Number(bet.nonce),
        payout: bet.payout,
      }));
    const recentHistory = (await repo.listRecentRounds(game.id, 20)).map((r) => ({
      roundId: r.id,
      status: r.status,
      ...(r.status === "crashed" || r.status === "settled" ? { crashPoint: r.crashPoint } : {}),
      serverSeedHash: r.seedHash,
      ...(r.endedAt ? { endedAt: r.endedAt } : {}),
    }));

    const snapshot: RoundSnapshotPayload = {
      roundId: current?.roundId ?? null,
      status: current?.status ?? "idle",
      ...(current?.serverSeedHash ? { serverSeedHash: current.serverSeedHash } : {}),
      ...(current?.startsAt ? { startsAt: current.startsAt } : {}),
      ...(current?.startedAt ? { startedAt: current.startedAt } : {}),
      ...(current?.multiplier ? { multiplier: current.multiplier } : {}),
      ...(current && isTerminal && current.crashPoint ? { crashPoint: current.crashPoint } : {}),
      myBets,
      recentHistory,
      limits: {
        minBet: config.minBet,
        maxBet: config.maxBet,
        maxPayout: config.maxPayout,
        autoCashoutMin: "1.01000000",
        autoCashoutMax: "1000.00000000",
      },
    };
    return pub(reply, snapshot);
  });

  // ---------- internal: bets (called by realtime gateway) ----------
  /**
   * The single internal placement path. Both the service-token REST route and
   * server-side auto-bet sessions call this, so wallet debit, min/max checks,
   * conditional WAITING insert, idempotency and event fan-out cannot be
   * bypassed by either caller.
   */
  type PlacementOutcome =
    | { ok: true; data: Record<string, unknown> }
    | { ok: false; status: number; code: string; message: string; insufficientFunds?: boolean };
  const fail = (status: number, code: string, message: string, insufficientFunds = false): PlacementOutcome =>
    ({ ok: false, status, code, message, insufficientFunds });
  const succeed = (data: Record<string, unknown>): PlacementOutcome => ({ ok: true, data });
  const placeBetInternal = async (
    body: { userId: string; roundId: string; amount: Money; idempotencyKey: string; autoCashout?: Money; panel?: BetPanel },
    log: RouteLogger,
  ): Promise<PlacementOutcome> => {
    // Replays are answered before the round-window check. A duplicate request
    // arrives with the same key even after the round has crashed and settled;
    // its bet is already decided, so the DB row is the answer. Refusing it here
    // used to tell a player whose bet won or lost that no bet existed.
    const existing = await repo.findBetByIdempotencyKey(body.idempotencyKey, body.userId);
    if (existing) return succeed({ bet: await restoreReplayBet(engine, existing), replay: true });

    // A terminal closed-window outcome is just as replayable as a placed bet.
    // Answering it here prevents a retry from spending the already-spent wallet
    // debit a second time and inserting a free bet in a later round.
    const rollback = await repo.getBetRollback(body.idempotencyKey);
    if (rollback) {
      const requested = toMoney(body.amount);
      if (rollback.userId !== body.userId || !toDecimal(rollback.amount).eq(toDecimal(requested))) {
        return fail(409, ERROR_CODES.IDEMPOTENCY_CONFLICT, "idempotency key belongs to another bet");
      }
      const outcome = await recordBetRollbackAndRefund(
        repo,
        wallet,
        {
          key: body.idempotencyKey,
          refundKey: `bet-rollback:${deterministicUuid(body.idempotencyKey)}`,
          userId: body.userId,
          roundId: rollback.roundId,
          amount: rollback.amount,
        },
        log,
      );
      return fail(422, ERROR_CODES.BET_WINDOW_CLOSED, outcome === "refunded" ? "previous bet was rejected; stake refunded" : "previous bet was rejected; refund pending",);
    }

    const round = await engine.readCurrentRound();
    if (!round || round.roundId !== body.roundId) {
      return fail(404, ERROR_CODES.NOT_FOUND, "round not found");
    }
    if (round.status !== "waiting") {
      return fail(422, ERROR_CODES.BET_WINDOW_CLOSED, "bets only accepted in WAITING");
    }
    const config = await loadConfig();
    const amount = toMoney(body.amount);
    if (toDecimal(amount).lt(toDecimal(config.minBet)) || toDecimal(amount).gt(toDecimal(config.maxBet))) {
      return fail(422, ERROR_CODES.BET_LIMIT, "amount outside min/max bet");
    }
    let autoCashout: Money | null = null;
    if (body.autoCashout) {
      autoCashout = toMoney(body.autoCashout);
      if (toDecimal(autoCashout).lte(1)) return fail(422, ERROR_CODES.VALIDATION_ERROR, "autoCashout must be above 1");
      // max_payout applies to automatic cash-outs as well as manual ones:
      // without this check a maxBet stake with a ~10000x target could commit
      // the house to a payout far beyond the configured exposure limit.
      if (toDecimal(moneyMul(amount, autoCashout)).gt(toDecimal(config.maxPayout))) {
        return fail(422, ERROR_CODES.BET_LIMIT, "auto-cashout payout exceeds max payout");
      }
    }

    /**
     * The idempotency key is a check-then-act with a wallet debit in the middle, so
     * two concurrent requests carrying the same key -- which is precisely what a
     * double-tap or a reconnect-retry produces -- could both see "no existing bet",
     * both debit the wallet, and then collide on the unique constraint and 500.
     *
     * Two things close it, and both lean on guarantees that already exist rather than
     * adding a new table:
     *
     *  1. **The wallet key is derived from the client's key**, not from a fresh
     *     `betId` UUID. It previously was, which meant the wallet's own idempotency
     *     could not help: two requests produced two different keys and both debits
     *     succeeded, so a double-tap took the money twice before anything complained.
     *     Deriving it makes the wallet dedupe, and the loser gets
     *     `IDEMPOTENCY_CONFLICT` rather than a second debit.
     *  2. **A losing insert replays instead of throwing**, so the second request
     *     returns the first one's bet rather than an error the player would read as
     *     "the bet failed" -- when in fact the bet succeeded.
     */
    const betId = randomUUID();
    /**
     * `bet:<uuid>` derived deterministically from the client's idempotency key.
     *
     * Deterministic is the point: two requests carrying the same key must produce the
     * same wallet key, or the wallet cannot dedupe them and the money is taken twice.
     *
     * It has to stay uuid-shaped as well, because the wallet client derives
     * `referenceId` from the part after the colon and that column is a uuid -- passing
     * the raw client key through produced `VALIDATION_ERROR` on every bet, which is
     * how this was found rather than reasoned out.
     */
    const walletKey = `bet:${deterministicUuid(body.idempotencyKey)}`;
    const wm = await wallet.debit({ userId: body.userId, amount, type: "bet", idempotencyKey: walletKey });
    if (!wm.ok) {
      // A conflict here means the twin of this very request already paid. Report it as
      // the replay it is, not as a failure: the player's money is held once, and
      // telling them their bet failed would be the wrong answer.
      if (wm.code === "IDEMPOTENCY_CONFLICT") {
        // the winner has paid but may not have written its bet row yet, so wait for it
        const settled = await findReplayBet(repo, body.idempotencyKey, body.userId);
        if (settled) return succeed({ bet: await restoreReplayBet(engine, settled), replay: true });
        const rejected = await repo.getBetRollback(body.idempotencyKey);
        if (rejected) {
          return fail(422, ERROR_CODES.BET_WINDOW_CLOSED, "previous bet was rejected; stake refunded");
        }
      }
      const code = wm.code === "INSUFFICIENT_FUNDS" ? wm.code : wm.code ?? ERROR_CODES.UNAUTHORIZED;
      const status = wm.code === "INSUFFICIENT_FUNDS" ? 422 : wm.code === "IDEMPOTENCY_CONFLICT" ? 409 : 500;
      return fail(status, code as string, wm.message ?? "wallet debit failed", wm.code === "INSUFFICIENT_FUNDS");
    }

    const userSeed = await repo.getUserSeed(body.userId, (await activeSeed()).id);
    const clientSeed = clientSeedFor(userSeed);
    const nonce = await repo.nextUserSeedNonce(body.userId, (await activeSeed()).id);

    let bet: BetRow;
    try {
      // The WAITING check is part of the INSERT, not the earlier read. The
      // wallet debit may take long enough for the leader to start the round;
      // writing the bet anyway would leave a stake held against a round that
      // can no longer settle it. A null result is that race, so refund here.
      const inserted = await repo.insertBetIfWaiting({
        id: betId,
        userId: body.userId,
        roundId: round.roundId,
        gameId: game.id,
        amount,
        autoCashout,
        clientSeed,
        nonce,
        idempotencyKey: body.idempotencyKey,
        panel: body.panel,
      });
      if (!inserted) {
        const outcome = await recordBetRollbackAndRefund(
          repo,
          wallet,
          {
            key: body.idempotencyKey,
            refundKey: `bet-rollback:${deterministicUuid(body.idempotencyKey)}`,
            userId: body.userId,
            roundId: round.roundId,
            amount,
          },
          log,
        );
        log.warn(
          { userId: body.userId, roundId: round.roundId, outcome },
          "round closed while bet was being placed; terminal refund recorded",
        );
        return fail(422, ERROR_CODES.BET_WINDOW_CLOSED, outcome === "refunded" ? "bets only accepted in WAITING; stake refunded" : "bets only accepted in WAITING; refund pending",);
      }
      bet = inserted;
    } catch (err) {
      /**
       * The unique constraint on `idempotency_key` is the last line of defence, and it
       * firing means a twin of this request won the race. Replay its bet rather than
       * surfacing a 500: the money was debited exactly once (the wallet key is derived
       * from the same key), and reporting a failure here would tell the player their
       * bet did not happen when it did.
       */
      if (isUniqueViolation(err) && body.idempotencyKey) {
        // the conflicting row is committed by the time 23505 surfaces, so this lookup
        // normally hits first time; it shares the helper so both replay paths behave
        // identically rather than one of them being quietly racy
        const settled = await findReplayBet(repo, body.idempotencyKey, body.userId);
        if (settled) return succeed({ bet: await restoreReplayBet(engine, settled), replay: true });
      }
      /**
       * The insert failed for a real reason, so no bet exists -- and the stake is
       * already sitting in escrow. Left alone, the player's money is held against a bet
       * that does not exist, discoverable only by reading logs.
       *
       * Return it. The refund carries a key derived from the same client idempotency
       * key, so it is itself replayable and cannot double-refund if this handler is
       * somehow reached twice. The stake comes back whole because the bet never
       * happened; there is nothing to net it against.
       *
       * A client retry with the *same* key now sees the durable rollback record
       * before it reaches the wallet, so it cannot turn the spent debit into a
       * free bet. A retry with a fresh key is a new attempt.
       */
      if (body.idempotencyKey) {
        const outcome = await recordBetRollbackAndRefund(
          repo,
          wallet,
          {
            key: body.idempotencyKey,
            refundKey: `bet-rollback:${deterministicUuid(body.idempotencyKey)}`,
            userId: body.userId,
            roundId: round.roundId,
            amount,
          },
          log,
        );
        log.error(
          { err, userId: body.userId, roundId: round.roundId, outcome },
          "bet insert failed; terminal refund recorded",
        );
      }
      throw err;
    }
    try {
      await engine.addLiveBet(round.roundId, { betId, userId: body.userId, amount, autoCashout, status: "placed" });
    } catch (err) {
      // The stake is already debited and the bet row already committed. Without
      // the live hash, auto-cashout would never see this bet while crash
      // settlement still would, so refund it and close the row rather than
      // leaving the player with a silent loser after a Redis blip.
      const outcome = await recordBetRollbackAndRefund(
        repo,
        wallet,
        {
          key: body.idempotencyKey,
          refundKey: `bet-rollback:${deterministicUuid(body.idempotencyKey)}`,
          userId: body.userId,
          roundId: round.roundId,
          amount,
        },
        log,
      );
      if (outcome === "refunded") await repo.claimBetCancel(bet.id, bet.roundId);
      log.error(
        { err, betId, userId: body.userId, roundId: round.roundId, outcome },
        "live bet activation failed; terminal refund recorded",
      );
      return fail(
        500,
        ERROR_CODES.SERVICE_UNAVAILABLE,
        outcome === "refunded" ? "bet could not be activated; stake refunded" : "bet could not be activated; refund pending",
      );
    }
    metrics.stake(amount, game.code);
    await publish("bet.placed", {
      betId,
      userId: body.userId,
      roundId: round.roundId,
      game: game.code,
      amount,
      panel: body.panel ?? "f",
    });
    return succeed({ bet, balance: wm.balance, roundNumber: Number(round.roundNumber) });
  };

  app.post("/internal/bets/place", async (req, reply) => {
    if (!serviceAuthed(req)) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const parsedBet = crashBetBodySchema.safeParse(req.body);
    if (!parsedBet.success) {
      // internal caller, but the money grammar and identifiers still have to be
      // sound before a debit; a malformed placement is a 400, never a transfer
      return denom(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid bet");
    }
    const result = await placeBetInternal(parsedBet.data, req.log);
    if (!result.ok) return denom(reply, result.status, result.code, result.message);
    return pub(reply, result.data);
  });

  // ---------- server-side auto-bet sessions ----------

  /** Both naming styles are exposed so the web normalizer needs no translation. */
  const autoSessionView = (s: AutoBetSessionRow): Record<string, unknown> => ({
    id: s.id,
    userId: s.userId,
    panel: s.panel,
    amount: s.amount,
    autoCashout: s.autoCashout,
    targetMultiplier: s.targetMultiplier,
    rounds: s.roundsTotal,
    roundsTotal: s.roundsTotal,
    roundsPlayed: s.roundsPlayed,
    roundsLeft: s.roundsRemaining,
    roundsRemaining: s.roundsRemaining,
    stopOnLoss: s.stopOnLoss,
    stopProfit: s.stopProfit,
    stopRules: {
      balanceBelow: s.balanceBelow,
      singleWinAbove: s.singleWinAbove,
      totalLossLimit: s.totalLossLimit,
    },
    profit: s.profit,
    status: s.status,
    lastRoundId: s.lastRoundId,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    stoppedAt: s.stoppedAt,
  });

  // The engine calls this at a WAITING boundary. It is the same code path as
  // POST /internal/bets/place, so a session can never skip wallet debit,
  // min/max limits, the conditional insert or idempotent settlement.
  engine.setAutoBetPlacer(async (input) => {
    const result = await placeBetInternal(
      {
        userId: input.userId,
        roundId: input.roundId,
        amount: input.amount,
        autoCashout: input.autoCashout ?? undefined,
        idempotencyKey: input.idempotencyKey,
        panel: input.panel,
      },
      app.log,
    );
    if (!result.ok) {
      app.log.warn({ code: result.code, panel: input.panel }, "auto bet placement rejected");
      return { ok: false, insufficientFunds: result.insufficientFunds };
    }
    return { ok: true };
  });

  app.get("/v1/games/crash/auto-sessions", async (req, reply) => {
    const userId = authedUserId(req);
    if (!userId) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const sessions = await repo.listAutoSessions(userId);
    return pub(reply, { items: sessions.map(autoSessionView) });
  });

  app.post("/v1/games/crash/auto-sessions", async (req, reply) => {
    const userId = authedUserId(req);
    if (!userId) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const parsed = autoSessionBodySchema.safeParse(req.body);
    if (!parsed.success) return denom(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid auto-bet session");
    const body = parsed.data;
    const config = await loadConfig();
    const amount = toMoney(body.amount);
    if (toDecimal(amount).lt(toDecimal(config.minBet)) || toDecimal(amount).gt(toDecimal(config.maxBet))) {
      return denom(reply, 422, ERROR_CODES.BET_LIMIT, "amount outside min/max bet");
    }
    const effectiveTarget = body.autoCashout ?? body.targetMultiplier ?? null;
    if (effectiveTarget !== null) {
      const target = toMoney(effectiveTarget);
      if (toDecimal(target).lte(1)) return denom(reply, 422, ERROR_CODES.VALIDATION_ERROR, "cashout target must be above 1");
      if (toDecimal(moneyMul(amount, target)).gt(toDecimal(config.maxPayout))) {
        return denom(reply, 422, ERROR_CODES.BET_LIMIT, "cashout target exceeds max payout");
      }
    }

    // Two panels are allowed, but the combined active stake may never exceed
    // maxBet, and one panel may own at most one active session. A retry of the
    // same create must return the original session instead of a 409: callers
    // that timed out after the write otherwise lose the session id and cannot
    // stop what they just started.
    const active = (await repo.listAutoSessions(userId)).filter((s) => s.status === "active");
    const duplicate = active.find((s) => s.panel === body.panel);
    if (duplicate) {
      const sameMoney = (a: Money | null, b: Money | null): boolean =>
        a === null ? b === null : b !== null && toDecimal(a).eq(toDecimal(b));
      const sameRequest =
        sameMoney(duplicate.amount, amount) &&
        sameMoney(duplicate.autoCashout, body.autoCashout ?? null) &&
        sameMoney(duplicate.targetMultiplier, body.targetMultiplier ?? null) &&
        duplicate.roundsTotal === body.rounds &&
        duplicate.stopOnLoss === (body.stopOnLoss ?? false) &&
        sameMoney(duplicate.stopProfit, body.stopProfit ?? null) &&
        sameMoney(duplicate.balanceBelow, body.stopRules?.balanceBelow ?? null) &&
        sameMoney(duplicate.singleWinAbove, body.stopRules?.singleWinAbove ?? null) &&
        sameMoney(duplicate.totalLossLimit, body.stopRules?.totalLossLimit ?? null);
      if (sameRequest) return pub(reply, { session: autoSessionView(duplicate) });
      return denom(reply, 409, ERROR_CODES.DUPLICATE, "an active session already exists for this panel");
    }
    const combined = active.reduce((sum, s) => sum.plus(toDecimal(s.amount)), toDecimal(amount));
    if (combined.gt(toDecimal(config.maxBet))) {
      return denom(reply, 422, ERROR_CODES.BET_LIMIT, "combined active stake exceeds max bet");
    }

    const id = randomUUID();
    try {
      const session = await repo.createAutoSession({
        id, userId, panel: body.panel, amount,
        autoCashout: body.autoCashout ?? null,
        targetMultiplier: body.targetMultiplier ?? null,
        rounds: body.rounds,
        stopOnLoss: body.stopOnLoss ?? false,
        stopProfit: body.stopProfit ?? null,
        balanceBelow: body.stopRules?.balanceBelow ?? null,
        singleWinAbove: body.stopRules?.singleWinAbove ?? null,
        totalLossLimit: body.stopRules?.totalLossLimit ?? null,
      });
      return pub(reply, { session: autoSessionView(session) });
    } catch (err) {
      if (isUniqueViolation(err)) {
        return denom(reply, 409, ERROR_CODES.DUPLICATE, "an active session already exists for this panel");
      }
      throw err;
    }
  });

  app.post("/v1/games/crash/auto-sessions/:id/stop", async (req, reply) => {
    const userId = authedUserId(req);
    if (!userId) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const id = (req.params as { id: string }).id;
    const session = await repo.getAutoSession(id);
    if (!session) return denom(reply, 404, ERROR_CODES.NOT_FOUND, "auto-bet session not found");
    if (session.userId !== userId) {
      return denom(reply, 403, ERROR_CODES.FORBIDDEN, "session belongs to another user");
    }
    // Stop is an idempotent transition to a terminal state: a replay after a
    // lost response returns the same session, not a conflict.
    if (session.status !== "active") return pub(reply, { session: autoSessionView(session) });
    const stopped = await repo.stopAutoSession(id, "stopped", "user_stop");
    if (!stopped) {
      const current = await repo.getAutoSession(id);
      if (current && current.userId === userId) return pub(reply, { session: autoSessionView(current) });
      return denom(reply, 409, ERROR_CODES.DUPLICATE, "session is no longer active");
    }
    return pub(reply, { session: autoSessionView(stopped) });
  });

  app.post("/internal/bets/:id/cashout", async (req, reply) => {
    if (!serviceAuthed(req)) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const body = (req.body ?? {}) as { userId?: string };
    const bet = await repo.getBet((req.params as { id: string }).id);
    if (!bet) return denom(reply, 404, ERROR_CODES.NOT_FOUND, "bet not found");
    if (bet.userId !== body.userId) return denom(reply, 403, ERROR_CODES.FORBIDDEN, "bet belongs to another user");
    if (bet.status !== "placed") return denom(reply, 422, ERROR_CODES.BET_WINDOW_CLOSED, "bet not cashable");

    const current = await engine.readCurrentRound();
    if (!current || current.status !== "running") {
      return denom(reply, 422, ERROR_CODES.BET_WINDOW_CLOSED, "round not RUNNING");
    }
    // A `placed` row from an unfinished earlier round must not be paid at this
    // round's multiplier. The claim below also carries round_id, so a racy read
    // cannot turn a stale stake into a live win.
    if (bet.roundId !== current.roundId) {
      return denom(reply, 422, ERROR_CODES.BET_WINDOW_CLOSED, "bet belongs to another round");
    }
    const startedAtMs = current.startedAt ? Date.parse(current.startedAt) : Date.now();
    const multiplier = multiplierAtElapsedMs(Date.now() - startedAtMs);
    if (toDecimal(multiplier).gte(toDecimal(current.crashPoint))) {
      return denom(reply, 422, ERROR_CODES.ROUND_CRASHED, "round already crashed");
    }
    const config = await loadConfig();
    const payout = moneyMul(bet.amount, multiplier);
    if (toDecimal(payout).gt(toDecimal(config.maxPayout))) {
      return denom(reply, 422, ERROR_CODES.BET_LIMIT, "payout exceeds max payout");
    }

    /**
     * Claim the settlement, then pay it.
     *
     * The claim is a conditional `placed -> cashed_out` update, so exactly one of any
     * number of concurrent cash-outs wins it. Previously both the status check and the
     * write were unguarded: the second request read `placed`, the wallet deduped its
     * credit (the key is derived from the bet id, so only one payout was ever paid), and
     * then it *overwrote the recorded payout* with its own, higher, multiplier and
     * emitted a second `bet.settled`. The bet row ended up reporting a bigger win than
     * the player received, and history, leaderboards and tournament settlement all read
     * that row.
     *
     * Claiming before paying keeps the two numbers identical, because only the winner
     * both credits and publishes. A loser replays what was actually recorded instead of
     * inventing a second answer.
     *
     * The lease fence belongs before that irreversible claim: a former leader that
     * lost the round must not pay a win it can no longer legitimately settle. A
     * process that never led stays unfenced.
     */
    await engine.assertRoundMutationAllowed();
    const claim = await repo.claimBetCashout(bet.id, multiplier, payout, bet.roundId);
    if (!claim) {
      // someone else settled this bet first: report what was really paid, and stay quiet
      // on the event bus so the ledger, leaderboards and tournaments see it once
      const settled = await repo.getBet(bet.id);
      if (!settled) {
        // the bet was claimed settled and then cannot be read: report an error rather
        // than a payout nobody was paid, which is the same lie in a smaller window
        return denom(reply, 500, ERROR_CODES.SERVICE_UNAVAILABLE, "settled bet could not be read");
      }
      return pub(reply, {
        betId: bet.id,
        multiplier: settled.cashoutMultiplier ?? multiplier,
        payout: settled.payout,
        balance: null,
        replay: true,
      });
    }

    const wm = await wallet.credit({ userId: bet.userId, amount: claim.payout, type: "payout", idempotencyKey: `cashout:${bet.id}` });
    if (!wm.ok) {
      // the claim is ours and the payout failed: hand the bet back so it can be cashed
      // out again, rather than leaving a bet marked won that was never paid
      await repo.releaseBetCashout(bet.id, claim.cashoutMultiplier);
      return denom(reply, 500, wm.code ?? "WALLET_ERROR", wm.message ?? "wallet credit failed");
    }

    try {
      await engine.cashOutBet(current.roundId, { betId: bet.id, userId: bet.userId, amount: bet.amount, autoCashout: bet.autoCashout, status: "placed" }, claim.payout, claim.cashoutMultiplier);
    } catch (err) {
      /**
       * The settlement is already committed in the DB (claimBetCashout) and the
       * player has been paid (wallet.credit). A failure updating the live Redis
       * hash or publishing the event must not turn this into a 500: realtime read
       * that as a rejected cash-out and told the player their money was lost,
       * while a retry then hit `status !== placed` and could never succeed.
       * The DB row is authoritative; the durable outbox below keeps the fan-out
       * reconcilable instead of leaving only a log line behind.
       */
      app.log.error({ err, betId: bet.id, userId: bet.userId }, "cash-out settled but live-state fan-out failed");
      const item: SettlementOutboxItem = {
        betId: bet.id,
        userId: bet.userId,
        roundId: bet.roundId,
        amount: bet.amount,
        multiplier: claim.cashoutMultiplier,
        payout: claim.payout,
        status: "cashed_out",
        game: game.code,
        timestamp: new Date().toISOString(),
      };
      // Persist before the best-effort retry: a second bus failure still leaves
      // a replayable record. The player is already paid, so neither failure may
      // turn this into a rejection they would retry.
      await durableSettlementFanOut(redis, item, publish, (message) => app.log.error(message));
    }
    return pub(reply, { betId: bet.id, multiplier: claim.cashoutMultiplier, payout: claim.payout, balance: wm.balance });
  });

  app.post("/internal/outbox/replay", async (req, reply) => {
    if (!serviceAuthed(req)) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const items = await redis.lrange(SETTLEMENT_OUTBOX_KEY, 0, -1);
    let replayed = 0;
    let failed = 0;
    for (const raw of items) {
      const item = parseSettlementOutboxItem(raw);
      if (!item) {
        failed++;
        app.log.error({ raw }, "skipping malformed settlement outbox item");
        continue;
      }
      try {
        // Republish the settled event; consumers are idempotent by betId. The
        // DB/wallet settlement is already final, so replay must never re-credit.
        await publish("bet.settled", settlementEvent(item));
        await redis.lrem(SETTLEMENT_OUTBOX_KEY, 1, raw);
        replayed++;
      } catch (err) {
        failed++;
        app.log.error({ err, betId: item.betId }, "settlement outbox replay failed; item retained");
      }
    }
    return pub(reply, { replayed, failed, pending: await redis.llen(SETTLEMENT_OUTBOX_KEY) });
  });

  app.post("/internal/reveals/replay", async (req, reply) => {
    if (!serviceAuthed(req)) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const items = await redis.lrange(REVEAL_OUTBOX_KEY, 0, -1);
    let replayed = 0;
    let failed = 0;
    for (const raw of items) {
      const item = parseRevealOutboxItem(raw);
      if (!item) {
        failed++;
        app.log.error({ raw }, "skipping malformed reveal outbox item");
        continue;
      }
      try {
        // The seed is already disclosed in the DB. Consumers dedupe reveal
        // frames by roundId; replay must never create a second seed or round.
        await publish("round.revealed", revealEvent(item));
        await redis.lrem(REVEAL_OUTBOX_KEY, 1, raw);
        replayed++;
      } catch (err) {
        failed++;
        app.log.error({ err, roundId: item.roundId }, "reveal outbox replay failed; item retained");
      }
    }
    return pub(reply, { replayed, failed, pending: await redis.llen(REVEAL_OUTBOX_KEY) });
  });

  app.post("/internal/payouts/replay", async (req, reply) => {
    if (!serviceAuthed(req)) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const items = await repo.listInstantPayouts(200);
    let replayed = 0;
    let failed = 0;
    for (const item of items) {
      if (await settleInstantPayout(item, req.log)) replayed++;
      else failed++;
    }
    return pub(reply, { replayed, failed, pending: (await repo.listInstantPayouts(200)).length });
  });

  app.post("/internal/bets/:id/cancel", async (req, reply) => {
    if (!serviceAuthed(req)) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const body = (req.body ?? {}) as { userId?: string };
    const bet = await repo.getBet((req.params as { id: string }).id);
    if (!bet) return denom(reply, 404, ERROR_CODES.NOT_FOUND, "bet not found");
    if (bet.userId !== body.userId) return denom(reply, 403, ERROR_CODES.FORBIDDEN, "bet belongs to another user");
    if (bet.status !== "placed") return denom(reply, 422, ERROR_CODES.BET_WINDOW_CLOSED, "bet not cancellable");
    const current = await engine.readCurrentRound();
    if (!current || current.status !== "waiting") {
      return denom(reply, 422, ERROR_CODES.BET_WINDOW_CLOSED, "bets only cancellable in WAITING");
    }
    // Cancellation releases exposure from the current round. A stale bet must
    // never decrement the liability of a different round.
    if (bet.roundId !== current.roundId) {
      return denom(reply, 422, ERROR_CODES.BET_WINDOW_CLOSED, "bet belongs to another round");
    }
    /**
     * Claim the cancellation before acting on it.
     *
     * The refund is already safe -- its key is derived from the bet id, so the wallet
     * replays rather than paying twice. The exposure release is not: `removeLiveBet`
     * deletes the bet from the round hash (idempotent) and then decrements the round's
     * Redis exposure (not idempotent), so a second cancel that also read `placed` would
     * decrement it again and leave the round under-reporting its own liability.
     *
     * So the claim decides who acts, and a failed refund hands the bet back.
     */
    const claimed = await repo.claimBetCancel(bet.id, bet.roundId);
    if (!claimed) {
      return pub(reply, { betId: bet.id, refunded: true, replay: true });
    }

    const wm = await wallet.credit({ userId: bet.userId, amount: bet.amount, type: "bet_refund", idempotencyKey: `cancel:${bet.id}` });
    if (!wm.ok) {
      await repo.releaseBetCancel(bet.id);
      return denom(reply, 500, wm.code ?? "WALLET_ERROR", wm.message ?? "wallet credit failed");
    }
    await engine.removeLiveBet(current.roundId, bet.id, bet.amount);
    await publish("bet.settled", {
      betId: bet.id,
      userId: bet.userId,
      roundId: bet.roundId,
      game: game.code,
      amount: bet.amount,
      // A cancelled bet is a refund, not a win at `stake` odds. "1" is the
      // neutral multiplier so History and feeds do not report a fabricated win.
      multiplier: CANCELLED_MULTIPLIER,
      payout: "0",
      status: "cancelled",
    });
    return pub(reply, { betId: bet.id, balance: wm.balance });
  });

  app.get("/internal/stats/live", async (req, reply) => {
    if (!serviceAuthed(req)) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const current = await engine.readCurrentRound();
    const exposure = current ? await engine.getRoundExposure(current.roundId) : "0";
    return pub(reply, {
      roundId: current?.roundId ?? null,
      status: current?.status ?? "idle",
      multiplier: current?.multiplier ?? null,
      crashPoint: current?.crashPoint ?? null,
      totalExposure: exposure,
    });
  });

  app.get("/internal/rounds/:roundId/exposure", async (req, reply) => {
    if (!serviceAuthed(req)) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const { roundId } = req.params as { roundId: string };
    const exposure = await engine.getRoundExposure(roundId);
    return pub(reply, { roundId, exposure });
  });

  app.get("/internal/rounds/:roundId/bets/count", async (req, reply) => {
    if (!serviceAuthed(req)) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const { roundId } = req.params as { roundId: string };
    const count = await engine.countLiveBets(roundId);
    return pub(reply, { roundId, count });
  });

  return app;
}

export { BetRow, RoundRow };
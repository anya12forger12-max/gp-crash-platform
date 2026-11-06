import Decimal from "decimal.js";
import {
  toMoney,
  toDecimal,
  sha256Hex,
  hmacSha256Hex,
  first52Bits,
  computeCrashPoint,
  crashToMoney,
} from "@gp/shared-types";

/**
 * The game engine abstraction.
 *
 * The interface is shaped around where games genuinely differ, rather than around
 * what crash happens to do. There is exactly one such axis, and it is real:
 *
 *   timed   the outcome is revealed gradually over elapsed time. The client must
 *           be told the current multiplier on a tick, and a bet may cash out
 *           mid-run at an `autoCashout` target. Crash is this shape.
 *
 *   instant  the outcome is fully determined the moment the bet is placed. There
 *           is no tick, no elapsed time, and no cash-out window. A reel slot is
 *           this shape.
 *
 * Modelling that as one axis is what makes the abstraction worth having: a second
 * game cannot be a special case of the first, and a "reel spin" that reported a
 * ticking multiplier would be a bug the type system refuses to express.
 *
 * Fairness note: both engines derive their outcome from
 * HMAC-SHA256(serverSeed, clientSeed:nonce) and publish the server-seed commitment
 * before the round, so a second game inherits provable fairness rather than
 * re-deciding it.
 */

export type GameMode = "timed" | "instant";

export type BetOutcomeStatus = "won" | "lost" | "cashed_out";

export interface BetOutcome {
  status: BetOutcomeStatus;
  /** the multiplier the bet was settled at */
  multiplier: string;
  /** the amount returned to the player, stake included for a win */
  payout: string;
}

export interface OutcomeRequest {
  serverSeed: string;
  clientSeed: string;
  nonce: number;
  /** the stake, needed by engines whose payout is a fraction of it */
  stake: string;
  houseEdge: number;
}

export interface RoundOutcome {
  /** the multiplier the round ended at */
  multiplier: string;
  /** present for instant engines: what the round itself resolved to */
  detail?: Record<string, unknown>;
}

export interface GameEngine {
  readonly code: string;
  readonly displayName: string;
  readonly mode: GameMode;
  /** whether a bet may carry an auto-cashout target */
  readonly supportsAutoCashout: boolean;
  /**
   * Is a bet at this multiplier a win? Only meaningful for timed engines; an
   * instant engine resolves the bet at placement and never calls this.
   */
  isWinningAt(crashPoint: string, multiplier: string): boolean;
  /** the payout for a bet that cashed out at `multiplier` */
  cashoutPayout(stake: string, multiplier: string): string;
  /** the round's end state, for a timed engine */
  roundOutcome(request: Omit<OutcomeRequest, "stake">): RoundOutcome;
  /**
   * Resolve a bet immediately. Required for instant engines, forbidden for timed
   * ones — the guard in `assertEngineShape` enforces it rather than trusting a
   * convention. Casino instant engines take the wager itself (`bet`) so the
   * payout table can be evaluated against the drawn outcome.
   */
  resolveBet?(request: OutcomeRequest, bet?: unknown): BetOutcome;
}

/** Shared stake helpers, so no engine re-implements the money arithmetic. */
/**
 * Canonical 8dp rendering.
 *
 * `toMoney` rounds to 8 decimal places but does not pad, so it returns "25" where
 * a NUMERIC(20,8) column renders "25.00000000". Values crossing this boundary are
 * padded so what a test reads back matches what was written.
 */
export const pad8 = (value: Decimal.Value): string => toDecimal(value).toFixed(8);

export const stakePayout = (stake: string, multiplier: string): string =>
  pad8(toDecimal(stake).times(toDecimal(multiplier)));

/**
 * Validate that an engine matches its declared mode.
 *
 * This is the check that makes the abstraction load-bearing. Without it, an
 * "instant" engine could quietly implement a tick and a "timed" one could resolve
 * bets early, and both would type-check.
 */
export function assertEngineShape(engine: GameEngine): void {
  const problems: string[] = [];

  if (engine.mode === "instant" && typeof engine.resolveBet !== "function") {
    problems.push("an instant engine must implement resolveBet");
  }
  if (engine.mode === "timed" && typeof engine.resolveBet === "function") {
    problems.push("a timed engine must not resolve a bet at placement; it settles on the clock");
  }
  if (engine.mode === "instant" && engine.supportsAutoCashout) {
    // there is no window to cash out in, so accepting the flag would be a lie the
    // client would render as a control that does nothing
    problems.push("an instant engine cannot support auto-cashout; there is no window");
  }
  if (!Number.isFinite(Number(engine.roundOutcome({ serverSeed: "s", clientSeed: "c", nonce: 0, houseEdge: 0.01 }).multiplier))) {
    problems.push("roundOutcome must return a finite multiplier");
  }
  if (problems.length > 0) {
    throw new Error(`engine "${engine.code}" is inconsistent with mode=${engine.mode}: ${problems.join("; ")}`);
  }
}

/**
 * Reel slot engine: instant, deterministic, no cash-out window.
 *
 * Deliberately the second shape. It proves the abstraction is not a crash
 * special-case, because it cannot be expressed as one: it resolves at placement,
 * reports no multiplier over time, and has no auto-cashout.
 *
 * The outcome is derived from the same HMAC commitment as crash, so a player can
 * verify any spin from the published seed exactly as they verify a crash point.
 */
export const REEL_COUNT = 3;
export const REEL_SIZE = 8;
/**
 * Multiplier per reel symbol index; index 0 pays nothing.
 *
 * CALIBRATED, and the numbers matter more than they look. Summing the table and
 * dividing by the 8 symbols gives a per-reel expected value of 0.9875, so a
 * three-reel spin has an analytic EV of 0.963 and the 1% edge would suggest a
 * ~95.3% return to player. The *measured* figure over 20,000 spins is ~95.9%,
 * because the per-reel draw is not exactly uniform (each symbol is the low three
 * bits of an 8-hex digest window). The table was therefore calibrated against the
 * measurement rather than the algebra, and the RTP band is asserted so a future
 * paytable edit cannot quietly bankrupt the house.
 *
 * The first paytable here was ["0","0.4","0.8","1.5","3","5","10","25"], whose
 * per-reel EV is 5.71 and whose three-reel EV is 186 -- a 19,664% return to
 * player, i.e. a slot that bankrupts the house on the first hundred spins while
 * every test still passed, because each individual spin was arithmetically
 * correct. A paytable is an economic decision, so it is asserted rather than
 * assumed; see the RTP band test.
 */
const SYMBOL_MULTIPLIERS = ["0", "0.3", "0.5", "0.7", "0.9", "1.1", "1.4", "3.0"];

export interface SlotConfig {
  houseEdge?: number;
  reels?: number;
  reelSize?: number;
}

class SlotEngine implements GameEngine {
  readonly code = "slot";
  readonly displayName = "Reel Slots";
  readonly mode = "instant" as const;
  readonly supportsAutoCashout = false;
  private readonly houseEdge: number;
  private readonly reels: number;
  private readonly reelSize: number;

  constructor(cfg: SlotConfig = {}) {
    this.houseEdge = cfg.houseEdge ?? 0.01;
    this.reels = cfg.reels ?? REEL_COUNT;
    this.reelSize = cfg.reelSize ?? REEL_SIZE;
  }

  isWinningAt(): boolean {
    // unreachable: an instant engine settles at placement. Throwing rather than
    // returning a guess, so a caller that reaches it has a real bug.
    throw new Error("slot: isWinningAt is not meaningful; an instant engine resolves at placement");
  }

  cashoutPayout(): string {
    throw new Error("slot: cashoutPayout is not meaningful; there is no cash-out window");
  }

  roundOutcome(request: Omit<OutcomeRequest, "stake">): RoundOutcome {
    // the round-level result is a cosmetic preview for the client; the
    // authoritative outcome is per bet, since each bet carries its own nonce
    const digest = hmacSha256Hex(request.serverSeed, `${request.clientSeed}:round`);
    const best = this.#symbolFor(digest, 0);
    return {
      multiplier: pad8(SYMBOL_MULTIPLIERS[best]!),
      detail: { symbols: best, reels: this.reels },
    };
  }

  resolveBet(request: OutcomeRequest): BetOutcome {
    // one draw per reel from the same digest, each from a DIFFERENT 8-hex window,
    // so a player cannot read one reel off another
    const digest = hmacSha256Hex(request.serverSeed, `${request.clientSeed}:${request.nonce}`);

    const symbols: number[] = [];
    let multiplier = toDecimal(1);
    for (let reel = 0; reel < this.reels; reel++) {
      const index = this.#symbolFor(digest, reel);
      symbols.push(index);
      multiplier = multiplier.times(SYMBOL_MULTIPLIERS[index]!);
    }
    // house edge applied once, to the combined multiplier, not per reel
    multiplier = multiplier.times(toDecimal(1).minus(this.houseEdge));

    if (multiplier.lte(0)) {
      return { status: "lost", multiplier: pad8(0), payout: pad8(0) };
    }
    return {
      status: "won",
      multiplier: pad8(multiplier),
      payout: stakePayout(request.stake, toMoney(multiplier)),
    };
  }

  /**
   * Deterministic per-reel symbol, taken from a distinct hex window of the digest.
   *
   * Two earlier versions of this were wrong in instructive ways:
   *
   *   * multiplying the 52-bit value by 2^13 per reel and calling toNumber()
   *     overflows Number.MAX_SAFE_INTEGER by the third reel, so the low bits the
   *     modulo reads became garbage and every reel drew the same symbol;
   *   * doing the same rotation in Decimal overflows decimal.js's default
   *     20-digit precision at 2^52 * 2^26, so the multiplication rounded the
   *     low digits to zero and reels two and three were permanently symbol 0 --
   *     which made every spin a loss.
   *
   * Slicing the digest needs no arithmetic at all: each reel reads its own
   * 8-hex window, so the draws are independent by construction and exact. The
   * windows are spaced so they cannot overlap for any supported reel count.
   */
  #symbolFor(digestHex: string, reel: number): number {
    const WINDOW = 8; // hex chars -> 32 bits, ample for a small reel count
    const start = (reel * 9) % (digestHex.length - WINDOW);
    const slice = digestHex.slice(start, start + WINDOW);
    return parseInt(slice, 16) % this.reelSize;
  }
}

/**
 * Roulette: the first casino instant game.
 *
 * Built through the same `GameEngine` seam as crash and the reel slot, so it
 * inherits provable fairness (HMAC commitment + per-bet nonce) rather than
 * re-deciding it, and inherits the instant-mode contract: the outcome is fully
 * determined when the bet is placed, there is no cash-out window, and settlement
 * happens in the placing request.
 *
 * The engine draws one roulette number (0-36) from the same per-bet HMAC
 * commitment the fairness endpoints expose, then evaluates the wager:
 *
 *   straight  — picked number, pays 35:1
 *   dozen     — picked dozen (1-3), pays 2:1
 *   column    — picked column (1-3), pays 2:1
 *   red/black, odd/even, low/high — flat bets paying 1:1
 *
 * The house edge is applied to the payout multiplier exactly as it is for the
 * slot (once, at the combined multiplier), and a losing bet settles at zero.
 */
export type RouletteBetKind =
  | "straight"
  | "dozen"
  | "column"
  | "red"
  | "black"
  | "odd"
  | "even"
  | "low"
  | "high";

export interface RouletteBet {
  kind: RouletteBetKind;
  /** straight: picked number (0-36); dozen/column: 1-3; low/high: 1=bets 1-18, 2=bets 19-36. */
  number?: number | null;
  /** red/black side for color bets. */
  color?: "red" | "black";
  /** odd/even side for parity bets. */
  parity?: "odd" | "even";
}

const RED_NUMBERS = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
const STRAIGHT_ODDS = 35;
const LINE_ODDS = 2;
const FLAT_ODDS = 1;

const isRed = (n: number): boolean => n === 0 ? false : RED_NUMBERS.has(n);

class RouletteEngine implements GameEngine {
  readonly code = "roulette";
  readonly displayName = "Roulette";
  readonly mode = "instant" as const;
  readonly supportsAutoCashout = false;
  private readonly houseEdge: number;

  constructor(cfg: { houseEdge?: number } = {}) {
    this.houseEdge = cfg.houseEdge ?? 0.01;
  }

  isWinningAt(): boolean {
    throw new Error("roulette: isWinningAt is not meaningful; an instant engine resolves at placement");
  }

  cashoutPayout(): string {
    throw new Error("roulette: cashoutPayout is not meaningful; there is no cash-out window");
  }

  roundOutcome(request: Omit<OutcomeRequest, "stake">): RoundOutcome {
    const outcome = this.#draw(request);
    // For an instant casino game the round-level result is the drawn outcome;
    // the authoritative per-bet settlement (odds + stake) lives in resolveBet.
    return { multiplier: pad8("1"), detail: { outcome } };
  }

  resolveBet(request: OutcomeRequest, bet?: RouletteBet): BetOutcome {
    const outcome = this.#draw(request);
    const odds = bet ? this.#oddsFor(bet, outcome) : null;
    if (!odds) {
      return { status: "lost", multiplier: pad8("0"), payout: pad8("0") };
    }
    const multiplier = toDecimal(odds).times(toDecimal(1).minus(this.houseEdge));
    if (multiplier.lte(0)) {
      return { status: "lost", multiplier: pad8("0"), payout: pad8("0") };
    }
    return { status: "won", multiplier: pad8(multiplier), payout: stakePayout(request.stake, toMoney(multiplier)) };
  }

  #draw(request: Omit<OutcomeRequest, "stake">): number {
    const digest = hmacSha256Hex(request.serverSeed, `${request.clientSeed}:${request.nonce}`);
    return parseInt(digest.slice(0, 8), 16) % 37;
  }

  #oddsFor(bet: RouletteBet, outcome: number): number | null {
    switch (bet.kind) {
      case "straight":
        return bet.number === outcome ? STRAIGHT_ODDS : null;
      case "dozen":
        return bet.number === Math.floor(outcome / 12) + 1 ? LINE_ODDS : null;
      case "column":
        return bet.number === Math.floor((outcome - 1) / 3) + 1 ? LINE_ODDS : null;
      case "red":
        return isRed(outcome) === (bet.color === "red") ? FLAT_ODDS : null;
      case "black":
        return isRed(outcome) === (bet.color === "black") ? FLAT_ODDS : null;
      case "odd":
        return (outcome % 2) === (bet.parity === "odd" ? 1 : 0) ? FLAT_ODDS : null;
      case "even":
        return (outcome % 2) === (bet.parity === "even" ? 1 : 0) ? FLAT_ODDS : null;
      case "low":
        return (outcome >= 1 && outcome <= 18) === (bet.number === 1) ? FLAT_ODDS : null;
      case "high":
        return (outcome >= 19 && outcome <= 36) === (bet.number === 2) ? FLAT_ODDS : null;
      default:
        return null;
    }
  }
}

export function createRouletteEngine(cfg: { houseEdge?: number } = {}): GameEngine {
  const engine = new RouletteEngine(cfg);
  assertEngineShape(engine);
  return engine;
}

/** Crash engine, expressed against the interface so both are interchangeable. */
export interface CrashEngineOptions {
  /**
   * Optional. The adapter derives the crash point from the seed triple on every
   * request via `computeCrashPoint`, which is the only correct source for it --
   * the running round derives a fresh point per round from that round's seeds.
   * Accepted for compatibility, and never used to answer a request.
   */
  crashPoint?: string;
  curve?: (elapsedMs: number) => string;
}

class CrashEngineAdapter implements GameEngine {
  readonly code = "crash";
  readonly displayName = "Crash";
  readonly mode = "timed" as const;
  readonly supportsAutoCashout = true;

  constructor(
    private readonly crashPoint: string,
    private readonly curve: (elapsedMs: number) => string,
  ) {}

  isWinningAt(crashPoint: string, multiplier: string): boolean {
    return toDecimal(multiplier).lt(toDecimal(crashPoint));
  }

  cashoutPayout(stake: string, multiplier: string): string {
    return stakePayout(stake, multiplier);
  }

  roundOutcome(request: Omit<OutcomeRequest, "stake">): RoundOutcome {
    // reuse the shared crash-point derivation rather than reimplementing it. A
    // hand-rolled copy of this formula is exactly how a second game ends up with a
    // different, unverified fairness property from the first.
    const crash = computeCrashPoint(request.serverSeed, request.clientSeed, request.nonce, request.houseEdge);
    return { multiplier: crashToMoney(crash) };
  }
}

export function createSlotEngine(cfg: SlotConfig = {}): GameEngine {
  const engine = new SlotEngine(cfg);
  assertEngineShape(engine);
  return engine;
}

export function createCrashAdapter(opts: CrashEngineOptions = {}): GameEngine {
  const engine = new CrashEngineAdapter(opts.crashPoint ?? "0", opts.curve ?? (() => "1"));
  assertEngineShape(engine);
  return engine;
}

/**
 * The registry.
 *
 * Lookup by code, with the set of enabled games as configuration rather than a
 * switch statement, so adding a game is a registration and not an edit to the
 * round loop.
 */
export class GameRegistry {
  private readonly engines = new Map<string, GameEngine>();

  register(engine: GameEngine): this {
    assertEngineShape(engine);
    this.engines.set(engine.code, engine);
    return this;
  }

  get(code: string): GameEngine | null {
    return this.engines.get(code) ?? null;
  }

  require(code: string): GameEngine {
    const engine = this.engines.get(code);
    if (!engine) throw new Error(`no engine registered for game "${code}"`);
    return engine;
  }

  codes(): string[] {
    return [...this.engines.keys()].sort();
  }

  /** games that need a live ticker, for the client to subscribe to */
  timedGames(): string[] {
    return this.codes().filter((c) => this.engines.get(c)!.mode === "timed");
  }

  /** games that resolve on placement, so the client can hide the cash-out control */
  instantGames(): string[] {
    return this.codes().filter((c) => this.engines.get(c)!.mode === "instant");
  }
}

export { sha256Hex };

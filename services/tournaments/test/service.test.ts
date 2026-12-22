import { describe, it, expect, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import type { EventBus, EventEnvelope } from "@gp/event-bus";

import {
  buildTournamentsService,
  type ExclusionState,
  type PlayerStateLookup,
  type TournamentWallet,
} from "../src/app.js";
import { tournamentsEnvSchema } from "../src/env.js";
import type { Standing, Tournament, TournamentStatus } from "../src/mechanics.js";
import type { EntryRow, TournamentRow, TournamentsRepository } from "../src/repo.js";

/**
 * The tournaments service as a running service.
 *
 * The mechanics are already unit tested. What is under test here is the part
 * that was missing and that moves money: that an entry fee is taken once, that a
 * client cannot enter a paid tournament for free by sending its own fee, and
 * that a prize that fails to pay neither strands the pool nor is paid twice on a
 * retry.
 */

const SERVICE = "tournaments-test-service-token-12";
const U1 = "aaaaaaaa-1111-4111-8111-aaaaaaaa1111";
const U2 = "bbbbbbbb-2222-4222-8222-bbbbbbbb2222";

function makeTournament(over: Partial<TournamentRow> = {}): TournamentRow {
  return {
    id: "t-1",
    code: "winter-cup",
    name: "Winter Cup",
    entryFee: "10.00000000",
    prizePool: "0.00000000",
    maxEntries: 100,
    startsAt: new Date(Date.now() - 60_000).toISOString(),
    endsAt: new Date(Date.now() + 3_600_000).toISOString(),
    status: "open",
    payoutLadder: ["0.5", "0.3", "0.2"],
    createdAt: new Date().toISOString(),
    ...over,
  };
}

class FakeTournamentsRepository implements TournamentsRepository {
  tournaments: TournamentRow[] = [];
  entries: EntryRow[] = [];
  settledMarks: string[] = [];
  failReads = false;

  async listTournaments(filter: { status?: TournamentStatus; limit: number }) {
    if (this.failReads) throw new Error("database unavailable");
    return this.tournaments
      .filter((t) => (filter.status ? t.status === filter.status : true))
      .slice(0, filter.limit);
  }
  async findByCode(code: string) {
    return this.tournaments.find((t) => t.code === code) ?? null;
  }
  async findById(id: string) {
    return this.tournaments.find((t) => t.id === id) ?? null;
  }
  async createTournament(input: Omit<Tournament, "id" | "prizePool" | "createdAt"> & { prizePool?: string }) {
    const t = makeTournament({ ...input, id: randomUUID(), prizePool: input.prizePool ?? "0.00000000" } as Partial<TournamentRow>);
    this.tournaments.push(t);
    return t;
  }
  async tryReserveEntry(tournamentId: string, userId: string, stake: string) {
    const t = this.tournaments.find((x) => x.id === tournamentId);
    if (!t) return { ok: false as const, reason: "tournament not found" };
    if (t.status !== "open") return { ok: false as const, reason: `tournament is ${t.status}` };
    const mine = this.entries.filter((e) => e.tournamentId === tournamentId);
    if (mine.length >= t.maxEntries) return { ok: false as const, reason: "tournament is full" };
    if (mine.some((e) => e.userId === userId)) return { ok: false as const, reason: "already entered" };
    const entry: EntryRow = {
      id: randomUUID(),
      tournamentId,
      userId,
      stake,
      winnings: "0.00000000",
      bestMultiplier: "0.00",
      createdAt: new Date().toISOString(),
    };
    this.entries.push(entry);
    t.prizePool = (Number(t.prizePool) + Number(stake)).toFixed(8);
    return { ok: true as const, entryId: entry.id, entries: mine.length + 1 };
  }
  async releaseEntry(tournamentId: string, entryId: string) {
    const index = this.entries.findIndex((e) => e.id === entryId && e.tournamentId === tournamentId);
    if (index < 0) return false;
    const [entry] = this.entries.splice(index, 1);
    const t = this.tournaments.find((x) => x.id === tournamentId);
    if (t) t.prizePool = (Number(t.prizePool) - Number(entry!.stake)).toFixed(8);
    return true;
  }
  processedBetEvents = new Set<string>();
  async recordPlay(input: {
    tournamentId: string;
    userId: string;
    winnings: string;
    bestMultiplier: string;
    eventId?: string;
  }) {
    // Mirror the repository's atomic claim so replay tests exercise the same
    // exactly-once contract the Postgres implementation provides.
    if (input.eventId) {
      if (this.processedBetEvents.has(input.eventId)) return;
      this.processedBetEvents.add(input.eventId);
    }
    const e = this.entries.find((x) => x.tournamentId === input.tournamentId && x.userId === input.userId);
    if (!e) return;
    e.winnings = (Number(e.winnings) + Number(input.winnings)).toFixed(8);
    e.bestMultiplier = String(Math.max(Number(e.bestMultiplier), Number(input.bestMultiplier)));
  }
  async activeTournamentForUser(userId: string): Promise<string | null> {
    const now = Date.now();
    const matches = this.entries
      .filter((e) => e.userId === userId)
      .map((e) => this.tournaments.find((t) => t.id === e.tournamentId))
      .filter((t): t is TournamentRow => Boolean(t))
      .filter((t) => t.status === "open" || t.status === "running")
      .filter((t) => Date.parse(t.startsAt) <= now && now <= Date.parse(t.endsAt))
      .sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt));
    return matches[0]?.id ?? null;
  }
  async standingsFor(tournamentId: string, limit: number): Promise<Array<Omit<Standing, "rank">>> {
    const byUser = new Map<string, { w: number; b: number }>();
    for (const e of this.entries.filter((x) => x.tournamentId === tournamentId)) {
      const cur = byUser.get(e.userId) ?? { w: 0, b: 0 };
      cur.w += Number(e.winnings);
      cur.b = Math.max(cur.b, Number(e.bestMultiplier));
      byUser.set(e.userId, cur);
    }
    return [...byUser.entries()]
      .map(([userId, v]) => ({ userId, username: null, winnings: v.w.toFixed(8), bestMultiplier: v.b.toFixed(2) }))
      .sort((a, b) => Number(b.winnings) - Number(a.winnings))
      .slice(0, limit);
  }
  async markSettled(id: string) {
    const t = this.tournaments.find((x) => x.id === id);
    if (this.claimAlreadyWon) return false;
    if (!t || t.status === "settled") return false;
    t.status = "settled";
    this.settledMarks.push(id);
    return true;
  }
  async isSettled(id: string) {
    return this.tournaments.find((x) => x.id === id)?.status === "settled";
  }
  /**
   * Emulate the interleaving where another request made the transition between this
   * request's read of the tournament and its write.
   *
   * The real `markSettled` is conditional on `status <> 'settled'` and returns whether
   * *this* caller was the one that changed it. Reaching that answer through the fake
   * needs both halves of the window at once -- `settle()` must still see a settleable
   * tournament while the claim is already taken -- which sequential requests cannot
   * produce, so the flag stands in for the other writer rather than pretending a race
   * happened on its own.
   */
  claimAlreadyWon = false;
}

interface Harness {
  app: Awaited<ReturnType<typeof buildTournamentsService>>;
  repo: FakeTournamentsRepository;
  debits: Array<{ userId: string; amount: string; idempotencyKey: string }>;
  credits: Array<{ userId: string; amount: string; idempotencyKey: string }>;
  announcements: string[];
  settledConsumer: ((envelope: EventEnvelope) => Promise<void>) | null;
  setExcluded(v: boolean): void;
  setUnknown(v: boolean): void;
  setBalance(v: string): void;
}

async function harness(
  envOverrides: Record<string, unknown> = {},
  deps: { wallet?: Partial<TournamentWallet>; playerState?: Partial<PlayerStateLookup> } = {},
): Promise<Harness> {
  const repo = new FakeTournamentsRepository();
  const debits: Harness["debits"] = [];
  const credits: Harness["credits"] = [];
  const announcements: string[] = [];
  let settledConsumer: ((envelope: EventEnvelope) => Promise<void>) | null = null;
  let excluded = false;
  let unreachable = false;
  let balance = "1000.00000000";

  const bus = {
    publish: async () => undefined,
    subscribe: async (handler: unknown) => {
      settledConsumer = handler as (envelope: EventEnvelope) => Promise<void>;
      return async () => undefined;
    },
    close: async () => undefined,
  } as unknown as EventBus;

  const app = await buildTournamentsService({
    env: tournamentsEnvSchema.parse({
      NODE_ENV: "test",
      PORT: "3014",
      DATABASE_URL: "postgres://u:p@localhost:5432/db",
      REDIS_URL: "redis://localhost:6379",
      SERVICE_TOKEN: SERVICE,
      WALLET_URL: "http://wallet:3000",
      RATELIMIT_MAX_REQUESTS: "10000",
      LOG_LEVEL: "silent",
      ...envOverrides,
    }),
    repo,
    bus,
    publish: async (type: string) => {
      announcements.push(type);
    },
    wallet: {
      async debit(input) {
        debits.push(input);
        return deps.wallet?.debit ? deps.wallet.debit(input) : { ok: true };
      },
      async credit(input) {
        credits.push(input);
        return deps.wallet?.credit ? deps.wallet.credit(input) : { ok: true };
      },
    },
    playerState: {
      async exclusionState() {
        if (deps.playerState?.exclusionState) return deps.playerState.exclusionState(U1);
        if (unreachable) return "unknown" as const;
        return (excluded ? "excluded" : "not-excluded") as ExclusionState;
      },
      async lossWindow() {
        return deps.playerState?.lossWindow
          ? deps.playerState.lossWindow(U1)
          : { netLoss: "0.00000000", lossLimit: "1000.00000000" };
      },
      async balance() {
        return deps.playerState?.balance ? deps.playerState.balance(U1) : balance;
      },
    },
  });

  return {
    app, repo, debits, credits, announcements,
    get settledConsumer() { return settledConsumer; },
    setExcluded: (v) => { excluded = v; },
    setUnknown: (v) => { unreachable = v; },
    setBalance: (v) => { balance = v; },
  };
}

const asUser = (u = U1) => ({ "x-user-id": u }) as Record<string, string>;
const asService = () => ({ "x-service-token": SERVICE }) as Record<string, string>;

describe("tournaments service", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
    h.repo.tournaments.push(makeTournament());
  });

  it("answers its health check", async () => {
    expect((await h.app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
  });

  it("reports readiness only while its database is readable", async () => {
    const ready = await h.app.inject({ method: "GET", url: "/ready" });
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toEqual({ status: "ready" });

    h.repo.failReads = true;
    const notReady = await h.app.inject({ method: "GET", url: "/ready" });
    expect(notReady.statusCode).toBe(503);
    expect(notReady.json()).toEqual({ status: "not_ready", reason: "database unavailable" });
  });

  it("takes the entry fee exactly once and credits the pool", async () => {
    const res = await h.app.inject({
      method: "POST", url: "/v1/tournaments/winter-cup/enter", headers: asUser(), payload: {},
    });
    expect(res.statusCode).toBe(200);
    expect(h.debits).toHaveLength(1);
    expect(h.debits[0]?.amount).toBe("10.00000000");
    // the fee is in the pool, so the prize money is the players' own
    expect(Number(h.repo.tournaments[0]?.prizePool)).toBe(10);
  });

  it("releases the reservation and credits nothing when the entry debit fails", async () => {
    h = await harness({}, {
      wallet: {
        debit: async () => ({ ok: false, code: "INSUFFICIENT_FUNDS", message: "balance too low" }),
      },
    });
    h.repo.tournaments.push(makeTournament());
    const res = await h.app.inject({
      method: "POST", url: "/v1/tournaments/winter-cup/enter", headers: asUser(), payload: {},
    });
    expect(res.statusCode).toBe(502);
    // A failed debit must never mint a balance with a fresh refund key.
    expect(h.credits).toHaveLength(0);
    expect(h.repo.entries).toHaveLength(0);
    expect(Number(h.repo.tournaments[0]?.prizePool)).toBe(0);
  });

  it("refuses a second entry from the same player", async () => {
    await h.app.inject({ method: "POST", url: "/v1/tournaments/winter-cup/enter", headers: asUser(), payload: {} });
    const again = await h.app.inject({ method: "POST", url: "/v1/tournaments/winter-cup/enter", headers: asUser(), payload: {} });
    expect(again.statusCode).toBe(409);
    // and the second attempt must not have charged again
    expect(h.debits).toHaveLength(1);
  });

  it("will not let a client enter for free by sending its own fee", async () => {
    // the obvious attack on a paid tournament: claim a smaller fee
    const cheap = await h.app.inject({
      method: "POST", url: "/v1/tournaments/winter-cup/enter",
      headers: asUser(), payload: { fee: "0.00000000" },
    });
    // rejected as a malformed money string before it can be compared
    expect(cheap.statusCode).toBe(400);
    expect(h.debits).toHaveLength(0);

    // and a larger one is equally refused
    const dear = await h.app.inject({
      method: "POST", url: "/v1/tournaments/winter-cup/enter",
      headers: asUser(), payload: { fee: "1.00000000" },
    });
    expect(dear.statusCode).toBe(409);
    expect(h.debits).toHaveLength(0);
  });

  it("accepts a client that echoes the correct fee", async () => {
    const res = await h.app.inject({
      method: "POST", url: "/v1/tournaments/winter-cup/enter",
      headers: asUser(), payload: { fee: "10.00000000" },
    });
    expect(res.statusCode).toBe(200);
  });

  it("refuses entry from a self-excluded player without charging anything", async () => {
    h.setExcluded(true);
    const res = await h.app.inject({ method: "POST", url: "/v1/tournaments/winter-cup/enter", headers: asUser(), payload: {} });
    expect(res.statusCode).toBe(409);
    expect(h.debits).toHaveLength(0);
    expect(h.repo.entries).toHaveLength(0);
  });

  it("refuses entry a player cannot afford", async () => {
    h.setBalance("1.00000000");
    const res = await h.app.inject({ method: "POST", url: "/v1/tournaments/winter-cup/enter", headers: asUser(), payload: {} });
    expect(res.statusCode).toBe(422);
    expect(h.debits).toHaveLength(0);
  });

  it("refuses entry when the tournament is full", async () => {
    h.repo.tournaments[0]!.maxEntries = 1;
    await h.app.inject({ method: "POST", url: "/v1/tournaments/winter-cup/enter", headers: asUser(), payload: {} });
    const second = await h.app.inject({
      method: "POST", url: "/v1/tournaments/winter-cup/enter", headers: asUser(U2), payload: {},
    });
    expect(second.statusCode).toBe(422);
  });

  it("refuses entry to a tournament that is not open", async () => {
    h.repo.tournaments[0]!.status = "running";
    const res = await h.app.inject({ method: "POST", url: "/v1/tournaments/winter-cup/enter", headers: asUser(), payload: {} });
    expect(res.statusCode).toBe(409);
    expect(h.debits).toHaveLength(0);
  });

  it("requires authentication to enter", async () => {
    const res = await h.app.inject({ method: "POST", url: "/v1/tournaments/winter-cup/enter", payload: {} });
    expect(res.statusCode).toBe(401);
  });

  it("attributes game settlements to the entered player's live tournament", async () => {
    await h.repo.tryReserveEntry("t-1", U1, "10.00000000");
    expect(h.settledConsumer).not.toBeNull();

    // The game service cannot know a tournament id; its event uses `multiplier`.
    await h.settledConsumer!({
      id: "01JTOURNAMENTBET0000000001",
      type: "bet.settled",
      publishedAt: new Date().toISOString(),
      payload: { userId: U1, payout: "25.00000000", multiplier: "2.50", status: "cashed_out" },
    } as never);

    const standings = h.repo.entries.find((e) => e.userId === U1)!;
    expect(standings.winnings).toBe("25.00000000");
    expect(standings.bestMultiplier).toBe("2.5");
  });

  it("does not add the same settlement twice when the bus replays an envelope", async () => {
    await h.repo.tryReserveEntry("t-1", U1, "10.00000000");
    const envelope = {
      id: "01JREPLAY000000000000000001",
      type: "bet.settled",
      publishedAt: new Date().toISOString(),
      payload: { userId: U1, payout: "25.00000000", multiplier: "2.50", status: "cashed_out" },
    } as never;
    await h.settledConsumer!(envelope);
    // A failed XACK after the first handler run is redelivered unchanged.
    await h.settledConsumer!(envelope);

    const entry = h.repo.entries.find((e) => e.userId === U1)!;
    expect(entry.winnings).toBe("25.00000000");
    expect(entry.bestMultiplier).toBe("2.5");
    expect(h.repo.processedBetEvents.size).toBe(1);
  });

  it("ignores losing crash settlements so a crash point cannot become a best multiplier", async () => {
    await h.repo.tryReserveEntry("t-1", U1, "10.00000000");
    await h.settledConsumer!({
      id: "01JLOSS00000000000000000001",
      type: "bet.settled",
      publishedAt: new Date().toISOString(),
      // The engine publishes the round's crash point as `multiplier` on a loss.
      payload: { userId: U1, payout: "0", multiplier: "99.00", status: "lost" },
    } as never);

    const entry = h.repo.entries.find((e) => e.userId === U1)!;
    expect(entry.winnings).toBe("0.00000000");
    expect(entry.bestMultiplier).toBe("0.00");
  });

  it("keeps distinct envelopes additive so two real wins both count", async () => {
    await h.repo.tryReserveEntry("t-1", U1, "10.00000000");
    for (const [id, payout, multiplier] of [
      ["01JWIN000000000000000000001", "25.00000000", "2.50"],
      ["01JWIN000000000000000000002", "10.00000000", "1.80"],
    ]) {
      await h.settledConsumer!({
        id, type: "bet.settled", publishedAt: new Date().toISOString(),
        payload: { userId: U1, payout, multiplier, status: "cashed_out" },
      } as never);
    }
    const entry = h.repo.entries.find((e) => e.userId === U1)!;
    expect(entry.winnings).toBe("35.00000000");
    expect(entry.bestMultiplier).toBe("2.5");
  });

  it("settles a finished tournament and pays the ladder", async () => {
    h.repo.tournaments[0]!.prizePool = "100.00000000";
    await h.repo.tryReserveEntry("t-1", U1, "10.00000000");
    await h.repo.tryReserveEntry("t-1", U2, "10.00000000");
    await h.repo.recordPlay({ tournamentId: "t-1", userId: U1, winnings: "500.00000000", bestMultiplier: "5" });
    await h.repo.recordPlay({ tournamentId: "t-1", userId: U2, winnings: "100.00000000", bestMultiplier: "2" });
    h.repo.tournaments[0]!.status = "finished";

    const res = await h.app.inject({
      method: "POST", url: "/internal/tournaments/winter-cup/settle", headers: asService(), payload: {},
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.settled).toBe(true);
    // first place takes the largest share
    expect(h.credits[0]?.userId).toBe(U1);
    // the pool is 120: the 100 seeded plus the two entry fees just taken, so the
    // shares are of the whole pot rather than of a hand-written number
    expect(Number(h.credits[0]?.amount)).toBe(60);
    expect(h.credits[1]?.userId).toBe(U2);
    expect(Number(h.credits[1]?.amount)).toBe(36);
  });

  it("never pays a tournament twice", async () => {
    h.repo.tournaments[0]!.prizePool = "100.00000000";
    await h.repo.tryReserveEntry("t-1", U1, "10.00000000");
    h.repo.tournaments[0]!.status = "finished";
    const url = "/internal/tournaments/winter-cup/settle";
    await h.app.inject({ method: "POST", url, headers: asService(), payload: {} });
    const before = h.credits.length;
    const again = await h.app.inject({ method: "POST", url, headers: asService(), payload: {} });
    expect(again.statusCode).toBe(200);
    expect(again.json().data.replayed).toBe(true);
    expect(h.credits).toHaveLength(before);
  });

  it("announces a settlement once, even when a stale guard lets a second request through", async () => {
    /**
     * The route's opening `isSettled` check is a pre-read, so two settles that overlap
     * both pass it. The payouts are safe regardless -- each carries a prize reference
     * derived from the tournament and the player, so the wallet replays rather than pays
     * twice -- but `tournament.settled` was published unconditionally, announcing one
     * settlement twice. `markSettled` is the real atomic claim (it is conditional and
     * reports whether this caller made the transition) and its answer was ignored.
     *
     * The stale read is reproduced directly rather than hoped for: the fake is told to
     * keep answering `isSettled: false` while the claim still refuses the second writer,
     * which is exactly what the race does.
     */
    h.repo.tournaments[0]!.prizePool = "100.00000000";
    await h.repo.tryReserveEntry("t-1", U1, "10.00000000");
    h.repo.tournaments[0]!.status = "finished";
    const url = "/internal/tournaments/winter-cup/settle";

    await h.app.inject({ method: "POST", url, headers: asService(), payload: {} });
    expect(h.announcements.filter((a) => a === "tournament.settled")).toHaveLength(1);

    // the second request still sees a settleable tournament -- that is what a pre-read
    // does -- but the claim is already gone, because someone else took it
    h.repo.tournaments[0]!.status = "finished";
    h.repo.claimAlreadyWon = true;
    const second = await h.app.inject({ method: "POST", url, headers: asService(), payload: {} });

    expect(second.statusCode).toBe(200);
    // the loser settles nothing new, so it must not say it did
    expect(h.announcements.filter((a) => a === "tournament.settled")).toHaveLength(1);
    // and it reports the truth: this was a replay, not a fresh distribution
    expect(second.json().data.replayed).toBe(true);
    expect(h.repo.settledMarks).toHaveLength(1);
  });

  it("keeps settling payable when one prize fails, and does not mark it settled", async () => {
    h = await harness({}, {
      wallet: {
        credit: async (i) => (i.userId === U1 ? { ok: false, code: "INSUFFICIENT_FUNDS" } : { ok: true }),
      },
    });
    h.repo.tournaments.push(makeTournament());
    h.repo.tournaments[0]!.prizePool = "100.00000000";
    await h.repo.tryReserveEntry("t-1", U1, "10.00000000");
    await h.repo.tryReserveEntry("t-1", U2, "10.00000000");
    await h.repo.recordPlay({ tournamentId: "t-1", userId: U1, winnings: "500.00000000", bestMultiplier: "5" });
    await h.repo.recordPlay({ tournamentId: "t-1", userId: U2, winnings: "100.00000000", bestMultiplier: "2" });
    h.repo.tournaments[0]!.status = "finished";

    const res = await h.app.inject({
      method: "POST", url: "/internal/tournaments/winter-cup/settle", headers: asService(), payload: {},
    });
    const data = res.json().data;
    // one bad payer must not strand the rest of the pool
    expect(data.settled).toBe(false);
    expect(data.retryable).toBe(true);
    expect(data.failures).toHaveLength(1);
    expect(data.failures[0].userId).toBe(U1);
    // and it stays settleable so a retry can collect the outstanding rows
    expect(await h.repo.isSettled("t-1")).toBe(false);
    expect(h.credits.filter((c) => c.userId === U2)).toHaveLength(1);
  });

  it("gives every prize the same derived reference, so a retry replays rather than doubles", async () => {
    h.repo.tournaments[0]!.prizePool = "100.00000000";
    await h.repo.tryReserveEntry("t-1", U1, "10.00000000");
    await h.repo.recordPlay({ tournamentId: "t-1", userId: U1, winnings: "50.00000000", bestMultiplier: "2" });
    h.repo.tournaments[0]!.status = "finished";
    const settled = await h.app.inject({ method: "POST", url: "/internal/tournaments/winter-cup/settle", headers: asService(), payload: {} });
    expect(settled.statusCode).toBe(200);
    const first = h.credits[0]?.idempotencyKey;
    expect(first).toBeTruthy();
    // the reference is an opaque derivation of tournament + player, so it does
    // not leak the tournament code; what matters is that it is deterministic,
    // because that is what makes a retried payment replay instead of double
    const { prizeReference } = await import("../src/mechanics.js");
    expect(prizeReference("winter-cup", U1)).toBe(prizeReference("winter-cup", U1));
    expect(prizeReference("winter-cup", U1)).not.toBe(prizeReference("winter-cup", U2));
    expect(prizeReference("winter-cup", U1)).toBe(first);
  });

  it("only settles behind the service token", async () => {
    const res = await h.app.inject({ method: "POST", url: "/internal/tournaments/winter-cup/settle", payload: {} });
    expect(res.statusCode).toBe(401);
  });

  it("only creates tournaments behind the service token", async () => {
    const res = await h.app.inject({
      method: "POST", url: "/internal/tournaments",
      payload: { code: "x", name: "X", entryFee: "1.00000000" },
    });
    // a public create would let anyone mint a tournament with a prize pool the
    // platform has not agreed to fund
    expect(res.statusCode).toBe(401);
  });

  it("rejects a zero entry fee before it reaches the positive-fee database constraint", async () => {
    const res = await h.app.inject({
      method: "POST", url: "/internal/tournaments", headers: asService(),
      payload: {
        code: "free-invalid", name: "Free Invalid", entryFee: "0.00000000",
        startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 60_000).toISOString(),
        payoutLadder: ["1.0"], maxEntries: 10,
      },
    });
    expect(res.statusCode).toBe(400);
    expect(h.repo.tournaments.some((t) => t.code === "free-invalid")).toBe(false);
  });

  it("refuses to create a tournament with a fee above the deployment cap", async () => {
    h = await harness({ ENTRY_FEE_CAP: "50.00000000" });
    const res = await h.app.inject({
      method: "POST", url: "/internal/tournaments", headers: asService(),
      payload: {
        code: "expensive", name: "Expensive", entryFee: "500.00000000",
        startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 60_000).toISOString(),
        payoutLadder: ["1.0"], maxEntries: 10,
      },
    });
    expect(res.statusCode).toBe(422);
  });

  it("refuses paid tournaments entirely when the cap is zero", async () => {
    h = await harness({ ENTRY_FEE_CAP: "0" });
    const res = await h.app.inject({
      method: "POST", url: "/internal/tournaments", headers: asService(),
      payload: {
        code: "paid-only", name: "Paid", entryFee: "1.00000000",
        startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 60_000).toISOString(),
        payoutLadder: ["1.0"], maxEntries: 10,
      },
    });
    expect(res.statusCode).toBe(422);
  });

  it("rejects a malformed tournament rather than creating it", async () => {
    const cases: Array<Record<string, unknown>> = [
      { code: "ab", name: "Too short code", entryFee: "1.00000000" },
      { code: "bad-code", name: "Bad code chars", entryFee: "1.00000000" },
      { code: "ok-code", name: "No times", entryFee: "1.00000000" },
      { code: "ok-code", name: "Backwards times", entryFee: "1.00000000", startsAt: new Date().toISOString(), endsAt: new Date(Date.now() - 60_000).toISOString() },
      { code: "ok-code", name: "No ladder", entryFee: "1.00000000", startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 60_000).toISOString() },
      { code: "ok-code", name: "Negative share", entryFee: "1.00000000", startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 60_000).toISOString(), payoutLadder: ["-1"] },
      { code: "ok-code", name: "Too many entries", entryFee: "1.00000000", startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 60_000).toISOString(), payoutLadder: ["1.0"], maxEntries: 0 },
    ];
    for (const payload of cases) {
      const res = await h.app.inject({ method: "POST", url: "/internal/tournaments", headers: asService(), payload });
      expect(res.statusCode, JSON.stringify(payload).slice(0, 60)).toBe(400);
    }
  });

  it("rejects a duplicate tournament code", async () => {
    const payload = {
      code: "winter-cup", name: "Clash", entryFee: "10.00000000",
      startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 60_000).toISOString(),
      payoutLadder: ["1.0"], maxEntries: 10,
    };
    const res = await h.app.inject({ method: "POST", url: "/internal/tournaments", headers: asService(), payload });
    expect(res.statusCode).toBe(409);
  });

  it("ranks standings so the client never has to", async () => {
    await h.repo.tryReserveEntry("t-1", U1, "10.00000000");
    await h.repo.tryReserveEntry("t-1", U2, "10.00000000");
    await h.repo.recordPlay({ tournamentId: "t-1", userId: U2, winnings: "500.00000000", bestMultiplier: "9" });
    await h.repo.recordPlay({ tournamentId: "t-1", userId: U1, winnings: "100.00000000", bestMultiplier: "2" });

    const res = await h.app.inject({ method: "GET", url: "/v1/tournaments/winter-cup/standings" });
    expect(res.statusCode).toBe(200);
    const s = res.json().data.standings;
    expect(s[0].userId).toBe(U2);
    expect(s[0].rank).toBe(1);
    expect(s[1].rank).toBe(2);
  });

  it("404s an unknown tournament on every route that takes a code", async () => {
    for (const [method, url] of [
      ["GET", "/v1/tournaments/nope"],
      ["GET", "/v1/tournaments/nope/standings"],
      ["POST", "/v1/tournaments/nope/enter"],
    ] as const) {
      const res = await h.app.inject({ method, url, headers: asUser() });
      expect(res.statusCode, url).toBe(404);
    }
  });
});

describe("entry fails closed when the protection answers are unknown", () => {
  const withTournament = async (): Promise<Harness> => {
    const h = await harness();
    h.repo.tournaments.push(makeTournament());
    return h;
  };

  /**
   * The lookup previously returned a boolean, so an unreachable
   * responsible-gaming service read as "not excluded" and a missing loss window
   * read as "no limit". Both readings admit a player into a paid tournament and
   * take their fee. The lookup is tri-state now, and an entry -- which is a bet --
   * refuses on "unknown".
   */
  it("refuses entry when the exclusion state cannot be determined", async () => {
    const h = await withTournament();
    h.setUnknown(true);
    const res = await h.app.inject({
      method: "POST", url: "/v1/tournaments/winter-cup/enter", headers: asUser(), payload: {},
    });
    expect(res.statusCode).toBe(503);
    // no seat reserved and no fee taken
    expect(h.repo.entries).toHaveLength(0);
    expect(h.debits).toHaveLength(0);
  });

  it("refuses entry when the loss window cannot be determined", async () => {
    const h = await withTournament();
    const broken = await buildTournamentsService({
      env: tournamentsEnvSchema.parse({
        NODE_ENV: "test", PORT: "3014",
        DATABASE_URL: "postgres://u:p@localhost:5432/db",
        REDIS_URL: "redis://localhost:6379", SERVICE_TOKEN: SERVICE, LOG_LEVEL: "silent",
        WALLET_URL: "http://wallet:3000",
        // Same shared test Redis/IP as `harness()`; leaving the default 120
        // here lets earlier requests exhaust this instance's counter and turn
        // an expected 503 into a 429.
        RATELIMIT_MAX_REQUESTS: "10000",
      }),
      repo: h.repo,
      bus: { publish: async () => undefined, subscribe: async () => async () => undefined, close: async () => undefined } as never,
      wallet: { async debit(i) { h.debits.push(i); return { ok: true }; }, async credit() { return { ok: true }; } },
      playerState: {
        async exclusionState() { return "not-excluded" as const; },
        async lossWindow() { return null; },
        async balance() { return "1000.00000000"; },
      },
    });
    const res = await broken.inject({
      method: "POST", url: "/v1/tournaments/winter-cup/enter", headers: asUser(), payload: {},
    });
    expect(res.statusCode).toBe(503);
    expect(h.debits).toHaveLength(0);
  });

  it("still lets a known-clean player in, so the check is not simply always-on", async () => {
    const h = await withTournament();
    const res = await h.app.inject({
      method: "POST", url: "/v1/tournaments/winter-cup/enter", headers: asUser(), payload: {},
    });
    expect(res.statusCode).toBe(200);
    expect(h.debits).toHaveLength(1);
  });
});

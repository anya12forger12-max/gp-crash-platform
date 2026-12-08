import type { RealtimeEnv } from "./env.js";
import type { SnapshotView } from "./protocol.js";

/**
 * Thin client for the Game service's internal bet endpoints.
 *
 * The socket layer forwards `bet:place` / `bet:cashout` / `bet:cancel` here
 * rather than reaching into the database, so the game's own rules (bet window,
 * min/max bet, balance, provably-fair round state) stay authoritative. The
 * service token is never exposed to the browser: the socket is the only path, and
 * it is the socket that holds the token.
 */

export type BetPlaceResult =
  | {
      ok: true;
      betId: string;
      amount: string;
      balance: string;
      multiplier?: string;
      /**
       * True when the game recognised this as the twin of a request it already
       * settled, rather than settling it now.
       *
       * It has to survive the hop. The realtime layer pushes a `bet:cashed_out` frame
       * to the player's room, so without this flag a duplicate cash-out sends the frame
       * twice and the client is told about a payout twice -- the same duplication that
       * was already fixed in the game service's event stream, one layer up.
       */
      replay?: boolean;
    }
  | { ok: false; status: number; reason: string; code?: string };

export interface GameClient {
  /**
   * Optional read used by the Aviator compatibility adapter to learn the live
   * round id without waiting for the event bus. Canonical clients do not need
   * it, so fakes and older clients may omit it.
   */
  getCurrentRound?(): Promise<{
    roundId: string;
    status: string;
    startsAt?: string;
    startedAt?: string;
    crashPoint?: string;
    /** SHA-256 commitment for the live round; needed for v1 snapshot verification. */
    serverSeedHash?: string;
  } | null>;
  /** Full read model for a reconnecting player. Optional for older fakes/Game builds. */
  getSnapshot?(userId: string): Promise<SnapshotView | null>;
  placeBet(input: {
    userId: string;
    roundId: string;
    amount: string;
    autoCashout?: string;
    /** Canonical f/s panel; omitted means the legacy/front panel. */
    panel?: "f" | "s";
    idempotencyKey: string;
  }): Promise<BetPlaceResult>;
  cashoutBet(input: { betId: string; userId: string }): Promise<BetPlaceResult>;
  cancelBet(input: { betId: string; userId: string }): Promise<BetPlaceResult>;
  /**
   * Optional auto-bet session routes. Game may expose them on a different
   * release cadence; when absent, the protocol bridge stays silent for
   * `auto_start` / `auto_stop` so the web client falls back to its REST path
   * instead of being told a session could not be created. `null` means the
   * route is not deployed on this Game build (404/405).
   */
  startAutoSession?(input: {
    userId: string;
    panel: string;
    amount: string;
    autoCashout?: string;
    rounds: number;
    stopRules: Record<string, string>;
  }): Promise<
    | { ok: true; session: Record<string, unknown> }
    | { ok: false; reason: string; code?: string }
    | null
  >;
  stopAutoSession?(input: {
    userId: string;
    panel: string;
    sessionId: string;
  }): Promise<{ ok: true } | { ok: false; reason: string; code?: string } | null>;
}

interface ApiEnvelope<T> {
  data?: T;
  error?: { code?: string; message?: string };
}

const BET_ID_RE = /^[0-9a-zA-Z_-]{1,64}$/;

export class HttpGameClient implements GameClient {
  constructor(
    private readonly env: RealtimeEnv,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 8000,
  ) {}

  private async post<T>(
    path: string,
    body: unknown,
    userId?: string,
  ): Promise<{ status: number; body: ApiEnvelope<T> }> {
    // AbortSignal.timeout rather than a manual timer: no dangling handle, and the
    // socket cannot leak a pending request that outlives the round.
    const res = await this.fetchImpl(`${this.env.GAME_URL}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-service-token": this.env.SERVICE_TOKEN,
        // Only the direct realtime->game auto-session calls identify the caller
        // here. The gateway sets the same header from the bearer token; other
        // service-token calls continue to authenticate as the service.
        ...(userId ? { "x-user-id": userId } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    let parsed: ApiEnvelope<T> = {};
    try {
      parsed = (await res.json()) as ApiEnvelope<T>;
    } catch {
      // a non-JSON error body (proxy 502, etc.) is handled by the status below
    }
    return { status: res.status, body: parsed };
  }

  async getCurrentRound(): Promise<{
    roundId: string;
    status: string;
    startsAt?: string;
    startedAt?: string;
    crashPoint?: string;
    serverSeedHash?: string;
  } | null> {
    const res = await this.fetchImpl(`${this.env.GAME_URL}/v1/games/crash/current`, {
      headers: { "x-service-token": this.env.SERVICE_TOKEN },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) return null;
    try {
      const body = (await res.json()) as { data?: { state?: { roundId?: string; status?: string; startsAt?: string; startedAt?: string; crashPoint?: string; serverSeedHash?: string } } };
      const state = body.data?.state;
      if (!state?.roundId || !state.status) return null;
      return {
        roundId: state.roundId,
        status: state.status,
        startsAt: state.startsAt,
        startedAt: state.startedAt,
        crashPoint: state.crashPoint,
        serverSeedHash: state.serverSeedHash,
      };
    } catch {
      return null;
    }
  }

  async getSnapshot(userId: string): Promise<SnapshotView | null> {
    const res = await this.fetchImpl(`${this.env.GAME_URL}/internal/snapshot/${encodeURIComponent(userId)}`, {
      headers: { "x-service-token": this.env.SERVICE_TOKEN },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    // A Game build without the additive read route must not turn a reconnect
    // into an error: null is the same "stay silent" signal as a missing method.
    if (res.status === 404 || res.status === 405 || !res.ok) return null;
    try {
      const body = (await res.json()) as { data?: SnapshotView };
      return body.data ?? null;
    } catch {
      return null;
    }
  }

  async placeBet(input: {
    userId: string;
    roundId: string;
    amount: string;
    autoCashout?: string;
    panel?: "f" | "s";
    idempotencyKey: string;
  }): Promise<BetPlaceResult> {
    /**
     * The response envelope is `{ data: { bet: {...}, balance, ... } }` -- the bet is
     * nested under `bet`, and its identifier is `bet.id`.
     *
     * This client used to read `data.betId`, which is not a field the game ever
     * returns, so **every successful bet was read as a refusal**: a 200 with the
     * money already debited fell through to the failure branch, and the player was
     * told their bet was rejected while the wallet had already taken the stake. No
     * test caught it because both sides were tested in isolation and each was
     * individually reasonable -- which is precisely what `tests/integration/
     * crash-bet-socket.test.ts` now exists to prevent.
     */
    const { status, body } = await this.post<{
      bet?: { id?: string; amount?: string };
      betId?: string;
      amount?: string;
      balance?: string;
    }>("/internal/bets/place", input);

    const betId = body.data?.bet?.id ?? body.data?.betId;
    if (status >= 200 && status < 300 && betId) {
      return {
        ok: true,
        betId,
        amount: body.data?.bet?.amount ?? body.data?.amount ?? input.amount,
        balance: body.data?.balance ?? "0",
      };
    }
    return {
      ok: false,
      status,
      reason: body.error?.message ?? "bet rejected",
      code: body.error?.code,
    };
  }

  async cashoutBet(input: { betId: string; userId: string }): Promise<BetPlaceResult> {
    const { status, body } = await this.post<{ multiplier?: string; payout?: string; balance?: string; replay?: boolean }>(
      `/internal/bets/${encodeURIComponent(input.betId)}/cashout`,
      { userId: input.userId },
    );
    // same envelope as place: the payout and balance are top-level under `data`, and
    // the multiplier arrives alongside them
    if (status >= 200 && status < 300) {
      return {
        ok: true,
        betId: input.betId,
        amount: body.data?.payout ?? "0",
        balance: body.data?.balance ?? "0",
        multiplier: body.data?.multiplier,
        replay: body.data?.replay === true,
      };
    }
    return { ok: false, status, reason: body.error?.message ?? "cashout rejected", code: body.error?.code };
  }

  async cancelBet(input: { betId: string; userId: string }): Promise<BetPlaceResult> {
    const { status, body } = await this.post<{ balance?: string }>(
      `/internal/bets/${encodeURIComponent(input.betId)}/cancel`,
      { userId: input.userId },
    );
    if (status >= 200 && status < 300) {
      return { ok: true, betId: input.betId, amount: "0", balance: body.data?.balance ?? "0" };
    }
    return { ok: false, status, reason: body.error?.message ?? "cancel rejected", code: body.error?.code };
  }

  async startAutoSession(input: {
    userId: string;
    panel: string;
    amount: string;
    autoCashout?: string;
    rounds: number;
    stopRules: Record<string, string>;
  }): Promise<
    | { ok: true; session: Record<string, unknown> }
    | { ok: false; reason: string; code?: string }
    | null
  > {
    // Body field names match the Aviator envelope exactly; the Game service
    // accepts both this spelling and its canonical snake_case aliases.
    const { status, body } = await this.post<{ session?: Record<string, unknown> }>(
      "/v1/games/crash/auto-sessions",
      {
        panel: input.panel,
        amount: input.amount,
        ...(input.autoCashout ? { autoCashout: input.autoCashout } : {}),
        rounds: input.rounds,
        stopRules: input.stopRules,
      },
      input.userId,
    );
    if (status === 404 || status === 405) return null;
    const session = body.data?.session;
    if (status >= 200 && status < 300 && session) return { ok: true, session };
    return { ok: false, reason: body.error?.message ?? "auto session refused", code: body.error?.code };
  }

  async stopAutoSession(input: {
    userId: string;
    panel: string;
    sessionId: string;
  }): Promise<{ ok: true } | { ok: false; reason: string; code?: string } | null> {
    const { status, body } = await this.post(
      `/v1/games/crash/auto-sessions/${encodeURIComponent(input.sessionId)}/stop`,
      {},
      input.userId,
    );
    if (status === 404 || status === 405) return null;
    if (status >= 200 && status < 300) return { ok: true };
    return { ok: false, reason: body.error?.message ?? "auto session stop refused", code: body.error?.code };
  }
}

/**
 * Validate a client-supplied bet id before it is interpolated into a URL path.
 * A betId is server-generated, but it arrives from the browser, so it is untrusted
 * input: an unencoded `../` or `?` here would retarget the request.
 */
export function isValidBetId(betId: unknown): betId is string {
  return typeof betId === "string" && BET_ID_RE.test(betId);
}

/**
 * Reject a bet amount the client claims before any call is made.
 *
 * This is a cheap guard, not the limit: the game service re-validates against the
 * live min/max bet config. It exists so an obviously hostile payload cannot
 * occupy a socket handler or an outbound request.
 */
export function isValidAmount(amount: unknown, max: string): amount is string {
  if (typeof amount !== "string" || amount.length === 0 || amount.length > 32) return false;
  if (!/^\d{1,20}(\.\d{1,8})?$/.test(amount)) return false;
  const n = Number(amount);
  return Number.isFinite(n) && n > 0 && n <= Number(max);
}

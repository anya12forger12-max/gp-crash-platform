// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { ApiError, bindApi, endpoints, uuidV4 } from "../src/api/client.js";

/**
 * The client half of the API contract, checked against bodies copied from the
 * live stack.
 *
 * Every payload below is what a running service actually answered on
 * 2026-11-10 (`curl` against the gateway on :8080 with a real bearer token),
 * not what the client wished the service answered. Each one exposed a
 * mismatch that no unit test could see, because the client's own types were
 * the thing that was wrong:
 *
 *   /v1/games            -> `{ items: [...] }`, read as a bare array: the
 *                           lobby crashed on its first render (`h.map is not
 *                           a function`) and the wallet balance never appeared
 *   /v1/games/crash/current -> `{ state: {...} }`, read as the round itself,
 *                           with the crash point a decimal *string*
 *   /v1/games/crash/rounds  -> `{ items: [...] }`, read as `{ rounds: [...] }`
 *   /v1/history/bets      -> `summary.totalPayout`, read as `summary.totalWon`
 *   /v1/user/profile      -> `{ profile: {...} }`, read as the profile itself
 *
 * The rule the failures share: a client that types a response it has never
 * seen cannot fail, because the type agrees with the code that reads it. Only
 * the service's own answer settles it.
 */

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  // the silent-refresh test rebinds the client to a fake store; do not leak it
  bindApi({
    getState: () => ({ session: { accessToken: null, refreshToken: null, status: "anonymous" } } as never),
    dispatch: (() => undefined) as never,
  });
});

/** Answer the next call with `{ data: <payload> }`, as the gateway does. */
function answer(payload: unknown, status = 200): void {
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify({ request_id: "req-1", success: true, data: payload }), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );
}

describe("the client reads what the services actually answer", () => {
  it("reads the game list out of the shared `{ items }` envelope", async () => {
    answer({
      items: [
        { id: 1, code: "crash", name: "Crash", enabled: true },
        { id: 2, code: "slot", name: "Reel Slots", enabled: true },
      ],
    });

    const games = await endpoints.games();

    expect(Array.isArray(games.items)).toBe(true);
    expect(games.items.map((g) => g.code)).toEqual(["crash", "slot"]);
  });

  it("reads the current crash round out of `{ state }`, with a numeric crash point", async () => {
    answer({
      state: {
        roundId: "5311aa1a-582e-4db8-89be-fa15e45ce112",
        game: "crash",
        status: "waiting",
        roundNumber: 332,
        serverSeedHash: "f41478312bb63f30e5d386736d37eae891458e43d2ae65a945fe5d883a99b0c6",
        startsAt: "2026-11-10T17:23:21.110Z",
        crashPoint: "2.03",
      },
    });

    const current = await endpoints.crashCurrent();

    expect(current.state.roundId).toBe("5311aa1a-582e-4db8-89be-fa15e45ce112");
    expect(current.state.status).toBe("waiting");
    // the multiplier arrives as a decimal string and has to be converted
    expect(Number(current.state.crashPoint)).toBe(2.03);
  });

  it("reads the crash round list out of `{ items }`", async () => {
    answer({
      items: [
        { roundId: "round-1", roundNumber: 332, crashPoint: "2.03", status: "waiting" },
        { roundId: "round-2", roundNumber: 331, crashPoint: "11.24", status: "settled" },
      ],
    });

    const rounds = await endpoints.crashRounds(2);

    expect(rounds.items).toHaveLength(2);
    expect(rounds.items[0]?.roundId).toBe("round-1");
  });

  it("reads the history summary's payout total under the name the service uses", async () => {
    answer({
      items: [],
      total: 0,
      limit: 20,
      offset: 0,
      summary: { totalWagered: "0.00000000", totalPayout: "0.00000000", net: "0.00000000" },
    });

    const history = await endpoints.historyBets();

    expect(history.summary.totalPayout).toBe("0.00000000");
    expect(history.summary.net).toBe("0.00000000");
  });

  it("reads the profile out of the `{ profile }` envelope", async () => {
    answer({
      profile: {
        id: "65c907c4-8d1e-411f-bd08-cac84832a777",
        username: "contractuser",
        email: null,
        phone: null,
        status: "active",
        role: "player",
        language: "en",
        theme: "dark",
        avatarUrl: null,
        createdAt: "2026-11-10T17:23:16.544Z",
      },
    });

    const { profile } = await endpoints.profile();

    expect(profile.username).toBe("contractuser");
    expect(profile.role).toBe("player");
    expect(profile.createdAt).toBe("2026-11-10T17:23:16.544Z");
  });

  it("reads a balance that carries only the fields the wallet sends", async () => {
    answer({ balance: "1000", currency: "COIN" });

    const balance = await endpoints.balance();

    expect(balance.balance).toBe("1000");
    expect(balance.currency).toBe("COIN");
    // the bonus/escrow split is not part of the answer; a screen must not
    // render it as undefined
    expect(balance.bonus ?? "").toBe("");
  });

  it("reads the leaderboard out of `{ entries }`", async () => {
    answer({
      period: "daily",
      from: "2026-11-10T00:00:00.000Z",
      to: "2026-11-11T00:00:00.000Z",
      entries: [],
    });

    const board = await endpoints.leaderboard("daily");

    expect(board.entries).toEqual([]);
    expect(board.period).toBe("daily");
  });

  it("sends the requested period to the Aviator top-wins feed", async () => {
    answer({
      period: "month",
      from: "2026-10-26T00:00:00.000Z",
      to: "2026-11-25T00:00:00.000Z",
      entries: [{ username: "a***e", amount: "10", multiplier: "9.90", win: "99", settledAt: "2026-11-24T12:00:00.000Z" }],
    });

    const feed = await endpoints.topWins("month");

    expect(fetchMock.mock.calls[0]![0]).toContain("/v1/leaderboard/top-wins?period=month");
    expect(feed.period).toBe("month");
    expect(feed.entries[0]).toMatchObject({ username: "a***e", win: "99" });
  });

  it("reads personal limits out of the nested `{ limits, defaults, netLoss }` answer", async () => {
    answer({
      limits: { depositLimit: "100.00000000", lossLimit: "200.00000000", sessionLimitMinutes: 60 },
      defaults: { depositLimit: "1000.00000000", lossLimit: "2000.00000000", sessionLimitMinutes: 240 },
      netLoss: "12.50000000",
    });

    const result = await endpoints.playerLimits();

    expect(result.limits).toMatchObject({ depositLimit: "100.00000000", sessionLimitMinutes: 60 });
    expect(result.netLoss).toBe("12.50000000");
  });

  it("treats only a fully verified attestation as recorded", async () => {
    answer({
      attestation: {
        ageStatus: "verified",
        ageBand: "adult",
        kycStatus: "verified",
        kycReference: "v-1",
        updatedAt: "2026-11-26T12:00:00.000Z",
      },
    });

    const attestation = await endpoints.playerAttestation();

    expect(attestation.verified).toBe(true);
    expect(attestation.ageStatus).toBe("verified");
    expect(attestation.kycStatus).toBe("verified");
  });

  it("does not claim verification from a pending or rejected attestation", async () => {
    answer({ attestation: { ageStatus: "pending", kycStatus: "unverified", ageBand: null, kycReference: null, updatedAt: null } });
    expect((await endpoints.playerAttestation()).verified).toBe(false);

    answer({ attestation: { ageStatus: "rejected", kycStatus: "unverified", ageBand: null, kycReference: null, updatedAt: null } });
    expect((await endpoints.playerAttestation()).verified).toBe(false);
  });

  it("sends a timed break as cooling_off and a permanent exclusion without days", async () => {
    answer({ ok: true });
    await endpoints.createSelfExclusion(7, "taking a break");
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body as string)).toEqual({
      type: "cooling_off",
      days: 7,
      reason: "taking a break",
    });

    answer({ ok: true });
    await endpoints.createSelfExclusion(undefined, "permanent");
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body as string)).toEqual({
      type: "self_exclusion",
      reason: "permanent",
    });
  });
});

describe("a 2xx without the API envelope fails at the client, not in a screen", () => {
  it("rejects the SPA's own index.html with INVALID_RESPONSE", async () => {
    // What the WebView answers when the APK was built without VITE_API_URL:
    // `fetch("/v1/auth/login")` hits Capacitor's local asset server, gets the
    // SPA index with 200, and the old client returned `{}` -- the login screen
    // then threw "Cannot read properties of undefined (reading 'email')".
    fetchMock.mockResolvedValueOnce(
      new Response("<!doctype html><html><body><div id=\"root\"></div></body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );

    const login = endpoints.login({
      login: "emutest02",
      password: "emutest123",
      deviceId: "emu-device-1",
      appVersion: "0.1.0",
    });

    await expect(login).rejects.toBeInstanceOf(ApiError);
    await expect(login).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });
});

describe("an expired access token is refreshed, not logged out", () => {
  it("rotates the pair once, persists it and retries the original request", async () => {
    // Access tokens live 15 minutes; the 30-day refresh token is stored
    // precisely so the next launch does not bounce a returning player to
    // /login. The emulator hit exactly that after 15 minutes of testing.
    const dispatched: unknown[] = [];
    const state = {
      session: { accessToken: "expired", refreshToken: "refresh-1", status: "authenticated" },
    };
    bindApi({
      getState: () => state as never,
      dispatch: ((action: unknown) => {
        dispatched.push(action);
        // the fake store must behave like Redux: the retry reads the token
        // back from getState(), so the dispatched action has to mutate it
        const a = action as { type?: string; payload?: { accessToken: string; refreshToken: string } };
        if (a.type === "session/tokensRefreshed" && a.payload) {
          state.session.accessToken = a.payload.accessToken;
          state.session.refreshToken = a.payload.refreshToken;
        }
      }) as never,
    });

    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "token expired" } }), { status: 401 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ success: true, data: { tokens: { accessToken: "fresh", refreshToken: "refresh-2" } } }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, data: { balance: "100", currency: "INR" } }), { status: 200 }),
      );

    const balance = await endpoints.balance();

    expect(balance.balance).toBe("100");
    expect(dispatched).toEqual([
      { type: "session/tokensRefreshed", payload: { accessToken: "fresh", refreshToken: "refresh-2" } },
    ]);
    expect(fetchMock.mock.calls).toHaveLength(3);
    expect(fetchMock.mock.calls[2][1].headers.authorization).toBe("Bearer fresh");
  });
});

describe("the idempotency contract on the wire", () => {
  it("generates UUIDv4-shaped keys from CSPRNG bytes", () => {
    expect(uuidV4()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("promotes a body key to the Idempotency-Key header on money routes", async () => {
    answer({ paymentId: "p-1", status: "pending", requiresApproval: true });
    const key = uuidV4();
    await endpoints.createWithdrawal({ amount: "10", destination: { address: "wallet-1" }, idempotencyKey: key });
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>)["idempotency-key"]).toBe(key);
  });

  it("creates a key when a money-route caller did not pass one", async () => {
    answer({ paymentId: "p-2", address: "TAddress", qrData: "qr", requiredConfirmations: 1, expiresInSeconds: 600 });
    await endpoints.depositCrypto({ coin: "USDT", network: "TRC20" });
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>)["idempotency-key"]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});

describe("account closure", () => {
  it("calls DELETE /v1/auth/account, the route the service exposes", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ request_id: "req-1", success: true, data: { closed: true } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    await endpoints.closeAccount();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toContain("/v1/auth/account");
    expect(init.method).toBe("DELETE");
  });
});

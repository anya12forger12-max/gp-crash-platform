// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { MemoryRouter, Route, Routes } from "react-router-dom";

import { computeCrashPoint, serverSeedHash } from "@gp/shared-types";
import { rootReducer, roundRestored } from "../src/app/store.js";
import { FairnessScreen } from "../src/features/fairness/fairness-screen.js";
import { endpoints } from "../src/api/client.js";

/**
 * The fairness page, rendered.
 *
 * It replaces a spinner placeholder at `/fairness` while the app shell advertises a
 * "Provably Fair" destination, the splash screen claims "Provably fair · instant
 * payouts", and the crash screen shows a truncated server-seed hash next to chips
 * that linked into here. None of it verified anything.
 *
 * The point of these tests is that the page reports **both** outcomes honestly: a
 * pass only on a real match, and a clear failure otherwise. A verifier that always
 * says "verified" is worse than none, because it launders the operator's word into
 * something that looks like evidence.
 */

vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>(
    "../src/api/client.js",
  );
  return {
    ...actual,
    endpoints: {
      ...actual.endpoints,
      fairnessSeeds: vi.fn(),
      fairnessVerify: vi.fn(),
      gameRules: vi.fn(),
    },
  };
});

const fairnessSeeds = endpoints.fairnessSeeds as unknown as ReturnType<typeof vi.fn>;
const fairnessVerify = endpoints.fairnessVerify as unknown as ReturnType<typeof vi.fn>;
const gameRules = endpoints.gameRules as unknown as ReturnType<typeof vi.fn>;
const SEED = "server-seed-0001";

type Recent = { roundId: string; crashPoint: number; serverSeedHash?: string };

function makeStore(recentRounds: Recent[] = []) {
  const store = configureStore({ reducer: rootReducer });
  if (recentRounds.length) {
    store.dispatch(roundRestored({
      roundId: null,
      status: "idle",
      recentHistory: recentRounds.map((r) => ({
        roundId: r.roundId,
        status: "settled",
        crashPoint: r.crashPoint,
        serverSeedHash: r.serverSeedHash,
      })),
    }));
  }
  return store;
}

function renderPage(over: { recentRounds?: Recent[] } = {}) {
  return render(
    <Provider store={makeStore(over.recentRounds)}>
      <MemoryRouter>
        <FairnessScreen />
      </MemoryRouter>
    </Provider>,
  );
}

function renderRoundLink(roundId: string, commitment?: string, recentRounds: Recent[] = []) {
  return render(
    <Provider store={makeStore(recentRounds)}>
      <MemoryRouter initialEntries={[{ pathname: `/fairness/verify/${roundId}`, state: commitment ? { commitment } : undefined }]}>
        <Routes>
          <Route path="/fairness/verify/:roundId" element={<FairnessScreen />} />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  fairnessSeeds.mockResolvedValue({ clientSeed: "abc", serverSeedHash: serverSeedHash(SEED), nonce: 3 });
  fairnessVerify.mockResolvedValue({
    roundId: "round-1",
    game: "crash",
    serverSeed: SEED,
    clientSeed: "salt-1",
    nonce: 3,
    crashPoint: "1.00",
    verifiedAt: new Date().toISOString(),
  });
  gameRules.mockResolvedValue({
    game: "crash",
    summary: "",
    howToPlay: [],
    rtp: { declared: "99.00000000", houseEdge: "0.01000000", basis: "" },
    limits: {
      minBet: "1.00000000", maxBet: "1000000.00000000", maxPayout: "1000000.00000000",
      autoCashoutMin: "1.01000000", autoCashoutMax: "1000.00000000",
    },
    fairness: { algorithm: "", commitment: "", derivation: "", reveal: "" },
    responsibleGaming: "",
  });
});

afterEach(() => {
  cleanup();
});

async function verifyWith(seed: string, commitment: string): Promise<void> {
  fireEvent.change(screen.getByTestId("revealed-seed"), { target: { value: seed } });
  fireEvent.change(screen.getByTestId("expected-commitment"), { target: { value: commitment } });
  fireEvent.click(screen.getByRole("button", { name: /^verify$/i }));
  await waitFor(() => expect(screen.getByTestId("verdict")).toBeTruthy());
}

describe("the fairness page", () => {
  it("records the commitment the server published for the round", async () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /fetch the current round/i }));
    await waitFor(() => expect(screen.getByTestId("commitment")).toBeTruthy());
    expect(screen.getByTestId("commitment").textContent).toBe(serverSeedHash(SEED));
  });

  it("pastes a commitment through an in-app dialog, never a native prompt", async () => {
    const nativePrompt = vi.spyOn(window, "prompt").mockImplementation(() => null);
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /paste it manually/i }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(nativePrompt).not.toHaveBeenCalled();

    const expected = serverSeedHash(SEED);
    fireEvent.change(screen.getByTestId("pasted-commitment"), { target: { value: `  ${expected}  ` } });
    fireEvent.click(screen.getByTestId("use-pasted-commitment"));
    await waitFor(() => expect(screen.getByTestId("commitment").textContent).toBe(expected));
    expect(screen.queryByRole("dialog")).toBeNull();
    nativePrompt.mockRestore();
  });

  it("verifies a seed that genuinely matches the commitment", async () => {
    renderPage();
    await verifyWith(SEED, serverSeedHash(SEED));
    expect(screen.getByTestId("verdict").textContent).toMatch(/verified/i);
    expect(screen.getByTestId("computed").textContent).toBe(serverSeedHash(SEED));
  });

  it("refuses a seed that does not match, and shows what it computed", async () => {
    renderPage();
    await verifyWith("server-seed-9999", serverSeedHash(SEED));
    const verdict = screen.getByTestId("verdict").textContent ?? "";
    expect(verdict).toMatch(/not verified/i);
    // the computed digest is shown so a player can see the two side by side
    expect(screen.getByTestId("computed").textContent).toBe(serverSeedHash("server-seed-9999"));
  });

  it("never reports a pass when there was nothing to check", async () => {
    renderPage();
    await verifyWith("", "");
    expect(screen.getByTestId("verdict").textContent).toMatch(/not verified|no revealed seed|not a 64/i);
  });

  it("says so when the commitment cannot be loaded, rather than failing open", async () => {
    fairnessSeeds.mockRejectedValue(new Error("gateway down"));
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /fetch the current round/i }));
    await waitFor(() => expect(screen.getByTestId("verdict")).toBeTruthy());
    expect(screen.getByTestId("verdict").textContent).toMatch(/could not be loaded/i);
  });

  it("prefills a settled round and recomputes its crash point from server-derived inputs", async () => {
    const clientSeed = "salt-1";
    const crashPoint = computeCrashPoint(SEED, clientSeed, 3, 0.01).toFixed(2);
    fairnessVerify.mockResolvedValue({
      roundId: "round-1",
      game: "crash",
      serverSeed: SEED,
      clientSeed,
      nonce: 3,
      crashPoint,
      verifiedAt: new Date().toISOString(),
    });
    renderRoundLink("round-1", serverSeedHash(SEED));

    await waitFor(() => expect((screen.getByTestId("published-crash-point") as HTMLInputElement).value).toBe(crashPoint));
    expect((screen.getByTestId("round-client-seed") as HTMLInputElement).value).toBe(clientSeed);
    expect((screen.getByTestId("round-nonce") as HTMLInputElement).value).toBe("3");
    // The commitment comes from the history deep link, never from hashing the
    // revealed seed itself; otherwise the check would be circular.
    expect((screen.getByTestId("expected-commitment") as HTMLInputElement).value).toBe(serverSeedHash(SEED));

    fireEvent.click(screen.getByRole("button", { name: /^verify$/i }));
    await waitFor(() => expect(screen.getByTestId("verdict").textContent).toMatch(/recomputes to/i));
    expect(screen.getByTestId("computed-crash").textContent).toContain(`${crashPoint}×`);
    expect(screen.getByTestId("computed-crash").textContent).toContain("commitment matches");
    expect(screen.getByTestId("computed-crash").textContent).toContain("crash point matches");
  });

  it("does not pass a round whose crash point was altered", async () => {
    const clientSeed = "salt-1";
    fairnessVerify.mockResolvedValue({
      roundId: "round-1",
      game: "crash",
      serverSeed: SEED,
      clientSeed,
      nonce: 3,
      crashPoint: "9.99",
      verifiedAt: new Date().toISOString(),
    });
    renderRoundLink("round-1", serverSeedHash(SEED));

    await waitFor(() => expect((screen.getByTestId("published-crash-point") as HTMLInputElement).value).toBe("9.99"));
    fireEvent.click(screen.getByRole("button", { name: /^verify$/i }));
    await waitFor(() => expect(screen.getByTestId("verdict").textContent).toMatch(/does not match the published result/i));
    expect(screen.getByTestId("computed-crash").textContent).toContain("crash point differs");
  });

  it("prefills a historical commitment from the round already held in history state", async () => {
    const clientSeed = "salt-1";
    const crashPoint = computeCrashPoint(SEED, clientSeed, 3, 0.01).toFixed(2);
    fairnessVerify.mockResolvedValue({
      roundId: "round-1",
      game: "crash",
      serverSeed: SEED,
      clientSeed,
      nonce: 3,
      crashPoint,
      verifiedAt: new Date().toISOString(),
    });
    // A direct link carries no navigation state; the disclosed hash comes from
    // the recent-round history the socket already delivered, never from the
    // seed the verify endpoint reveals.
    renderRoundLink("round-1", undefined, [
      { roundId: "round-1", crashPoint: Number(crashPoint), serverSeedHash: serverSeedHash(SEED) },
    ]);

    await waitFor(() => expect((screen.getByTestId("expected-commitment") as HTMLInputElement).value).toBe(serverSeedHash(SEED)));
    fireEvent.click(screen.getByRole("button", { name: /^verify$/i }));
    await waitFor(() => expect(screen.getByTestId("verdict").textContent).toMatch(/recomputes to/i));
    expect(screen.getByTestId("computed-crash").textContent).toContain("commitment matches");
  });

  it("refuses to verify a deep link whose historical commitment is unavailable", async () => {
    renderRoundLink("round-without-hash");
    await waitFor(() => expect(screen.getByTestId("verdict").textContent).toMatch(/commitment is unavailable/i));
  });
});
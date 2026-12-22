// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import { computeCrashPoint, serverSeedHash } from "@gp/shared-types";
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
    endpoints: { ...actual.endpoints, fairnessSeeds: vi.fn() },
  };
});

const fairnessSeeds = endpoints.fairnessSeeds as unknown as ReturnType<typeof vi.fn>;
const SEED = "server-seed-0001";

function renderPage() {
  return render(
    <MemoryRouter>
      <FairnessScreen />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  fairnessSeeds.mockResolvedValue({ clientSeed: "abc", serverSeedHash: serverSeedHash(SEED), nonce: 3 });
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

  it("verifies a seed that genuinely matches the commitment", async () => {
    renderPage();
    await verifyWith(SEED, serverSeedHash(SEED));
    expect(screen.getByTestId("verdict").textContent).toMatch(/verified/i);
    expect(screen.getByTestId("computed").textContent).toBe(serverSeedHash(SEED));
  });


  it("prefills and verifies a selected history round's full revealed tuple", async () => {
    const nonce = 4;
    const clientSeed = "client-a";
    const value = computeCrashPoint(SEED, clientSeed, nonce, 0.01).toNumber();
    const round = {
      value,
      roundId: "round-12",
      seedHash: serverSeedHash(SEED),
      revealedSeed: SEED,
      clientSeed,
      nonce,
    };
    render(
      <MemoryRouter initialEntries={[{ pathname: "/fairness", state: { historyRound: round } }]}>
        <FairnessScreen />
      </MemoryRouter>,
    );

    expect((screen.getByTestId("revealed-seed") as HTMLInputElement).value).toBe(SEED);
    expect((screen.getByTestId("expected-commitment") as HTMLInputElement).value).toBe(serverSeedHash(SEED));
    expect((screen.getByTestId("client-seed") as HTMLInputElement).value).toBe(clientSeed);
    expect((screen.getByTestId("nonce") as HTMLInputElement).value).toBe(String(nonce));
    expect((screen.getByTestId("published-crash-point") as HTMLInputElement).value).toBe(value.toFixed(2));
    expect(screen.getByLabelText("Round ID (optional)")).toHaveProperty("value", "round-12");

    fireEvent.click(screen.getByRole("button", { name: /^verify$/i }));
    await waitFor(() => expect(screen.getByTestId("crash-point-verdict")).toBeTruthy());
    expect(screen.getByTestId("crash-point-verdict").textContent).toMatch(/crash point matches/i);
    expect(screen.getByTestId("crash-point-computed").textContent).toContain(`${value.toFixed(2)}×`);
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
});
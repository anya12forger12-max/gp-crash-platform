// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";

import type { GameRules } from "@gp/shared-types";
import { RulesDialog } from "../src/features/rules/rules-dialog.js";
import { endpoints } from "../src/api/client.js";

/**
 * The PDF describes a `RulesModal` with how-to, RTP and limits, backed by a
 * public rules endpoint. This dialog must read that disclosure rather than carry
 * a second copy of the operator's numbers in the bundle: a changed stake limit
 * has to appear here without a client release.
 */

vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>("../src/api/client.js");
  return {
    ...actual,
    endpoints: { ...actual.endpoints, gameRules: vi.fn() },
  };
});

const gameRules = endpoints.gameRules as unknown as ReturnType<typeof vi.fn>;

const RULES: GameRules = {
  game: "crash",
  summary: "Cash out before the round stops to win your stake times that multiplier.",
  howToPlay: [
    "Place a stake while the round is waiting.",
    "Cash out before the crash; the server decides every settlement.",
  ],
  rtp: {
    declared: "99.00000000",
    houseEdge: "0.01000000",
    basis: "Theoretical long-run return derived from the configured house edge, not a session guarantee.",
  },
  limits: {
    minBet: "1.00000000",
    maxBet: "1000000.00000000",
    maxPayout: "1000000.00000000",
    autoCashoutMin: "1.01000000",
    autoCashoutMax: "1000.00000000",
  },
  fairness: {
    algorithm: "HMAC-SHA256 / first 52 bits / floor to 2 decimals",
    commitment: "SHA-256 of the server seed is published before betting closes.",
    derivation: "The crash point is derived from the seed, client seed, nonce and house edge.",
    reveal: "The seed is revealed after the crash so the result can be recomputed.",
  },
  responsibleGaming: "Set limits under Play Responsibly before you play.",
};

beforeEach(() => {
  vi.clearAllMocks();
  gameRules.mockResolvedValue(RULES);
});

afterEach(() => cleanup());

describe("the crash rules dialog", () => {
  it("does not fetch or render anything while closed", () => {
    render(<RulesDialog open={false} onClose={vi.fn()} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(gameRules).not.toHaveBeenCalled();
  });

  it("publishes how-to, theoretical RTP and limits from the service", async () => {
    render(<RulesDialog open onClose={vi.fn()} />);

    expect(await screen.findByRole("dialog", { name: /crash rules & rtp/i })).toBeTruthy();
    expect(gameRules).toHaveBeenCalledOnce();
    expect(screen.getByText(/Place a stake while the round is waiting/i)).toBeTruthy();
    expect(screen.getByTestId("rules-rtp").textContent).toContain("99.00000000%");
    expect(screen.getByTestId("rules-rtp").textContent).toMatch(/theoretical/i);
    expect(screen.getByTestId("rules-rtp").textContent).toMatch(/not a session guarantee/i);
    expect(screen.getByTestId("rules-limits").textContent).toContain("1.00000000");
    expect(screen.getByTestId("rules-limits").textContent).toContain("1000000.00000000");
    expect(screen.getByTestId("rules-limits").textContent).toContain("1.01000000×–1000.00000000×");
    expect(screen.getByText(/SHA-256 of the server seed/i)).toBeTruthy();
  });

  it("fails closed with an explanation when the disclosure cannot be loaded", async () => {
    gameRules.mockRejectedValue(new Error("gateway down"));
    render(<RulesDialog open onClose={vi.fn()} />);

    await waitFor(() => expect(screen.getByText(/rules could not be loaded/i)).toBeTruthy());
    expect(screen.queryByTestId("rules-rtp")).toBeNull();
  });
});

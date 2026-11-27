// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

import type { RecentRound } from "../src/app/store.js";
import { RoundDetailSheet } from "../src/features/crash/round-detail-sheet.js";
import { endpoints } from "../src/api/client.js";

/**
 * The detail sheet behind a recent-round chip. Its job is to keep the hash that
 * was published before betting closed separate from the seed learned afterwards:
 * a verifier that rehashes the revealed seed would only prove the operator can
 * hash, not that it committed in advance.
 */
vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>("../src/api/client.js");
  return {
    ...actual,
    endpoints: { ...actual.endpoints, fairnessVerify: vi.fn() },
  };
});

const fairnessVerify = endpoints.fairnessVerify as unknown as ReturnType<typeof vi.fn>;

function LocationProbe() {
  const location = useLocation();
  const commitment = (location.state as { commitment?: string } | null)?.commitment ?? "";
  return <p data-testid="verify-location">{location.pathname}::{commitment}</p>;
}

function renderSheet(round: RecentRound) {
  const onClose = vi.fn();
  render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={<RoundDetailSheet round={round} onClose={onClose} />} />
        <Route path="/fairness/verify/:roundId" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
  return { onClose };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("recent round detail sheet", () => {
  it("shows the pre-play commitment alongside the revealed inputs and carries it into the verifier", async () => {
    fairnessVerify.mockResolvedValue({
      roundId: "round-1",
      game: "crash",
      serverSeed: "revealed-server-seed",
      clientSeed: "client-salt",
      nonce: 7,
      crashPoint: "2.40",
      verifiedAt: new Date().toISOString(),
    });
    renderSheet({ roundId: "round-1", crashPoint: 2.4, serverSeedHash: "committed-before-round" });

    expect(await screen.findByTestId("round-detail-crash")).toBeTruthy();
    expect(screen.getByTestId("round-detail-crash").textContent).toBe("2.40×");
    expect(screen.getByTestId("round-detail-commitment").textContent).toBe("committed-before-round");
    expect(screen.getByTestId("round-detail-server-seed").textContent).toBe("revealed-server-seed");
    expect(screen.getByTestId("round-detail-client-seed").textContent).toBe("client-salt");
    expect(screen.getByTestId("round-detail-nonce").textContent).toBe("7");

    fireEvent.click(screen.getByTestId("round-detail-verify"));
    await waitFor(() => {
      expect(screen.getByTestId("verify-location").textContent).toBe("/fairness/verify/round-1::committed-before-round");
    });
  });

  it("says the details could not be loaded instead of showing an empty verified round", async () => {
    fairnessVerify.mockRejectedValue(new Error("gateway down"));
    renderSheet({ roundId: "round-2", crashPoint: 1.7 });

    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    expect(screen.getByText(/could not be loaded/i)).toBeTruthy();
    expect(screen.queryByTestId("round-detail-verify")).toBeNull();
  });
});

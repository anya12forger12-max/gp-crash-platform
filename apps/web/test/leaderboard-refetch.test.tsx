// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

import { LeaderboardScreen } from "../src/features/leaderboard/leaderboard-screen.js";
import { endpoints } from "../src/api/client.js";

/**
 * The leaderboard used to keep the previous period's error on screen after a
 * retry and let a slow in-flight answer overwrite the newly selected period.
 * Retry is now a refetch through the effect, not a page reload (which would
 * re-run the splash/OTA gate for one failed query).
 */
vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>(
    "../src/api/client.js",
  );
  return { ...actual, endpoints: { ...actual.endpoints, leaderboard: vi.fn() } };
});

const leaderboard = endpoints.leaderboard as unknown as ReturnType<typeof vi.fn>;
const rows = (name: string) => ({
  period: "daily",
  entries: [{ rank: 1, username: name, totalPayout: "10.00000000", bestMultiplier: "1.50" }],
});

beforeEach(() => leaderboard.mockReset());
afterEach(cleanup);

describe("leaderboard reload behaviour", () => {
  it("ignores a stale answer from the previous period", async () => {
    let resolveDaily!: (v: unknown) => void;
    leaderboard
      .mockImplementationOnce(() => new Promise((r) => { resolveDaily = r; }))
      .mockResolvedValueOnce(rows("weekly-player"));

    render(<LeaderboardScreen />);
    await waitFor(() => expect(leaderboard).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByText("Weekly"));
    await waitFor(() => expect(screen.getByText("weekly-player")).toBeTruthy());

    resolveDaily(rows("stale-daily-player"));
    await waitFor(() => expect(screen.queryByText("stale-daily-player")).toBeNull());
    expect(screen.getByText("weekly-player")).toBeTruthy();
  });

  it("clears the error and refetches when Retry is pressed", async () => {
    leaderboard
      .mockRejectedValueOnce(new Error("gateway timed out"))
      .mockResolvedValueOnce(rows("recovered-player"));

    render(<LeaderboardScreen />);
    expect(await screen.findByText("gateway timed out")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(leaderboard).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("recovered-player")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("clears a previous error when the period changes", async () => {
    leaderboard
      .mockRejectedValueOnce(new Error("daily unavailable"))
      .mockResolvedValueOnce(rows("weekly-player"));

    render(<LeaderboardScreen />);
    await screen.findByText("daily unavailable");

    fireEvent.click(screen.getByText("Weekly"));
    await waitFor(() => expect(screen.queryByText("daily unavailable")).toBeNull());
    expect(await screen.findByText("weekly-player")).toBeTruthy();
  });
});

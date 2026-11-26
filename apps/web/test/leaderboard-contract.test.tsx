// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

import { LeaderboardScreen } from "../src/features/leaderboard/leaderboard-screen.js";
import { endpoints } from "../src/api/client.js";

/**
 * The public leaderboard deliberately withholds account ids: the server sends
 * only `isSelf` for rows belonging to the authenticated viewer. The screen used
 * to compare `user.id === entry.userId`, which silently stopped highlighting the
 * player after the id was removed. A raw id must never be required again.
 */

vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>(
    "../src/api/client.js",
  );
  return { ...actual, endpoints: { ...actual.endpoints, leaderboard: vi.fn() } };
});

const leaderboard = endpoints.leaderboard as unknown as ReturnType<typeof vi.fn>;

describe("leaderboard self highlighting", () => {
  beforeEach(() => leaderboard.mockReset());
  afterEach(cleanup);

  it("uses the server's isSelf flag and never needs a userId", async () => {
    leaderboard.mockResolvedValue({
      period: "daily",
      entries: [
        { rank: 1, username: "a***e", totalPayout: "20.00000000", bestMultiplier: "2.00", isSelf: true },
        { rank: 2, username: "b***b", totalPayout: "15.00000000", bestMultiplier: "1.50", isSelf: false },
        { rank: 3, username: "c***c", totalPayout: "10.00000000", bestMultiplier: "1.20" },
      ],
    });

    render(<LeaderboardScreen />);

    await waitFor(() => expect(screen.getByText("a***e (you)")).toBeTruthy());
    expect(screen.queryByText("b***b (you)")).toBeNull();
    expect(screen.queryByText("c***c (you)")).toBeNull();
    const selfRow = screen.getByText("a***e (you)").closest("div");
    expect(selfRow?.className).toContain("bg-[color-mix");
  });

  it("requests the weekly variant the history service actually supports", async () => {
    leaderboard.mockResolvedValue({ period: "weekly", entries: [] });

    render(<LeaderboardScreen />);
    fireEvent.click(screen.getByRole("button", { name: "Weekly" }));

    await waitFor(() => expect(leaderboard).toHaveBeenCalledWith("weekly"));
  });
});

// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { endpoints } from "../src/api/client.js";
import { ProgressionScreen } from "../src/features/progression/progression-screen.js";

const reward = {
  code: "FIRST_STAKE",
  name: "First stake",
  description: "Place your first bet",
  kind: "badge",
  metric: "bets_placed",
  target: "1",
  repeatable: false,
  active: true,
};

describe("progression screen", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows only server-derived achievement state, not invented XP or levels", async () => {
    vi.spyOn(endpoints, "rewardsCatalogue").mockResolvedValue({ monetaryEnabled: false, items: [reward] });
    vi.spyOn(endpoints, "rewardsProgress").mockResolvedValue({
      items: [
        { reward, reached: true, status: "claimable", reason: null },
        { reward: { ...reward, code: "TEN_STAKES", name: "Ten stakes" }, reached: false, status: "locked", reason: null },
      ],
    });
    vi.spyOn(endpoints, "rewardsClaims").mockResolvedValue({ items: [] });

    render(
      <MemoryRouter>
        <ProgressionScreen />
      </MemoryRouter>,
    );

    const progressbar = await screen.findByRole("progressbar", { name: "Achievements unlocked" });
    expect(progressbar.getAttribute("aria-valuenow")).toBe("1");
    expect(progressbar.getAttribute("aria-valuemax")).toBe("2");
    expect(screen.getByText("1/2 unlocked")).toBeTruthy();
    expect(screen.queryByText(/Level \d/)).toBeNull();
    expect(screen.queryByText(/\bXP\b/)).toBeNull();
    expect(screen.queryByText("Enter the arena")).toBeNull();
    expect(screen.queryAllByRole("button", { name: "Unlocked" })).toHaveLength(0);
    expect(screen.queryAllByRole("button", { name: "Locked" })).toHaveLength(0);
  });
});

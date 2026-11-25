// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { endpoints } from "../src/api/client.js";
import { TopWinsPanel } from "../src/features/crash/top-wins-panel.js";

const entry = {
  username: "a***e",
  amount: "10",
  multiplier: "9.90",
  win: "99",
  settledAt: new Date().toISOString(),
};

describe("Aviator Top wins feed", () => {
  beforeEach(() => {
    vi.spyOn(endpoints, "topWins").mockResolvedValue({
      period: "day",
      from: "2026-11-24T00:00:00.000Z",
      to: "2026-11-25T00:00:00.000Z",
      entries: [entry],
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows the masked, server-settled win without exposing a user id", async () => {
    render(<TopWinsPanel />);
    expect(await screen.findByTestId("top-wins-list")).toBeTruthy();
    expect(screen.getByText("a***e")).toBeTruthy();
    expect(JSON.stringify(screen.getByTestId("top-wins-list").innerHTML)).not.toContain("userId");
    expect(endpoints.topWins).toHaveBeenCalledWith("day");
  });

  it("refetches the same feed for Day, Month and Year", async () => {
    render(<TopWinsPanel />);
    await screen.findByTestId("top-wins-list");

    fireEvent.click(screen.getByTestId("top-wins-month"));
    await waitFor(() => expect(endpoints.topWins).toHaveBeenCalledWith("month"));
    expect(screen.getByTestId("top-wins-month").getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByTestId("top-wins-year"));
    await waitFor(() => expect(endpoints.topWins).toHaveBeenCalledWith("year"));
  });

  it("retries a failed load without changing the period", async () => {
    vi.spyOn(endpoints, "topWins")
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({
        period: "day",
        from: "2026-11-24T00:00:00.000Z",
        to: "2026-11-25T00:00:00.000Z",
        entries: [entry],
      });
    render(<TopWinsPanel />);

    fireEvent.click(await screen.findByRole("button", { name: /retry/i }));
    expect(await screen.findByTestId("top-wins-list")).toBeTruthy();
    expect(endpoints.topWins).toHaveBeenCalledTimes(2);
    expect(endpoints.topWins).toHaveBeenLastCalledWith("day");
  });
});

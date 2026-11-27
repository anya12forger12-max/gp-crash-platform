// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { GameGuide } from "../src/features/crash/game-guide.js";

describe("crash game guide", () => {
  it("explains play, cash-out and provable fairness before a stake is placed", () => {
    render(<GameGuide open onClose={() => {}} />);
    expect(screen.getByRole("dialog", { name: /how to play crash/i })).toBeTruthy();
    expect(screen.getByTestId("guide-how-to-play").textContent).toMatch(/cash out before/i);
    expect(screen.getByTestId("guide-rules").textContent).toMatch(/seed hash/i);
    cleanup();
  });

  it("closes from its action", () => {
    const onClose = vi.fn();
    render(<GameGuide open onClose={onClose} />);
    fireEvent.click(screen.getByTestId("guide-close-action"));
    expect(onClose).toHaveBeenCalledOnce();
    cleanup();
  });

  it("renders nothing when closed", () => {
    const { container } = render(<GameGuide open={false} onClose={() => {}} />);
    expect(container.firstChild).toBeNull();
  });

  it("closes on Escape, restores focus and unlocks scroll", () => {
    const onClose = vi.fn();
    const trigger = document.createElement("button");
    trigger.textContent = "open";
    document.body.appendChild(trigger);
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    const { rerender } = render(<GameGuide open onClose={onClose} />);
    expect(document.body.style.overflow).toBe("hidden");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();

    rerender(<GameGuide open={false} onClose={onClose} />);
    expect(document.body.style.overflow).toBe("");
    expect(document.activeElement).toBe(trigger);

    document.body.removeChild(trigger);
  });
});

describe("game guide variants", () => {
  const custom = {
    title: "How to play Roulette",
    eyebrow: "Roulette",
    howToPlay: [
      "Pick a number or outside bet, then spin.",
      "The server draws one number and settles the round.",
    ],
    rules: ["Zero loses outside bets.", "18+ only."],
    footer: <p data-testid="custom-footer">Check the committed seed.</p>,
  };

  it("renders a game-specific title, eyebrow, steps, rules and footer", () => {
    render(<GameGuide open onClose={() => {}} {...custom} />);
    expect(screen.getByRole("dialog", { name: /how to play roulette/i })).toBeTruthy();
    expect(screen.getByText("Roulette")).toBeTruthy();
    const steps = screen.getByTestId("guide-how-to-play");
    expect(steps.textContent).toMatch(/pick a number or outside bet/i);
    expect(steps.querySelectorAll("li")).toHaveLength(2);
    const rules = screen.getByTestId("guide-rules");
    expect(rules.textContent).toMatch(/zero loses outside bets/i);
    expect(rules.querySelectorAll("li")).toHaveLength(2);
    expect(screen.getByTestId("custom-footer").textContent).toMatch(/committed seed/i);
    cleanup();
  });

  it("omits the footer when null is passed", () => {
    render(<GameGuide open onClose={() => {}} {...custom} footer={null} />);
    expect(screen.queryByTestId("custom-footer")).toBeNull();
    expect(screen.queryByText(/need the math/i)).toBeNull();
    cleanup();
  });

  it("keeps the original crash copy when no props are supplied", () => {
    render(<GameGuide open onClose={() => {}} />);
    const steps = screen.getByTestId("guide-how-to-play").textContent ?? "";
    expect(steps).toContain("Set your stake, then place it while the round is waiting.");
    expect(steps).toContain("Watch the multiplier climb. Cash out before the plane flies away.");
    expect(steps).toContain(
      "Your payout is the stake multiplied by the multiplier at cash-out, settled by the server.",
    );
    const rules = screen.getByTestId("guide-rules").textContent ?? "";
    expect(rules).toContain(
      "The house edge is 1%. Outcomes are random and cannot be influenced by the device.",
    );
    expect(rules).toContain(
      "Play responsibly: limits, cooling-off and self-exclusion are under Play Responsibly. 18+ only.",
    );
    expect(screen.getByText(/Need the math\? Open/)).toBeTruthy();
    cleanup();
  });

  it("closes on Escape, restores focus and unlocks scroll with custom copy", () => {
    const onClose = vi.fn();
    const trigger = document.createElement("button");
    trigger.textContent = "open rules";
    document.body.appendChild(trigger);
    trigger.focus();

    const { rerender } = render(<GameGuide open onClose={onClose} {...custom} />);
    expect(document.body.style.overflow).toBe("hidden");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();

    rerender(<GameGuide open={false} onClose={onClose} {...custom} />);
    expect(document.body.style.overflow).toBe("");
    expect(document.activeElement).toBe(trigger);

    document.body.removeChild(trigger);
  });
});

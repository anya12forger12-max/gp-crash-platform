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

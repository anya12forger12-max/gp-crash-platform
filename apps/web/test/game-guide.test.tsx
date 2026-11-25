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
});

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { GameTile } from "../src/components/visual-system.js";

afterEach(() => cleanup());

describe("AAA game card", () => {
  it("exposes a real play action and a persisted favorite toggle", () => {
    const onClick = vi.fn();
    const onFavoriteToggle = vi.fn();
    const { container } = render(
      <GameTile code="poker" name="Poker" enabled onClick={onClick} favorite={false} onFavoriteToggle={onFavoriteToggle} />,
    );

    const card = container.querySelector(".game-tile");
    expect(card?.getAttribute("data-scene")).toBe("lounge");
    fireEvent.click(screen.getByRole("button", { name: "Play Poker" }));
    fireEvent.click(screen.getByRole("button", { name: "Add Poker to favorites" }));
    expect(onClick).toHaveBeenCalledOnce();
    expect(onFavoriteToggle).toHaveBeenCalledOnce();
  });

  it("reflects a saved favorite with aria-pressed", () => {
    render(
      <GameTile code="crash" name="Crash" enabled onClick={() => {}} favorite onFavoriteToggle={() => {}} />,
    );
    expect(screen.getByRole("button", { name: "Remove Crash from favorites" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("disables unavailable games and marks route transitions busy", () => {
    const onClick = vi.fn();
    const { rerender, container } = render(
      <GameTile code="slot" name="Slot" enabled={false} onClick={onClick} />,
    );
    expect((screen.getByRole("button", { name: "Play Slot" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Coming soon")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /favorites/ })).toBeNull();

    rerender(<GameTile code="slot" name="Slot" enabled onClick={onClick} busy />);
    expect(container.querySelector(".game-tile")?.getAttribute("aria-busy")).toBe("true");
    expect((screen.getByRole("button", { name: "Play Slot" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Play Slot" }));
    expect(onClick).not.toHaveBeenCalled();
  });
});

// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  AmountInput,
  Button,
  Card,
  Dialog,
  DropdownMenu,
  EmptyState,
  ErrorState,
  GameHud,
  Icon,
  Input,
  LineChart,
  LoadingState,
  Tabs,
  Toast,
  Breadcrumbs,
  type NotificationData,
} from "@gp/ui";

afterEach(() => cleanup());

describe("NEON-2077 buttons", () => {
  it("uses the shared token-driven button skin and variant", () => {
    render(<Button variant="cinematic">Enter the arena</Button>);
    const button = screen.getByRole("button", { name: /enter the arena/i });
    expect(button.className).toContain("ds-button");
    expect(button.className).toContain("ds-button--cinematic");
    expect(button.getAttribute("data-interactive")).toBe("button");
  });

  it("exposes loading and transient feedback without changing the action", () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <Button loading onClick={onClick}>Spin</Button>,
    );
    const button = screen.getByRole("button", { name: /spin/i });
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");

    rerender(<Button feedback="success" onClick={onClick}>Spun</Button>);
    const settled = screen.getByRole("button", { name: /spun/i });
    expect(settled.getAttribute("data-state")).toBe("success");
    fireEvent.click(settled);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("renders icon-only buttons with an accessible name", () => {
    render(<Button iconOnly leftIcon="close" aria-label="Close" />);
    expect(screen.getByRole("button", { name: /close/i }).className).toContain("ds-button--icon");
  });
});

describe("NEON-2077 surfaces and forms", () => {
  it("applies card variants and marks interactive cards", () => {
    render(<Card variant="holographic" interactive>Hologram</Card>);
    const card = screen.getByText("Hologram");
    expect(card.className).toContain("ds-card");
    expect(card.className).toContain("ds-card--holographic");
    expect(card.getAttribute("data-interactive")).toBe("card");
  });

  it("associates labels, help text and errors with an input", () => {
    render(<Input label="Email" hint="We never share it" error="Required" />);
    const input = screen.getByLabelText("Email");
    expect(input.className).toContain("ds-control");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Required");
  });

  it("keeps amount editing decimal-safe to eight places", () => {
    const onChange = vi.fn();
    render(<AmountInput value="1.25" onChange={onChange} min="0.5" max="10" />);
    const input = screen.getByLabelText("Bet amount");
    fireEvent.change(input, { target: { value: "1.123456789" } });
    expect(onChange).toHaveBeenCalledWith("1.12345678");

    fireEvent.click(screen.getByRole("button", { name: /increase amount/i }));
    expect(onChange).toHaveBeenCalledWith("2.5");
  });
});

describe("NEON-2077 overlays and menus", () => {
  it("traps focus, closes on Escape and restores focus", () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <Button onClick={() => setOpen(true)}>Open dialog</Button>
          <Dialog open={open} onClose={() => setOpen(false)} title="Confirm">
            <Input label="Note" />
          </Dialog>
        </>
      );
    }
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: /open dialog/i });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole("dialog", { name: /confirm/i });
    expect(dialog.className).toContain("ds-dialog");
    expect(screen.getByLabelText("Note")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("supports keyboard navigation in a dropdown menu", () => {
    const select = vi.fn();
    render(<DropdownMenu label="Actions" items={[{ id: "a", label: "Copy" , onSelect: select }, { id: "b", label: "Share" }]} />);
    const trigger = screen.getByRole("button", { name: /actions/i });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });

    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: /copy/i }));
    expect(select).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("moves focus across tabs with arrow keys", () => {
    const onChange = vi.fn();
    render(
      <Tabs
        tabs={[{ id: "all", label: "All" }, { id: "mine", label: "Mine" }]}
        active="all"
        onChange={onChange}
      />,
    );
    const first = screen.getByRole("tab", { name: /all/i });
    expect(first.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(onChange).toHaveBeenCalledWith("mine");
  });
});

describe("NEON-2077 feedback and data views", () => {
  it("uses alert semantics for security notices and status for ordinary notices", () => {
    const base: NotificationData = { id: "1", tone: "security", title: "New sign-in" };
    const { rerender } = render(<Toast notification={base} />);
    expect(screen.getByRole("alert").textContent).toContain("New sign-in");
    rerender(<Toast notification={{ ...base, tone: "achievement" }} />);
    expect(screen.getByRole("status").textContent).toContain("New sign-in");
  });

  it("calls only the supplied notification action", () => {
    const action = vi.fn();
    render(
      <Toast
        notification={{ id: "1", tone: "information", title: "Deposit", action: { label: "View", onClick: action } }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /view/i }));
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("renders loading, empty and error states with roles and retry", () => {
    const retry = vi.fn();
    const { rerender } = render(<LoadingState label="Loading wallet" />);
    expect(screen.getByRole("status").textContent).toContain("Loading wallet");

    rerender(<EmptyState title="No bets yet" message="Place your first bet" />);
    expect(screen.getByText("No bets yet")).toBeTruthy();

    rerender(<ErrorState message="Gateway unavailable" onRetry={retry} />);
    expect(screen.getByRole("alert").textContent).toContain("Gateway unavailable");
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("labels charts and reports missing data honestly", () => {
    const { rerender } = render(<LineChart points={[]} label="Bets per minute" />);
    expect(screen.getByRole("img", { name: /bets per minute: no data/i })).toBeTruthy();

    rerender(<LineChart points={[1, 2, 3]} label="Bets per minute" />);
    expect(screen.getByRole("img", { name: /bets per minute/i })).toBeTruthy();
  });
});

describe("NEON-2077 navigation and game shell", () => {
  it("marks the last breadcrumb as the current page", () => {
    render(<Breadcrumbs items={[{ label: "Home" }, { label: "Wallet" }]} />);
    expect(screen.getByRole("navigation", { name: /breadcrumb/i })).toBeTruthy();
    expect(screen.getByText("Wallet").closest("[aria-current]")?.getAttribute("aria-current")).toBe("page");
  });

  it("keeps the game HUD presentational and reads status as text", () => {
    render(
      <GameHud
        title="Crash"
        status={{ state: "running", label: "Round live" }}
        balance="12.50000000"
        actions={<Button variant="success">Cash out</Button>}
      >
        <p>Round content</p>
      </GameHud>,
    );
    const hud = screen.getByRole("region", { name: /crash/i });
    expect(hud.className).toContain("ds-card--game");
    expect(screen.getByText(/round live/i)).toBeTruthy();
    expect(screen.getByText(/12\.50000000/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /cash out/i })).toBeTruthy();
  });

  it("renders icons as inline SVG with a single accessible contract", () => {
    const { container } = render(<Icon name="shield" title="Shield" />);
    expect(screen.getByRole("img", { name: /shield/i }).tagName.toLowerCase()).toBe("svg");
    expect(container.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 24 24");
  });
});

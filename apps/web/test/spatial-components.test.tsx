// @vitest-environment jsdom
import type { PropsWithChildren, HTMLAttributes } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Home, Plane } from "lucide-react";

import {
  FloatingNavigation,
  HolographicPanel,
  InteractiveGameCard,
  SpatialCard,
} from "../src/components/spatial/index.js";

vi.mock("framer-motion", () => {
  const MotionBox = ({ children, ...rest }: PropsWithChildren<Record<string, unknown>>) => (
    <div {...(rest as HTMLAttributes<HTMLDivElement>)}>{children}</div>
  );
  return { motion: { div: MotionBox }, useReducedMotion: () => false };
});

const items = [
  { to: "/", label: "Home", icon: Home },
  { to: "/crash", label: "Crash", icon: Plane },
] as const;

describe("spatial interface primitives", () => {
  beforeEach(() => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn(() => ({
        matches: true,
        media: "",
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      })),
    });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      width: 200,
      height: 100,
      top: 0,
      left: 0,
      right: 200,
      bottom: 100,
      toJSON: () => ({}),
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders a themed holographic surface", () => {
    render(
      <HolographicPanel tone="gold" depth="floating">
        Vault
      </HolographicPanel>,
    );
    const panel = screen.getByText("Vault");
    expect(panel.className).toContain("holo-panel--gold");
    expect(panel.className).toContain("holo-panel--floating");
  });

  it("writes pointer lighting to CSS variables without re-rendering", () => {
    render(
      <SpatialCard>
        <span>Stage</span>
      </SpatialCard>,
    );
    const card = screen.getByText("Stage").parentElement as HTMLElement;
    fireEvent(
      card,
      new MouseEvent("pointermove", { bubbles: true, clientX: 150, clientY: 25 }),
    );
    expect(card.style.getPropertyValue("--neo-px")).toBe("75.0%");
    expect(card.style.getPropertyValue("--neo-py")).toBe("25.0%");
    fireEvent.pointerLeave(card);
    expect(card.style.getPropertyValue("--neo-px")).toBe("50%");
  });

  it("marks the active floating destination and opens contextual actions", () => {
    render(
      <MemoryRouter initialEntries={["/crash"]}>
        <FloatingNavigation
          items={items}
          quickActions={[{ label: "VIP", to: "/vip", icon: Home }]}
          onMore={() => undefined}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: /crash/i }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(screen.getByRole("button", { name: /open quick actions/i }));
    expect(screen.getByRole("link", { name: /vip/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /all sections/i })).toBeTruthy();
  });

  it("keeps live and unreleased game cards honest", () => {
    render(
      <MemoryRouter>
        <InteractiveGameCard code="blackjack" title="Blackjack 2077" scene="blackjack" />
        <InteractiveGameCard code="baccarat" title="Baccarat" scene="baccarat" status="soon" />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: /play blackjack 2077/i }).getAttribute("href")).toBe(
      "/games/blackjack",
    );
    const comingSoon = screen.getByRole("button", { name: /coming soon/i }) as HTMLButtonElement;
    expect(comingSoon.disabled).toBe(true);
    expect(document.querySelector('[data-scene="baccarat"]')).toBeTruthy();
  });
});

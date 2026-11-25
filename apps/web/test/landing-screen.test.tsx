// @vitest-environment jsdom
import type { HTMLAttributes, PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import { LandingScreen } from "../src/features/landing/landing-screen.js";

// jsdom has no IntersectionObserver; the animation layer is not what this
// suite exercises, so render motion elements as plain containers.
vi.mock("framer-motion", () => {
  const MotionBox = ({
    children,
    initial: _initial,
    animate: _animate,
    exit: _exit,
    variants: _variants,
    whileInView: _whileInView,
    whileHover: _whileHover,
    viewport: _viewport,
    transition: _transition,
    ...rest
  }: PropsWithChildren<Record<string, unknown>>) => (
    <div {...(rest as HTMLAttributes<HTMLDivElement>)}>{children}</div>
  );
  return {
    motion: { div: MotionBox, article: MotionBox },
    AnimatePresence: ({ children }: PropsWithChildren) => <>{children}</>,
    useReducedMotion: () => false,
  };
});

function renderLanding() {
  return render(
    <MemoryRouter>
      <LandingScreen />
    </MemoryRouter>,
  );
}

describe("landing screen UX", () => {
  afterEach(cleanup);

  it("uses real entry points instead of demo dead ends", () => {
    renderLanding();
    expect(screen.getAllByRole("link", { name: /create account/i }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("link", { name: /explore crash/i }).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /play demo/i })).toBeNull();
  });

  it("distinguishes playable games from unreleased ones", () => {
    renderLanding();
    expect(screen.getAllByText("COMING SOON")).toHaveLength(2);
    expect(screen.getAllByRole("link", { name: /play blackjack 2077/i })).toHaveLength(1);
  });

  it("supports keyboard navigation and keeps legal destinations public", () => {
    renderLanding();
    expect(screen.getByRole("link", { name: /skip to content/i }).getAttribute("href")).toBe("#main");
    expect(screen.getByRole("link", { name: "Play responsibly" }).getAttribute("href")).toBe(
      "/legal/age-verification",
    );
  });
});

describe("cinematic landing experience", () => {
  afterEach(cleanup);

  it("opens with the exact cinematic headline, subtitle and both CTAs", () => {
    renderLanding();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("ENTER THE NEON EMPIRE");
    expect(screen.getByText(/a living city of light, luck and high stakes/i)).toBeTruthy();
    expect(screen.getByRole("link", { name: /enter the experience/i }).getAttribute("href")).toBe("/register");
    expect(screen.getByRole("link", { name: /explore casino/i }).getAttribute("href")).toBe("#games");
  });

  it("switches featured experiences with an accessible pressed state", () => {
    renderLanding();
    const skyline = screen.getByRole("button", { name: "The skyline" });
    const lounge = screen.getByRole("button", { name: "The lounge" });
    expect(skyline.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(lounge);
    expect(lounge.getAttribute("aria-pressed")).toBe("true");
    expect(skyline.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText("Behind the velvet rope")).toBeTruthy();
  });

  it("keeps atmosphere muted by default with no media element to autoplay", () => {
    renderLanding();
    const toggle = screen.getAllByRole("button", { name: /enable atmosphere/i })[0];
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");
    expect(document.querySelector("video")).toBeNull();
    expect(document.querySelector("audio")).toBeNull();
  });

  it("ships distinct original scenes rather than one repeated backdrop", () => {
    renderLanding();
    const scenes = new Set(
      [...document.querySelectorAll("[data-scene]")].map((node) => node.getAttribute("data-scene")),
    );
    expect(scenes.has("vegas")).toBe(true);
    expect(scenes.has("lobby")).toBe(true);
    expect(scenes.has("vip")).toBe(true);
    expect(scenes.has("slots")).toBe(true);
    expect(scenes.has("roulette")).toBe(true);
    expect(scenes.has("blackjack")).toBe(true);
    expect(scenes.has("poker")).toBe(true);
    expect(scenes.has("promotions")).toBe(true);
  });
});

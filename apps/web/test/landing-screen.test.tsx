// @vitest-environment jsdom
import type { HTMLAttributes, PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import { LandingScreen } from "../src/features/landing/landing-screen.js";

// jsdom has no IntersectionObserver; the animation layer is not what this
// suite exercises, so render motion elements as plain containers.
vi.mock("framer-motion", () => {
  const MotionBox = ({
    children,
    initial: _initial,
    animate: _animate,
    whileInView: _whileInView,
    whileHover: _whileHover,
    viewport: _viewport,
    transition: _transition,
    ...rest
  }: PropsWithChildren<Record<string, unknown>>) => (
    <div {...(rest as HTMLAttributes<HTMLDivElement>)}>{children}</div>
  );
  return { motion: { div: MotionBox, article: MotionBox }, useReducedMotion: () => false };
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

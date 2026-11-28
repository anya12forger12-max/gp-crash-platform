// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LandingScreen } from "../src/features/landing/landing-screen.js";

beforeEach(() => {
  // framer-motion's whileInView needs an observer; jsdom has none.
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderLanding() {
  return render(
    <MemoryRouter>
      <LandingScreen />
    </MemoryRouter>,
  );
}

describe("public landing", () => {
  it("uses the Aviator identity instead of the old casino/cyberpunk branding", () => {
    renderLanding();

    expect(screen.getByRole("link", { name: /aviator home/i })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("AVIATOR");

    const pageText = document.body.textContent ?? "";
    expect(pageText).not.toMatch(/neonvegas/i);
    expect(pageText).not.toMatch(/casino 2077/i);
    expect(pageText).not.toMatch(/cyberpunk/i);
    expect(pageText).not.toMatch(/las vegas/i);
    expect(pageText).not.toMatch(/night city/i);
    // The upstream NEON EMPIRE identity replaced the older casino branding;
    // the public landing must not ship either one.
    expect(pageText).not.toMatch(/neon empire/i);
    expect(document.querySelector("[data-brand-logo]")).toBeNull();
  });

  it("does not invent social proof, win rates or progress", () => {
    renderLanding();

    const pageText = document.body.textContent ?? "";
    expect(pageText).not.toMatch(/players online/i);
    expect(pageText).not.toMatch(/luck index/i);
    expect(pageText).not.toMatch(/active tables/i);
    expect(pageText).not.toMatch(/neon energy/i);
    expect(pageText).not.toMatch(/\b97\.4%/);
    expect(document.querySelector('[role="progressbar"]')).toBeNull();

    // The one counter that remains is labeled as a simulated demo value.
    expect(screen.getByText(/live demo jackpot/i)).toBeTruthy();
    expect(pageText).toMatch(/simulated counter/i);
  });

  it("keeps a toast's dismissal clock running across unrelated re-renders", () => {
    vi.useFakeTimers();
    try {
      const view = renderLanding();
      fireEvent.click(screen.getByRole("button", { name: /claim demo credits/i }));
      expect(screen.getByRole("status")).toBeTruthy();

      // The old inline onDismiss changed identity on every render, so this
      // cancelled the 2400 ms timer and re-armed it from zero.
      act(() => vi.advanceTimersByTime(1200));
      view.rerender(
        <MemoryRouter>
          <LandingScreen />
        </MemoryRouter>,
      );
      act(() => vi.advanceTimersByTime(1300));

      expect(screen.queryByRole("status")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("announces demo toast messages without intercepting the keyboard", () => {
    renderLanding();

    const claim = screen.getByRole("button", { name: /claim demo credits/i });
    claim.focus();
    fireEvent.click(claim);

    const toast = screen.getByRole("status");
    expect(toast.textContent).toMatch(/demo credits added\. simulated only/i);
    expect(document.activeElement).toBe(claim);
  });
});

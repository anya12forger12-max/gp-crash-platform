// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { environmentForPath, pageLabel, skeletonForPath } from "../src/app/environments.js";
import { BootSequence } from "../src/components/boot/boot-sequence.js";
import { NeoLoader, RouteSkeleton } from "../src/components/loading/loader.js";
import { RouteStage, TransitionEngine } from "../src/components/transition/transition-engine.js";
import { transitionAudio } from "../src/lib/audio.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.title = "";
  localStorage.clear();
  // The boot test below installs an own property to model a desktop machine.
  // Removing it restores jsdom's prototype value for every other test.
  delete (navigator as Navigator & { hardwareConcurrency?: number }).hardwareConcurrency;
});

describe("environment orchestration", () => {
  it("maps destinations to one environment and one matching skeleton", () => {
    expect(environmentForPath("/").id).toBe("dashboard");
    expect(environmentForPath("/crash").id).toBe("game");
    expect(environmentForPath("/games/roulette").id).toBe("game");
    expect(environmentForPath("/vip").id).toBe("vip");
    expect(environmentForPath("/login").preset).toBe("auth");

    expect(skeletonForPath("/")).toBe("dashboard");
    expect(skeletonForPath("/wallet/deposit/crypto")).toBe("wallet");
    expect(skeletonForPath("/leaderboard")).toBe("leaderboard");
    expect(skeletonForPath("/legal/terms")).toBe("generic");
  });

  it("applies the destination environment to the router stage without delaying content", () => {
    render(
      <MemoryRouter initialEntries={["/vip"]}>
        <TransitionEngine>
          <RouteStage>
            <p>VIP content</p>
          </RouteStage>
        </TransitionEngine>
      </MemoryRouter>,
    );

    expect(screen.getByText("VIP content")).toBeTruthy();
    expect(document.querySelector('[data-environment="vip"]')).toBeTruthy();
    expect(document.querySelector('[data-route="/vip"]')).toBeTruthy();
  });

  it("announces the destination and moves focus into the replacement content", async () => {
    function Go() {
      const navigate = useNavigate();
      return <button type="button" onClick={() => navigate("/vip")}>Go to VIP</button>;
    }

    render(
      <MemoryRouter initialEntries={["/"]}>
        <TransitionEngine>
          <RouteStage>
            <main id="main-content">
              <p>Command content</p>
              <Go />
            </main>
          </RouteStage>
        </TransitionEngine>
      </MemoryRouter>,
    );

    screen.getByText("Command content").focus();
    fireEvent.click(screen.getByRole("button", { name: /go to vip/i }));

    expect(await screen.findByText("VIP lounge ready")).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.id).toBe("main-content"));
  });
});

describe("route-specific page identity", () => {
  it("prefers human route titles over generic environment labels", () => {
    expect(pageLabel("/")).toBe("Home");
    expect(pageLabel("/vip")).toBe("VIP lounge");
    expect(pageLabel("/crash")).toBe("Crash");
    expect(pageLabel("/aviator")).toBe("Aviator Crash");
    expect(pageLabel("/games/aviator")).toBe("Aviator Crash");
    expect(pageLabel("/games/roulette")).toBe("Roulette");
    expect(pageLabel("/legal/terms")).toBe("Terms of service");
    expect(pageLabel("/history/abc123")).toBe("History");

    // "Vault" describes the environment; "Wallet" names the page.
    expect(pageLabel("/wallet")).toBe("Wallet");
    expect(pageLabel("/wallet")).not.toBe(environmentForPath("/wallet").label);
  });

  it("sets a route-specific document title on first render and after navigation", async () => {
    function Go() {
      const navigate = useNavigate();
      return <button type="button" onClick={() => navigate("/crash")}>Open crash</button>;
    }

    render(
      <MemoryRouter initialEntries={["/"]}>
        <TransitionEngine>
          <RouteStage>
            <main id="main-content">
              <Go />
            </main>
          </RouteStage>
        </TransitionEngine>
      </MemoryRouter>,
    );

    expect(document.title).toBe("Home | NeonVegas");
    fireEvent.click(screen.getByRole("button", { name: /open crash/i }));
    expect(await screen.findByText("Crash ready")).toBeTruthy();
    expect(document.title).toBe("Crash | NeonVegas");
  });

  it("keeps the VIP lounge announcement and tab title", () => {
    render(
      <MemoryRouter initialEntries={["/vip"]}>
        <TransitionEngine>
          <p>VIP content</p>
        </TransitionEngine>
      </MemoryRouter>,
    );

    expect(document.title).toBe("VIP lounge | NeonVegas");
  });
});

describe("loading experiences", () => {
  it("never invents a percentage for an indeterminate loader", () => {
    render(<NeoLoader variant="game" />);
    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByText(/%/)).toBeNull();
  });

  it("renders only caller-supplied measured progress", () => {
    render(<NeoLoader progress={42.6} />);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("43");
    expect(screen.getByText("43%")).toBeTruthy();
  });

  it("ignores invalid measured values", () => {
    render(<NeoLoader progress={Number.NaN} />);
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("uses a layout-aware skeleton for the destination", () => {
    render(<RouteSkeleton pathname="/wallet" />);
    expect(document.querySelector('[data-skeleton="wallet"]')).toBeTruthy();
    expect(document.querySelector('[aria-busy="true"]')).toBeTruthy();
  });
});

describe("muted transition audio", () => {
  it("creates no audio context while muted", () => {
    const AudioContextCtor = vi.fn();
    vi.stubGlobal("AudioContext", AudioContextCtor);
    transitionAudio.setEnabled(false);
    transitionAudio.play("navigate");
    expect(AudioContextCtor).not.toHaveBeenCalled();
  });
});

describe("optional boot sequence", () => {
  it("does not replay once the player has seen it", () => {
    localStorage.setItem("neo-boot-seen-v1", "1");
    render(<BootSequence />);
    expect(document.querySelector(".neo-boot")).toBeNull();
  });

  it("can be skipped and remembers the preference", async () => {
    // GitHub runners expose hardwareConcurrency=2, which intentionally disables
    // the optional boot sequence. The test is about Skip, not device detection,
    // so model a desktop here instead of depending on the runner's CPU count.
    Object.defineProperty(navigator, "hardwareConcurrency", { value: 8, configurable: true });
    render(<BootSequence />);
    const skip = await screen.findByRole("button", { name: /skip intro/i });
    fireEvent.click(skip);
    expect(localStorage.getItem("neo-boot-seen-v1")).toBe("1");
    expect(document.querySelector(".neo-boot")).toBeNull();
  });
});

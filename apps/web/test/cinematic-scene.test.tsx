// @vitest-environment jsdom
import { act, type HTMLAttributes, type PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import {
  CinematicScene,
  sceneForGame,
  sceneForPath,
} from "../src/components/cinematic/index.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ reduce: false }));
const observer = vi.hoisted(() => ({
  callbacks: [] as Array<(entries: Array<{ isIntersecting: boolean }>) => void>,
}));

vi.mock("framer-motion", () => {
  const MotionBox = ({
    children,
    initial: _initial,
    animate: _animate,
    exit: _exit,
    whileInView: _whileInView,
    viewport: _viewport,
    transition: _transition,
    ...rest
  }: PropsWithChildren<Record<string, unknown>>) => (
    <div {...(rest as HTMLAttributes<HTMLDivElement>)}>{children}</div>
  );
  return { motion: { div: MotionBox }, useReducedMotion: () => state.reduce };
});

let playSpy: ReturnType<typeof vi.spyOn>;
let pauseSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  state.reduce = false;
  observer.callbacks = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
        observer.callbacks.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
  playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("cinematic scene rendering", () => {
  it("ships the original animated plate and never invents a media file", () => {
    const { container } = render(<CinematicScene scene="slots" />);
    expect(container.querySelector("video")).toBeNull();
    expect(container.querySelector(".cine-art")).toBeTruthy();
    expect(container.querySelector("[data-scene]")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("keeps optional footage muted, plays inline and exposes labelled controls", () => {
    const { container } = render(
      <CinematicScene
        scene="roulette"
        sources={{ mp4: "/media/roulette.mp4" }}
        poster="/media/roulette.jpg"
        controls
        decorative={false}
      />,
    );
    const video = container.querySelector("video");
    expect(video).toBeTruthy();
    expect(video?.muted).toBe(true);
    expect(video?.hasAttribute("playsinline")).toBe(true);
    expect(video?.getAttribute("poster")).toBe("/media/roulette.jpg");
    expect(container.querySelector("[data-scene]")?.getAttribute("role")).toBe("img");

    expect(screen.getByRole("button", { name: "Replay scene" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Unmute scene" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Play scene" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("does not autoplay when the visitor prefers reduced motion", () => {
    state.reduce = true;
    render(<CinematicScene scene="vip" sources={{ webm: "/media/vip.webm" }} />);
    expect(playSpy).not.toHaveBeenCalled();
  });

  it("pauses footage when it scrolls off-screen", () => {
    render(<CinematicScene scene="crash" sources={{ mp4: "/media/crash.mp4" }} />);
    expect(playSpy).toHaveBeenCalled();
    act(() => {
      observer.callbacks[0]?.([{ isIntersecting: false }]);
    });
    expect(pauseSpy).toHaveBeenCalled();
  });

  it("never switches audio on without a user gesture", () => {
    const { container } = render(
      <CinematicScene scene="poker" sources={{ mp4: "/media/poker.mp4" }} />,
    );
    const video = container.querySelector("video");
    expect(video?.muted).toBe(true);
    expect(video?.hasAttribute("autoplay")).toBe(false);
  });
});

describe("scene routing helpers", () => {
  it("maps game codes to matching scenes", () => {
    expect(sceneForGame("aviator")).toBe("crash");
    expect(sceneForGame("slot_777")).toBe("slots");
    expect(sceneForGame("roulette-pro")).toBe("roulette");
    expect(sceneForGame("blackjack")).toBe("blackjack");
    expect(sceneForGame("texas-poker")).toBe("poker");
    expect(sceneForGame("mystery")).toBe("lobby");
  });

  it("maps authenticated routes to their own atmosphere", () => {
    expect(sceneForPath("/crash")).toBe("crash");
    expect(sceneForPath("/games/slot")).toBe("slots");
    expect(sceneForPath("/roulette")).toBe("roulette");
    expect(sceneForPath("/blackjack")).toBe("blackjack");
    expect(sceneForPath("/poker")).toBe("poker");
    expect(sceneForPath("/vip")).toBe("vip");
    expect(sceneForPath("/wallet")).toBe("lobby");
  });
});

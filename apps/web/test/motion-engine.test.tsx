import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { EnhancedCursor, MotionProvider, MotionPreferencesContext, ParallaxScene, ParallaxLayer, MotionFeedback } from "../src/motion/index.js";
import { MotionSettings } from "../src/features/settings/theme-settings.js";
import { pageVariants, staticVariants } from "../src/motion/tokens.js";
import type { MotionPreferences } from "../src/motion/preferences.js";

function installMatchMedia(answers: Record<string, boolean>) {
  const original = window.matchMedia;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: answers[query] ?? false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
  return () => {
    Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: original });
  };
}

/** MatchMedia stub that can actually drive change listeners. */
function installReactiveMatchMedia(initial: Record<string, boolean>) {
  const original = window.matchMedia;
  const answers = { ...initial };
  const listeners = new Map<string, Set<() => void>>();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      get matches() { return answers[query] ?? false; },
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: (_event: string, listener: () => void) => {
        const set = listeners.get(query) ?? new Set<() => void>();
        set.add(listener);
        listeners.set(query, set);
      },
      removeEventListener: (_event: string, listener: () => void) => {
        listeners.get(query)?.delete(listener);
      },
      dispatchEvent: () => false,
    }),
  });
  return {
    set(query: string, matches: boolean) {
      answers[query] = matches;
      act(() => {
        for (const listener of listeners.get(query) ?? []) listener();
      });
    },
    restore() {
      Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: original });
    },
  };
}

const desktop = {
  "(pointer: fine)": true,
  "(prefers-reduced-motion: reduce)": false,
};

function withPreferences(value: Partial<MotionPreferences>, children: ReactNode) {
  const prefs: MotionPreferences = {
    reduced: false,
    systemReduced: false,
    ambient: true,
    cursor: false,
    finePointer: true,
    quality: "full",
    setAmbient: () => undefined,
    setCursor: () => undefined,
    ...value,
  };
  return <MotionPreferencesContext.Provider value={prefs}>{children}</MotionPreferencesContext.Provider>;
}

beforeEach(() => {
  window.localStorage.clear();
  delete document.documentElement.dataset.cursor;
});

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.cursor;
});

describe("central motion vocabulary", () => {
  it("keeps every reduced-motion state visible and instantaneous", () => {
    const reduced = staticVariants(pageVariants);
    for (const state of Object.keys(pageVariants)) {
      expect(reduced[state]).toMatchObject({ opacity: 1, transition: { duration: 0 } });
      expect(reduced[state]).not.toHaveProperty("y");
    }
    expect(pageVariants.hidden.y).toBeGreaterThan(0);
  });
});

describe("motion preferences", () => {
  it("persists opt-in switches and lets ambient motion turn off all choreography", () => {
    const restore = installMatchMedia(desktop);
    render(
      <MotionProvider>
        <MotionSettings />
      </MotionProvider>,
    );

    fireEvent.click(screen.getByRole("switch", { name: "Halo cursor" }));
    expect(screen.getByRole("switch", { name: "Halo cursor" }).getAttribute("aria-checked")).toBe("true");

    fireEvent.click(screen.getByRole("switch", { name: "Ambient motion" }));
    expect(screen.getByText(/Motion is paused/)).toBeTruthy();
    expect(window.localStorage.getItem("gp.motion.v1")).toContain('"ambient":false');
    expect(window.localStorage.getItem("gp.motion.v1")).toContain('"cursor":true');
    restore();
  });

  it("reacts when the OS reduced-motion preference changes while mounted", () => {
    const media = installReactiveMatchMedia(desktop);
    render(
      <MotionProvider>
        <MotionSettings />
      </MotionProvider>,
    );

    expect(screen.getByText(/Rendering quality:/)).toBeTruthy();
    media.set("(prefers-reduced-motion: reduce)", true);
    expect(screen.getByText(/disabled by your device/)).toBeTruthy();
    expect(screen.getByText(/Motion is paused/)).toBeTruthy();
    media.restore();
  });

  it("never mounts the halo cursor until the player opts in on a fine pointer", () => {
    const restore = installMatchMedia(desktop);
    const first = render(
      <MotionProvider>
        <EnhancedCursor />
      </MotionProvider>,
    );
    expect(first.container.querySelector(".motion-cursor")).toBeNull();
    expect(document.documentElement.dataset.cursor).toBeUndefined();
    first.unmount();

    window.localStorage.setItem("gp.motion.v1", JSON.stringify({ cursor: true, ambient: true }));
    const second = render(
      <MotionProvider>
        <button type="button" data-cursor="play">Play</button>
        <EnhancedCursor />
      </MotionProvider>,
    );
    expect(document.documentElement.dataset.cursor).toBe("enhanced");
    fireEvent(screen.getByRole("button", { name: "Play" }), new MouseEvent("pointerover", { bubbles: true }));
    expect(second.container.querySelector(".motion-cursor__label")?.textContent).toBe("play");
    second.unmount();
    expect(document.documentElement.dataset.cursor).toBeUndefined();
    restore();
  });

  it("does not render the cursor at all when reduced motion is active", () => {
    const { container } = render(withPreferences({ cursor: true, reduced: true }, <EnhancedCursor />));
    expect(container.querySelector(".motion-cursor")).toBeNull();
    expect(document.documentElement.dataset.cursor).toBeUndefined();
  });
});

describe("spatial motion lifecycle", () => {
  it("registers one passive listener set per scene and removes it on unmount", () => {
    const restore = installMatchMedia(desktop);
    const added: string[] = [];
    const removed: string[] = [];
    const add = window.addEventListener.bind(window);
    const remove = window.removeEventListener.bind(window);
    window.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      added.push(type);
      add(type, listener, options);
    }) as typeof window.addEventListener;
    window.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
      removed.push(type);
      remove(type, listener, options);
    }) as typeof window.removeEventListener;

    const view = render(
      <MotionProvider>
        <ParallaxScene>
          <ParallaxLayer depth={0.4} />
          <ParallaxLayer depth={0.6} scrollDepth={0.02} />
        </ParallaxScene>
      </MotionProvider>,
    );
    expect(added.filter((type) => type === "pointermove")).toHaveLength(1);
    expect(added.filter((type) => type === "scroll")).toHaveLength(1);
    view.unmount();
    expect(removed).toContain("pointermove");
    expect(removed).toContain("scroll");

    window.addEventListener = add;
    window.removeEventListener = remove;
    restore();
  });

  it("does not attach spatial listeners on touch or reduced-motion devices", () => {
    const restore = installMatchMedia({ "(pointer: fine)": false, "(prefers-reduced-motion: reduce)": true });
    const added: string[] = [];
    const add = window.addEventListener.bind(window);
    window.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      added.push(type);
      add(type, listener, options);
    }) as typeof window.addEventListener;

    const view = render(
      <MotionProvider>
        <ParallaxScene><ParallaxLayer /></ParallaxScene>
      </MotionProvider>,
    );
    expect(added).not.toContain("pointermove");
    view.unmount();
    window.addEventListener = add;
    restore();
  });
});

describe("state-driven feedback", () => {
  it("unmounts immediately when the underlying state clears", () => {
    // Game screens use a conditional around MotionFeedback: an exit animation
    // would keep a settled result on screen after the server clears it.
    const Result = ({ state }: { state?: string }) =>
      state ? <MotionFeedback state={state}>Settled</MotionFeedback> : null;
    const view = render(<Result state="won" />);
    expect(screen.getByText("Settled")).toBeTruthy();
    act(() => view.rerender(<Result />));
    expect(screen.queryByText("Settled")).toBeNull();
  });
});

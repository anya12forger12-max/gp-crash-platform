// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { sceneForGame, sceneForPath } from "../src/lib/environment/environments.js";
import { useEnvironment } from "../src/lib/environment/use-environment.js";
import { getPersonalizationEngine } from "../src/lib/personalization/personalization-engine.js";

beforeEach(() => {
  getPersonalizationEngine().resetPreferences();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.envScene;
});

describe("environment scene map", () => {
  it("gives every product area its own identity", () => {
    const expected: Record<string, string> = {
      "/": "skyline",
      "/command": "command",
      "/discover": "district",
      "/favorites": "district",
      "/poker": "lounge",
      "/games/poker": "lounge",
      "/blackjack": "cardroom",
      "/roulette": "arena",
      "/slot": "arcade",
      "/crash": "launch",
      "/vip": "penthouse",
      "/leaderboard": "tournament",
      "/referral": "social",
      "/wallet": "service",
      "/legal/privacy": "quiet",
    };
    Object.entries(expected).forEach(([path, id]) => {
      expect(sceneForPath(path).id, path).toBe(id);
    });
  });

  it("uses the longest matching prefix and ignores query/hash fragments", () => {
    expect(sceneForPath("/games/roulette?tab=table").id).toBe("arena");
    expect(sceneForPath("/history/abc#details").id).toBe("service");
  });

  it("never repeats artwork between game rooms", () => {
    const rooms = ["/crash", "/roulette", "/blackjack", "/poker", "/slot"];
    const art = rooms.map((path) => sceneForPath(path).artKey);
    expect(new Set(art).size).toBe(rooms.length);
  });

  it("maps game codes to the same room identity as their screen", () => {
    expect(sceneForGame("poker").id).toBe(sceneForPath("/poker").id);
    expect(sceneForGame("roulette").id).toBe(sceneForPath("/roulette").id);
    expect(sceneForGame("slots").id).toBe(sceneForPath("/slot").id);
  });
});

describe("useEnvironment", () => {
  it("publishes the scene identity and cleans up on unmount", () => {
    const { result, unmount } = renderHook(() => useEnvironment("/poker", false));
    expect(result.current.identity.id).toBe("lounge");
    expect(document.documentElement.dataset.envScene).toBe("lounge");
    expect(document.documentElement.dataset.envArt).toBe("poker");
    expect(document.documentElement.style.getPropertyValue("--env-accent")).toBe("var(--gold)");
    expect(document.documentElement.style.getPropertyValue("--env-user-accent")).toBe("var(--cyan)");
    expect(document.documentElement.dataset.envPaused).toBe("false");
    unmount();
    expect(document.documentElement.dataset.envScene).toBeUndefined();
    expect(document.documentElement.style.getPropertyValue("--env-accent")).toBe("");
  });

  it("honours saved motion and overlay state", () => {
    getPersonalizationEngine().updatePreference("reducedMotion", true);
    const { result } = renderHook(() => useEnvironment("/crash", true));
    expect(result.current.quality).toBe("off");
    expect(document.documentElement.dataset.envQuality).toBe("off");
    expect(document.documentElement.dataset.envPaused).toBe("true");
    expect(document.documentElement.style.getPropertyValue("--env-parallax")).toBe("0px");
  });

  it("reflects saved font size, contrast and atmosphere choices", () => {
    const engine = getPersonalizationEngine();
    engine.updatePreferences({ fontSize: "large", highContrast: true, backgroundAtmosphere: "minimal", accentColor: "gold" });
    renderHook(() => useEnvironment("/", false));
    expect(document.documentElement.dataset.envFont).toBe("large");
    expect(document.documentElement.dataset.envContrast).toBe("high");
    expect(document.documentElement.dataset.envAtmosphere).toBe("minimal");
    expect(document.documentElement.dataset.envAccent).toBe("gold");
    expect(document.documentElement.style.getPropertyValue("--env-user-accent")).toBe("var(--gold)");
    expect(Number(document.documentElement.style.getPropertyValue("--env-atmosphere-scale"))).toBeCloseTo(0.45);
  });
});

import { describe, it, expect } from "vitest";
import {
  COMMANDS,
  commandById,
  isRegisteredRoute,
  resolveCommand,
  sanitizeCommandInput,
  suggestCommands,
} from "../src/features/command/command-registry.js";

const REQUIRED: Array<[string, string]> = [
  ["Open game lobby", "/"],
  ["Show featured games", "/discover"],
  ["Open my profile", "/profile"],
  ["View rewards", "/rewards"],
  ["Open VIP lounge", "/vip"],
  ["Open wallet", "/wallet"],
  ["View promotions", "/promotions"],
  ["Open settings", "/settings"],
];

describe("command registry", () => {
  it("resolves every required phrase to a real registered route", () => {
    for (const [phrase, route] of REQUIRED) {
      const command = resolveCommand(phrase);
      expect(command, `no command for "${phrase}"`).not.toBeNull();
      expect(command?.route).toBe(route);
      expect(isRegisteredRoute(command?.route ?? "")).toBe(true);
    }
  });

  it("is case-insensitive and tolerant of whitespace and control characters", () => {
    expect(resolveCommand("  OPEN   WALLET\u0007  ")?.id).toBe("open-wallet");
    expect(sanitizeCommandInput("  ShOw   Rewards ")).toBe("show rewards");
  });

  it("resolves natural variants without executing arbitrary text", () => {
    expect(resolveCommand("lobby")?.id).toBe("open-lobby");
    expect(resolveCommand("my profile")?.id).toBe("open-profile");
    expect(resolveCommand("credits")?.id).toBe("open-wallet");
    expect(resolveCommand("https://evil.example/steal")).toBeNull();
    expect(resolveCommand("drop table users")).toBeNull();
    expect(resolveCommand("")).toBeNull();
  });

  it("suggests commands and supports arrow-key ordering", () => {
    const suggestions = suggestCommands("open");
    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions.length).toBeLessThanOrEqual(7);
    expect(suggestions.some((c) => c.id === "open-wallet")).toBe(true);
    expect(suggestCommands("zzzzzz")).toHaveLength(0);
  });

  it("never exposes a route that is not owned by a registered command", () => {
    expect(COMMANDS.every((c) => isRegisteredRoute(c.route))).toBe(true);
    expect(isRegisteredRoute("/admin")).toBe(false);
    expect(commandById("does-not-exist")).toBeNull();
  });
});

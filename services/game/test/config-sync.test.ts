import { describe, it, expect, beforeEach } from "vitest";
import { FakeGameRepository } from "./fake-repo.js";
import { ENGINE_CONFIG_KEYS, loadEngineConfig, reconcileEngineConfigFromAdmin, syncEngineConfig } from "../src/config-sync.js";
import type { RoundEngineConfig } from "../src/engine.js";

/** Records what the engine was told, standing in for CrashRoundEngine.updateConfig. */
function fakeEngine() {
  const applied: RoundEngineConfig[] = [];
  return { applied, updateConfig: (cfg: RoundEngineConfig) => { applied.push(cfg); } };
}

describe("game config sync", () => {
  let repo: FakeGameRepository;

  beforeEach(() => {
    repo = new FakeGameRepository();
  });

  it("mirrors an admin config change into the engine (regression: change was discarded)", async () => {
    // the admin service writes admin.platform_config and publishes the value; the
    // engine reads this service's own platform_config, so the value has to be
    // mirrored before the engine config is re-derived.
    await repo.setConfig("house_edge", 0.01);
    const engine = fakeEngine();
    await syncEngineConfig(repo, engine, { key: "house_edge", value: 0.05 });

    expect(await repo.getConfig("house_edge")).toBe(0.05);
    expect(engine.applied).toHaveLength(1);
    expect(engine.applied[0]!.houseEdge).toBe(0.05);
  });

  it("propagates every engine-affecting key", async () => {
    const cases: Array<[string, unknown, (c: RoundEngineConfig) => unknown]> = [
      ["min_bet", 5, (c) => c.minBet],
      ["max_bet", 500, (c) => c.maxBet],
      ["max_payout", 250, (c) => c.maxPayout],
      ["house_edge", 0.03, (c) => c.houseEdge],
      ["betting_window_ms", 8000, (c) => c.bettingWindowMs],
      ["tick_interval_ms", 250, (c) => c.tickIntervalMs],
    ];
    for (const [key, value, read] of cases) {
      const engine = fakeEngine();
      const applied = await syncEngineConfig(repo, engine, { key, value });
      expect(applied, `${key} should be applied`).toBe(true);
      expect(await repo.getConfig(key)).toEqual(value);
      expect(String(read(engine.applied[0]!))).toBe(String(value));
    }
    expect(cases.map(([k]) => k).sort()).toEqual([...ENGINE_CONFIG_KEYS].sort());
  });

  it("ignores keys the engine does not read", async () => {
    const engine = fakeEngine();
    expect(await syncEngineConfig(repo, engine, { key: "ad_banner_slot", value: "x" })).toBe(false);
    expect(await syncEngineConfig(repo, engine, {})).toBe(false);
    expect(await syncEngineConfig(repo, engine, { key: 42, value: "x" })).toBe(false);
    expect(engine.applied).toHaveLength(0);
  });

  it("is idempotent under at-least-once redelivery", async () => {
    const engine = fakeEngine();
    const event = { key: "max_bet", value: 750 };
    await syncEngineConfig(repo, engine, event);
    await syncEngineConfig(repo, engine, event);
    await syncEngineConfig(repo, engine, event);
    expect(await repo.getConfig("max_bet")).toBe(750);
    expect(engine.applied).toHaveLength(3);
    // money is a canonical 8dp string in this codebase, not a JS number
    expect(engine.applied.every((c) => c.maxBet === "750")).toBe(true);
  });

  it("propagates a persistence failure so the bus can retry instead of losing the change", async () => {
    const engine = fakeEngine();
    const boom = new Error("platform_config write failed");
    const failing = {
      getGameByCode: (code: string) => repo.getGameByCode(code),
      getConfig: (key: string) => repo.getConfig(key),
      setConfig: async () => { throw boom; },
    };
    await expect(syncEngineConfig(failing, engine, { key: "house_edge", value: 0.05 })).rejects.toThrow(boom);
    expect(engine.applied).toHaveLength(0);
  });

  it("derives engine config from the local table with documented defaults", async () => {
    const cfg = await loadEngineConfig(repo);
    expect(cfg.gameCode).toBe("crash");
    expect(cfg.minBet).toBe("1");
    expect(cfg.maxBet).toBe("1000000");
    expect(cfg.houseEdge).toBe(0.01);
    expect(cfg.bettingWindowMs).toBe(5000);
    expect(cfg.tickIntervalMs).toBe(100);

    await repo.setConfig("min_bet", 25);
    expect((await loadEngineConfig(repo)).minBet).toBe("25");
  });

  it("refuses to derive a config when the game is disabled", async () => {
    repo.games = repo.games.map((g) => ({ ...g, enabled: false }));
    await expect(loadEngineConfig(repo)).rejects.toThrow(/missing or disabled/);
  });

  it("reconciles the local mirror from authoritative admin values at startup", async () => {
    // A superadmin changed house_edge while the game process was down. There is
    // no live config.updated event to replay, so startup must read admin.
    await repo.setConfig("house_edge", 0.01);
    repo.adminConfig.set("house_edge", 0.05);
    repo.adminConfig.set("max_bet", 750);
    repo.adminConfig.set("ad_banner_slot", "ignored");

    expect(await reconcileEngineConfigFromAdmin(repo)).toBe(2);
    expect(await repo.getConfig("house_edge")).toBe(0.05);
    expect(await repo.getConfig("max_bet")).toBe(750);
    expect(await repo.getConfig("ad_banner_slot")).toBeNull();
    expect(await loadEngineConfig(repo)).toMatchObject({ houseEdge: 0.05, maxBet: "750" });
  });

  it("keeps local defaults for keys admin has never set", async () => {
    await repo.setConfig("min_bet", 25);
    expect(await reconcileEngineConfigFromAdmin(repo)).toBe(0);
    expect(await repo.getConfig("min_bet")).toBe(25);
  });
});

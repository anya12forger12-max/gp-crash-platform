import { toMoney } from "@gp/shared-types";
import type { RoundEngineConfig } from "./engine.js";

/** Config keys the crash engine reads. A change to any of these is applied live. */
export const ENGINE_CONFIG_KEYS = [
  "min_bet",
  "max_bet",
  "max_payout",
  "house_edge",
  "betting_window_ms",
  "tick_interval_ms",
] as const;

export type EngineConfigKey = (typeof ENGINE_CONFIG_KEYS)[number];

/** The slice of the game repository this module needs (keeps it unit-testable). */
export interface ConfigSource {
  getGameByCode(code: string): Promise<{ code: string; enabled: boolean } | null>;
  getConfig(key: string): Promise<unknown | null>;
  setConfig(key: string, value: unknown): Promise<void>;
  /** Copy the authoritative admin values into this service's mirror. Optional so
   * lightweight test doubles that only exercise event mirroring still compile. */
  mirrorAdminConfig?(keys: readonly string[]): Promise<number>;
}

/**
 * Reconcile the local mirror with admin before deriving engine config. An event
 * published while this process was down would otherwise be lost forever: the
 * mirror would keep yesterday's value and nothing would replay the change.
 */
export async function reconcileEngineConfigFromAdmin(repo: ConfigSource): Promise<number> {
  if (!repo.mirrorAdminConfig) return 0;
  return repo.mirrorAdminConfig(ENGINE_CONFIG_KEYS);
}

/**
 * Derive the engine config from this service's own `platform_config` table.
 * Missing keys fall back to the same defaults the engine ships with.
 */
export async function loadEngineConfig(repo: ConfigSource): Promise<RoundEngineConfig> {
  const [game, minBet, maxBet, maxPayout, houseEdge, bettingWindowMs, tickIntervalMs] = await Promise.all([
    repo.getGameByCode("crash"),
    repo.getConfig("min_bet"),
    repo.getConfig("max_bet"),
    repo.getConfig("max_payout"),
    repo.getConfig("house_edge"),
    repo.getConfig("betting_window_ms"),
    repo.getConfig("tick_interval_ms"),
  ]);
  if (!game || !game.enabled) throw new Error("crash game missing or disabled in platform_config/games");
  return {
    gameCode: game.code,
    minBet: toMoney(String(minBet ?? "1")),
    maxBet: toMoney(String(maxBet ?? "1000000")),
    maxPayout: toMoney(String(maxPayout ?? "1000000")),
    houseEdge: Number(houseEdge ?? 0.01),
    bettingWindowMs: Number(bettingWindowMs ?? 5000),
    tickIntervalMs: Number(tickIntervalMs ?? 100),
    gapMs: 300,
  };
}

/**
 * Apply a `config.updated` event published by the admin service.
 *
 * The admin service owns the authoritative config and writes it to *its* schema
 * (`admin.platform_config`), while the engine derives its config from *this*
 * service's own `platform_config`. The event is the hand-off, so the incoming
 * value must be mirrored into the local table first — re-reading without doing so
 * returns the previous value and silently discards the change while still logging
 * a successful update. Mirroring is an idempotent upsert, so at-least-once
 * redelivery is safe.
 *
 * Throws on failure so the event bus retries (and finally dead-letters) rather
 * than losing the change; callers must await it.
 */
export async function syncEngineConfig(
  repo: ConfigSource,
  // structural, so the concrete CrashRoundEngine and a test double both satisfy it
  engine: { updateConfig(config: RoundEngineConfig): void },
  payload: { key?: unknown; value?: unknown },
): Promise<boolean> {
  const key = payload.key;
  if (typeof key !== "string" || !(ENGINE_CONFIG_KEYS as readonly string[]).includes(key)) {
    return false;
  }
  await repo.setConfig(key, payload.value);
  engine.updateConfig(await loadEngineConfig(repo));
  return true;
}

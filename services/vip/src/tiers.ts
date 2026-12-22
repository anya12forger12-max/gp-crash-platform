/**
 * Canonical VIP tier ladder, loaded from config/tiers.json.
 *
 * The JSON is also read by migrations/002_seed_tiers.cjs, so the seeded ladder
 * and the ladder the service validates against cannot drift apart.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

import type { TierRow } from "./vip.js";

const here = dirname(fileURLToPath(import.meta.url));

/** config/tiers.json, resolved relative to this module so it works from dist/ too. */
export const tiersConfigPath = join(here, "..", "config", "tiers.json");

const tierSchema = z.object({
  name: z.string().min(1).max(32),
  level: z.number().int().positive(),
  min_wager: z.string().regex(/^\d+(\.\d+)?$/, "min_wager must be a non-negative decimal"),
  rakeback_percent: z.string().regex(/^\d+(\.\d+)?$/),
  loyalty_coin_rate: z.string().regex(/^\d+(\.\d+)?$/),
});

const configSchema = z.object({ tiers: z.array(tierSchema).min(1) });

/**
 * Validate the ladder's own invariants.
 *
 * A bad ladder is worse than an empty one: `currentTier` walks levels in order
 * and returns the highest tier whose min_wager is reached, so a duplicated level
 * or a non-monotonic threshold silently mis-assigns every player.
 */
function assertCoherent(tiers: readonly z.infer<typeof tierSchema>[]): void {
  const sorted = [...tiers].sort((a, b) => a.level - b.level);

  const levels = new Set<number>();
  for (const t of sorted) {
    if (levels.has(t.level)) throw new Error(`vip tier ladder: duplicate level ${t.level}`);
    levels.add(t.level);
  }

  if (sorted[0]!.level !== 1) {
    throw new Error(`vip tier ladder: first level must be 1, got ${sorted[0]!.level}`);
  }

  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.level !== sorted[i - 1]!.level + 1) {
      throw new Error(
        `vip tier ladder: levels must be contiguous, ${sorted[i - 1]!.level} -> ${sorted[i]!.level}`,
      );
    }
    if (Number(sorted[i]!.min_wager) <= Number(sorted[i - 1]!.min_wager)) {
      throw new Error(
        `vip tier ladder: min_wager must strictly increase, ${sorted[i]!.name} ` +
          `(${sorted[i]!.min_wager}) <= ${sorted[i - 1]!.name} (${sorted[i - 1]!.min_wager})`,
      );
    }
  }

  // every player must be able to reach at least the base tier
  if (Number(sorted[0]!.min_wager) !== 0) {
    throw new Error(`vip tier ladder: base tier min_wager must be 0, got ${sorted[0]!.min_wager}`);
  }

  for (const t of sorted) {
    const rb = Number(t.rakeback_percent);
    if (rb < 0 || rb > 100) {
      throw new Error(`vip tier ladder: rakeback_percent for ${t.name} out of range: ${rb}`);
    }
  }
}

let cached: TierRow[] | null = null;

/** The configured ladder, ascending by level. */
export function defaultTiers(): TierRow[] {
  if (cached) return cached.map((t) => ({ ...t }));
  const raw = JSON.parse(readFileSync(tiersConfigPath, "utf8")) as unknown;
  const parsed = configSchema.parse(raw);
  assertCoherent(parsed.tiers);
  cached = parsed.tiers
    .map((t) => ({
      // 001 inserts serial ids in ascending level order, so id === level
      id: t.level,
      name: t.name,
      level: t.level,
      minWager: t.min_wager,
      rakebackPercent: t.rakeback_percent,
      loyaltyCoinRate: t.loyalty_coin_rate,
    }))
    .sort((a, b) => a.level - b.level);
  return cached.map((t) => ({ ...t }));
}

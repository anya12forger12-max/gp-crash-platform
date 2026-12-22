import {
  createMetricRegistry,
  moneyToScaledUnits,
  toDecimal,
  type MetricRegistry,
  type Money,
} from "@gp/shared-types";

/**
 * Game-service metrics backing the candidate RTP/latency alerts in
 * infra/prometheus/alerts.yml. Stake and payout are 8dp integer units so the
 * RTP ratio cannot be distorted by JS float arithmetic.
 */
export interface GameMetrics {
  readonly registry: MetricRegistry;
  round(status: string, game: string): void;
  stake(amount: Money, game: string): void;
  payout(amount: Money, game: string): void;
  tickLatencyMs(ms: number, game: string): void;
}

export function createGameMetrics(registry: MetricRegistry = createMetricRegistry()): GameMetrics {
  const rounds = registry.counter("gp_game_rounds_total", "Crash rounds by lifecycle status.");
  const stakes = registry.counter("gp_game_stake_scaled_total", "Accepted stakes in 8dp integer units.");
  const payouts = registry.counter("gp_game_payout_scaled_total", "Paid winnings in 8dp integer units.");
  const ticks = registry.histogram("gp_game_tick_emit_latency_ms", "Server tick emission latency in milliseconds.");

  return {
    registry,
    round(status, game): void {
      rounds.inc({ game, status });
    },
    stake(amount, game): void {
      if (toDecimal(amount).gt(0)) stakes.inc({ game }, moneyToScaledUnits(amount));
    },
    payout(amount, game): void {
      if (toDecimal(amount).gt(0)) payouts.inc({ game }, moneyToScaledUnits(amount));
    },
    tickLatencyMs(ms, game): void {
      ticks.observe({ game }, ms);
    },
  };
}

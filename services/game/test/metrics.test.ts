import { describe, expect, it } from "vitest";
import { createGameMetrics } from "../src/metrics.js";

describe("game metrics", () => {
  it("counts stakes and payouts in exact 8dp integer units", () => {
    const metrics = createGameMetrics();
    metrics.stake("100.5", "crash");
    metrics.stake("0.00000001", "crash");
    metrics.payout("0", "crash");
    metrics.payout("194.25", "crash");

    const text = metrics.registry.render();
    expect(text).toContain('gp_game_stake_scaled_total{game="crash"} 10050000001');
    expect(text).toContain('gp_game_payout_scaled_total{game="crash"} 19425000000');
  });

  it("records each lifecycle transition and tick latency", () => {
    const metrics = createGameMetrics();
    for (const status of ["waiting", "running", "crashed", "settled"]) metrics.round(status, "crash");
    metrics.tickLatencyMs(42, "crash");

    const text = metrics.registry.render();
    for (const status of ["waiting", "running", "crashed", "settled"]) {
      expect(text).toContain(`gp_game_rounds_total{game="crash",status="${status}"} 1`);
    }
    expect(text).toContain('gp_game_tick_emit_latency_ms_bucket{game="crash",le="50"} 1');
  });
});

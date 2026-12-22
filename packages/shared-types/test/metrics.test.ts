import { describe, expect, it } from "vitest";
import { createMetricRegistry, moneyToScaledUnits } from "../src/metrics.js";

describe("prometheus text registry", () => {
  it("renders counters, gauges and histograms with sorted labels", () => {
    const registry = createMetricRegistry();
    const rounds = registry.counter("gp_game_rounds_total", " rounds ");
    rounds.inc({ game: "crash", status: "settled" }, 2);
    rounds.inc({ status: "settled", game: "crash" });
    const sockets = registry.gauge("gp_realtime_active_sockets", "active sockets");
    sockets.set({ room: "game:crash", node: "a" }, 3);
    sockets.dec({ node: "a", room: "game:crash" });
    const latency = registry.histogram("gp_game_tick_emit_latency_ms", "tick latency", [10, 100]);
    latency.observe({ game: "crash" }, 5);
    latency.observe({ game: "crash" }, 50);

    const text = registry.render();
    expect(text).toContain('# HELP gp_game_rounds_total  rounds ');
    expect(text).toContain('gp_game_rounds_total{game="crash",status="settled"} 3');
    expect(text).toContain('gp_realtime_active_sockets{node="a",room="game:crash"} 2');
    expect(text).toContain('gp_game_tick_emit_latency_ms_bucket{game="crash",le="10"} 1');
    expect(text).toContain('gp_game_tick_emit_latency_ms_bucket{game="crash",le="+Inf"} 2');
    expect(text).toContain('gp_game_tick_emit_latency_ms_count{game="crash"} 2');
  });

  it("escapes label values and rejects invalid metric definitions", () => {
    const registry = createMetricRegistry();
    registry.counter("gp_test_total", "test").inc({ path: 'a"b\\c\nd' });
    expect(registry.render()).toContain('gp_test_total{path="a\\"b\\\\c\\nd"} 1');
    expect(() => registry.counter("bad name", "x")).toThrow(/invalid metric name/);
    expect(() => registry.histogram("bad_buckets", "x", [100, 10])).toThrow(/strictly increasing/);
    expect(() => registry.histogram("h", "x").observe({}, Number.NaN)).toThrow(/finite/);
  });

  it("converts decimal money to exact 8dp integer units", () => {
    expect(moneyToScaledUnits("0.00000001")).toBe("1");
    expect(moneyToScaledUnits("123.45678901")).toBe("12345678901");
  });
});

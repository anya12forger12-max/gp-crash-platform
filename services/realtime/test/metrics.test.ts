import { describe, expect, it } from "vitest";
import { createRealtimeMetrics } from "../src/metrics.js";

describe("realtime metrics", () => {
  it("counts handshakes and derives the active-socket gauge per node", () => {
    const metrics = createRealtimeMetrics("node-a");
    metrics.socketOpened();
    metrics.socketOpened();
    metrics.activeSockets("game:crash", 2);

    const text = metrics.registry.render();
    expect(text).toContain('gp_realtime_socket_opens_total{node="node-a"} 2');
    expect(text).toContain('gp_realtime_active_sockets{node="node-a",room="game:crash"} 2');
  });

  it("never reports a negative socket count", () => {
    const metrics = createRealtimeMetrics("node-a");
    metrics.activeSockets("game:crash", -1);
    expect(metrics.registry.render()).toContain('gp_realtime_active_sockets{node="node-a",room="game:crash"} 0');
  });
});

import { createMetricRegistry, type MetricRegistry } from "@gp/shared-types";

/** Metrics backing the candidate connection-surge alerts in infra/prometheus/alerts.yml. */
export interface RealtimeMetrics {
  readonly registry: MetricRegistry;
  readonly node: string;
  socketOpened(): void;
  activeSockets(room: string, value: number): void;
}

export function createRealtimeMetrics(
  node: string = process.env.HOSTNAME ?? "local",
  registry: MetricRegistry = createMetricRegistry(),
): RealtimeMetrics {
  const opens = registry.counter("gp_realtime_socket_opens_total", "Successful WebSocket handshakes.");
  const active = registry.gauge("gp_realtime_active_sockets", "Currently connected sockets by room and node.");

  return {
    registry,
    node,
    socketOpened(): void {
      opens.inc({ node });
    },
    activeSockets(room, value): void {
      active.set({ room, node }, Math.max(0, value));
    },
  };
}

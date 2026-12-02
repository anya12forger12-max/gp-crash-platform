import { describe, it, expect } from "vitest";
import {
  createProtocolBridge,
  type ProtocolFrame,
  type ProtocolSocket,
} from "../src/features/crash/protocol.js";

/** A socket stub that records envelopes and lets a test inject server frames. */
class StubProtocolSocket implements ProtocolSocket {
  readonly handlers = new Set<(frame: ProtocolFrame) => void>();
  readonly emitted: Array<{ event: string; payload: Record<string, unknown> }> = [];

  on(event: string, handler: (frame: ProtocolFrame) => void): void {
    if (event === "protocol") this.handlers.add(handler);
  }

  off(event: string, handler: (frame: ProtocolFrame) => void): void {
    if (event === "protocol") this.handlers.delete(handler);
  }

  emit(event: string, payload: Record<string, unknown>): void {
    this.emitted.push({ event, payload });
  }

  frame(value: ProtocolFrame): void {
    for (const handler of this.handlers) handler(value);
  }
}

describe("Aviator protocol bridge correlation", () => {
  it("only settles a request with its echoed reqId", async () => {
    const socket = new StubProtocolSocket();
    const bridge = createProtocolBridge(socket);
    // Any observed frame marks the dialect as available; the probe is not what
    // this test is about, so answer it immediately.
    socket.frame({ t: "snapshot", reqId: "probe", ok: true });

    const pending = bridge.request(
      "bet",
      { roundId: "round-1", amount: "10", idempotencyKey: "uuid-a" },
      { reqId: "uuid-a", timeoutMs: 80 },
    );
    // An unsolicited event-stream ack carries no reqId. It must not hand this
    // request another panel's betId, even though its name looks like a reply.
    socket.frame({ t: "bet_ok", betId: "someone-else" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(socket.emitted.at(-1)?.payload).toMatchObject({ t: "bet", reqId: "uuid-a" });

    socket.frame({ t: "bet_ok", reqId: "uuid-a", data: { betId: "mine" } });
    expect(await pending).toMatchObject({ ok: true, betId: "mine" });
    bridge.close();
  });

  it("times out instead of guessing when no correlated reply arrives", async () => {
    const socket = new StubProtocolSocket();
    const bridge = createProtocolBridge(socket);
    socket.frame({ t: "pong", reqId: "probe", ok: true });
    expect(await bridge.request("bet", { amount: "10" }, { reqId: "lost", timeoutMs: 20 })).toBeNull();
    bridge.close();
  });
});

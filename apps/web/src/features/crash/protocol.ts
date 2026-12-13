/**
 * Optional Aviator JSON-envelope bridge for the crash screen.
 *
 * The canonical Socket.io colon events remain the fallback. This bridge only
 * speaks when the connected gateway answers a `protocol` frame: it probes with
 * a harmless `snapshot` request, and every money action carries a reqId that is
 * also used as the canonical idempotency key. A lost reply therefore cannot
 * turn into a second bet -- the fallback is a replay, not a new wager.
 *
 * Lives under features/crash so the shared socket client keeps its canonical
 * contract untouched. Nothing here computes an outcome or a payout.
 */

export interface ProtocolFrame {
  t?: string;
  reqId?: string;
  data?: Record<string, unknown>;
  ok?: boolean;
  /** Some acknowledgements put result fields at the top level. */
  betId?: string;
  reason?: string;
  code?: string;
  message?: string;
  session?: unknown;
}

export interface ProtocolResult {
  ok: boolean;
  t?: string;
  betId?: string;
  reason?: string;
  code?: string;
  data: Record<string, unknown>;
  session?: unknown;
}

export interface ProtocolSocket {
  on(event: string, handler: (frame: ProtocolFrame) => void): unknown;
  off(event: string, handler: (frame: ProtocolFrame) => void): unknown;
  emit(event: string, payload: unknown, ack?: (reply: unknown) => void): unknown;
}

export interface ProtocolBridge {
  /** True once any protocol frame has been observed. */
  supported(): boolean;
  /** Probe once and remember the answer; used before choosing a transport. */
  ensureSupport(): Promise<boolean>;
  /** Returns null when unsupported or unanswered, so callers can fall back. */
  request(
    t: string,
    data: Record<string, unknown>,
    options?: { reqId?: string; expect?: readonly string[]; timeoutMs?: number },
  ): Promise<ProtocolResult | null>;
  close(): void;
}

export function asProtocolSocket(value: unknown): ProtocolSocket | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.on !== "function" ||
    typeof candidate.off !== "function" ||
    typeof candidate.emit !== "function"
  ) {
    return null;
  }
  return candidate as unknown as ProtocolSocket;
}

/** Frames that mean "accepted" when the gateway omits an explicit `ok`. */
const SUCCESS_TYPES = new Set([
  "snapshot",
  "pong",
  "auto_start",
  "auto_stop",
  "cancel_ok",
  "cashout_ok",
]);

export function protocolOutcome(frame: ProtocolFrame): ProtocolResult {
  const data =
    frame.data && typeof frame.data === "object"
      ? (frame.data as Record<string, unknown>)
      : {};
  const t = typeof frame.t === "string" ? frame.t : undefined;
  const text = (value: unknown): string | undefined =>
    typeof value === "string" && value.length > 0 ? value : undefined;
  // An explicit refusal wins over a success-looking frame name: a gateway may
  // answer `auto_start` with `ok: false`, and that must not be read as success.
  const ok =
    frame.ok !== false &&
    data.ok !== false &&
    (frame.ok === true ||
      data.ok === true ||
      (t !== undefined && (t.endsWith("_ok") || SUCCESS_TYPES.has(t))));
  return {
    ok,
    t,
    betId: text(data.betId) ?? text(frame.betId),
    reason: text(data.message) ?? text(data.reason) ?? text(frame.reason) ?? text(frame.message),
    code: text(data.code) ?? text(frame.code),
    data,
    session: data.session ?? frame.session,
  };
}

interface Pending {
  reqId: string;
  expect?: readonly string[];
  resolve: (result: ProtocolResult | null) => void;
  timer: ReturnType<typeof setTimeout>;
  /** Stable identity for replay dedupe; absent for the support probe. */
  cacheKey?: string;
}

/** Key includes the request body so two panels sharing a test key stay distinct. */
function requestKey(reqId: string, data: Record<string, unknown>): string {
  return `${reqId}|${JSON.stringify(data)}`;
}

export function createProtocolBridge(socket: ProtocolSocket | null): ProtocolBridge {
  let supported = false;
  let probePromise: Promise<boolean> | null = null;
  let sequence = 0;
  const pending = new Map<string, Pending>();
  const replay = new Map<string, ProtocolResult>();

  const settle = (reqId: string, frame: ProtocolFrame): void => {
    const entry = pending.get(reqId);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(reqId);
    const result = protocolOutcome(frame);
    if (entry.cacheKey) replay.set(entry.cacheKey, result);
    entry.resolve(result);
  };

  const onFrame = (frame: ProtocolFrame): void => {
    if (!frame || typeof frame !== "object") return;
    if (typeof frame.t === "string") supported = true;
    const reqId = typeof frame.reqId === "string" ? frame.reqId : undefined;
    if (reqId && pending.has(reqId)) {
      settle(reqId, frame);
      return;
    }
    // Frames without an echoed reqId are matched by their name. Only one
    // request per response type is ever pending from a given panel flow.
    for (const [id, entry] of pending) {
      if (!entry.expect || (typeof frame.t === "string" && entry.expect.includes(frame.t))) {
        settle(id, frame);
        return;
      }
    }
  };

  socket?.on("protocol", onFrame);

  const newReqId = (tag: string): string => {
    sequence += 1;
    return `${tag}-${Date.now().toString(36)}-${sequence.toString(36)}`;
  };

  const emit = (
    t: string,
    reqId: string,
    data: Record<string, unknown>,
    ack: (reply: unknown) => void,
  ): void => {
    socket?.emit("protocol", { t, reqId, ...data }, ack);
  };

  const probe = (timeoutMs = 600): Promise<boolean> => {
    if (!socket) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const reqId = newReqId("probe");
      let done = false;
      const finish = (value: boolean): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        pending.delete(reqId);
        if (value) supported = true;
        resolve(value);
      };
      const timer = setTimeout(() => finish(supported), timeoutMs);
      pending.set(reqId, { reqId, resolve: (result) => finish(result !== null), timer });
      try {
        emit("snapshot", reqId, {}, (reply) => {
          if (!pending.has(reqId)) return;
          settle(
            reqId,
            reply && typeof reply === "object"
              ? (reply as ProtocolFrame)
              : { t: "snapshot", ok: true, reqId },
          );
        });
      } catch {
        finish(false);
      }
    });
  };

  return {
    supported: () => supported,
    ensureSupport() {
      if (supported) return Promise.resolve(true);
      if (!probePromise) probePromise = probe();
      return probePromise;
    },
    request(t, data, options = {}) {
      if (!socket || !supported) return Promise.resolve(null);
      const reqId = options.reqId ?? newReqId(t);
      const cacheKey = requestKey(reqId, data);
      // A retry with the same idempotency key must not place a second bet when
      // the gateway already answered; return that answer instead of emitting.
      const cached = replay.get(cacheKey);
      if (cached) return Promise.resolve(cached);
      return new Promise<ProtocolResult | null>((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(reqId);
          resolve(null);
        }, options.timeoutMs ?? 1500);
        pending.set(reqId, { reqId, expect: options.expect, resolve, timer, cacheKey });
        try {
          emit(t, reqId, data, (reply) => {
            if (!pending.has(reqId)) return;
            settle(
              reqId,
              reply && typeof reply === "object"
                ? (reply as ProtocolFrame)
                : { t: `${t}_ack`, ok: true, reqId },
            );
          });
        } catch {
          clearTimeout(timer);
          pending.delete(reqId);
          resolve(null);
        }
      });
    },
    close() {
      for (const entry of pending.values()) clearTimeout(entry.timer);
      pending.clear();
      replay.clear();
      socket?.off("protocol", onFrame);
    },
  };
}

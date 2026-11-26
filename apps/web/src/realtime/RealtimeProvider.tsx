import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useDispatch, useSelector, useStore } from "react-redux";

import { connectRealtime, forgetOwnBets, realtimeConfig, type RealtimeConnection } from "./socket.js";
import { clearsOwnBets, decideRealtime } from "./lifecycle.js";
import type { AppDispatch, RootState } from "../app/store.js";

/**
 * Owns the socket for the app's lifetime.
 *
 * The socket must not be opened by a screen: it carries round state and the bet
 * feed, so it has to outlive navigation between the lobby and the crash screen,
 * and it has to close when the session ends or a second socket would be left
 * authenticated with a stale token. Mounted once, above the router.
 *
 * The open/close/reopen rule lives in `lifecycle.ts` so it is testable without a
 * DOM; this component is the thin effect that applies it.
 */
/**
 * The betting surface components are allowed to use.
 *
 * The provider owned the socket but exposed nothing, so the crash screen could not
 * emit -- and did not need to, because it fabricated its own results. This is that
 * missing link, and it is deliberately a *betting API* rather than the raw socket:
 * a screen should not have to know the transport, and every caller should get the
 * acknowledgement contract rather than reinventing it.
 *
 * Every method returns a promise rather than firing and forgetting, because a bet is
 * the one action in this app where "it probably worked" is not good enough: the
 * acknowledgement is what tells the UI whether the stake left the wallet.
 */
export type BetResult =
  | { ok: true; betId: string }
  | { ok: false; reason: string; code?: string };

/** Server-initiated outcomes a betting screen must render verbatim. */
export interface BetOutcomeHandlers {
  onCashedOut?: (p: { betId: string; payout: string; balance: string }) => void;
  onRejected?: (p: { reason: string; code?: string }) => void;
}

export interface RealtimeApi {
  connected: boolean;
  /**
   * Increments whenever the underlying socket is replaced. A screen that
   * attaches its own listeners can use this as an effect dependency; screens
   * should normally use `subscribeOutcomes`, which reattaches for them.
   */
  connectionId?: number;
  subscribeOutcomes?: (handlers: BetOutcomeHandlers) => () => void;
  placeBet(input: {
    roundId: string;
    amount: string;
    autoCashout?: string;
    idempotencyKey: string;
  }): Promise<BetResult>;
  cashout(betId: string): Promise<{ ok: boolean; reason?: string; payout?: string }>;
  cancel(betId: string): Promise<{ ok: boolean; reason?: string }>;
}

export const RealtimeContext = createContext<RealtimeApi | null>(null);

export function useBetting(): RealtimeApi {
  const api = useContext(RealtimeContext);
  if (!api) {
    throw new Error(
      "useBetting must be used inside <RealtimeProvider>. A screen that cannot reach the " +
        "socket must not guess at outcomes.",
    );
  }
  return api;
}

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const store = useStore<RootState>();
  const dispatch = useDispatch<AppDispatch>();
  const status = useSelector((s: RootState) => s.session.status);
  const accessToken = useSelector((s: RootState) => s.session.accessToken);
  const connRef = useRef<RealtimeConnection | null>(null);
  const tokenRef = useRef<string | null>(null);
  const [connectionId, setConnectionId] = useState(0);
  const outcomeHandlers = useRef(new Set<BetOutcomeHandlers>());
  const relayRef = useRef<{
    socket: RealtimeConnection["socket"];
    onCashed: (p: { betId: string; payout: string; balance: string }) => void;
    onRejected: (p: { reason: string; code?: string }) => void;
  } | null>(null);

  /**
   * The provider owns the socket, so it also owns the outcome listeners. The
   * crash screen used to grab `realtimeSocket()` once on mount: when the socket
   * was replaced (token refresh, reconnect, session switch), its handlers were
   * left on the old socket and cashes-outs/rejections were silently missed.
   */
  const detachOutcomeRelay = useCallback(() => {
    const relay = relayRef.current;
    if (!relay) return;
    relay.socket.off("bet:cashed_out", relay.onCashed);
    relay.socket.off("bet:rejected", relay.onRejected);
    relayRef.current = null;
  }, []);

  const attachOutcomeRelay = useCallback((conn: RealtimeConnection) => {
    detachOutcomeRelay();
    const onCashed = (p: { betId: string; payout: string; balance: string }) => {
      for (const handler of outcomeHandlers.current) handler.onCashedOut?.(p);
    };
    const onRejected = (p: { reason: string; code?: string }) => {
      for (const handler of outcomeHandlers.current) handler.onRejected?.(p);
    };
    conn.socket.on("bet:cashed_out", onCashed);
    conn.socket.on("bet:rejected", onRejected);
    relayRef.current = { socket: conn.socket, onCashed, onRejected };
  }, [detachOutcomeRelay]);

  useEffect(() => {
    const action = decideRealtime({
      status,
      accessToken,
      connected: connRef.current !== null,
      socketToken: tokenRef.current,
    });

    if (action.kind === "none") return;

    if (action.kind === "close" || action.kind === "reopen") {
      detachOutcomeRelay();
      connRef.current?.close();
      connRef.current = null;
      tokenRef.current = null;
    }

    if (clearsOwnBets(action)) forgetOwnBets();

    if (action.kind === "open" || action.kind === "reopen") {
      connRef.current = connectRealtime({
        url: realtimeConfig.url,
        getState: () => store.getState(),
        dispatch,
      });
      attachOutcomeRelay(connRef.current);
      tokenRef.current = accessToken;
      setConnectionId((id) => id + 1);
    }

    // `status`/`accessToken` are the inputs to the decision above; the effect
    // reruns exactly when the decision can change
  }, [status, accessToken, store, dispatch, attachOutcomeRelay, detachOutcomeRelay]);

  // close on unmount, independent of the effect's cleanup ordering
  useEffect(() => () => {
    detachOutcomeRelay();
    connRef.current?.close();
  }, [detachOutcomeRelay]);

  // mirrors the connection so the UI can refuse to offer a bet it cannot place. Poll
  // free: the effect below is the only thing that may open or close the socket.
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    const id = setInterval(() => setConnected(connRef.current?.connected() ?? false), 1000);
    return () => clearInterval(id);
  }, []);

  /**
   * Emit with an acknowledgement, as a promise.
   *
   * The timeout is not defensive decoration. A socket that is connected but wedged
   * never calls the ack, so without it a bet button would spin forever and the player
   * would reasonably assume their stake was placed. On timeout the answer is
   * explicitly "unknown", never "ok" -- claiming success would be a lie, and the
   * idempotency key is what makes a retry safe.
   */
  const emitWithAck = useCallback(
    /**
     * The budget is deliberately larger than every timeout the server can spend.
     *
     * Giving up early here produces the worst outcome available to a player with real
     * money: "nothing was confirmed" for a bet that actually went through, leaving them
     * unable to tell whether betting again is safe. So this must outlast the *sum* of the
     * server's worst case -- the responsible-gaming check, the game-service call, and on a
     * duplicate key the wait for the winner's bet row -- because a per-hop timeout that is
     * individually sensible can add up to an answer nobody is still listening for.
     *
     * Lowering a server timeout to make the sum fit would be worse, not better: giving up
     * on the game service mid-bet converts "the client is unsure" into "the server says it
     * failed" while the bet may still have completed.
     *
     * `scripts/latency-budget-check.sh` reads these numbers out of the source and fails if
     * any timeout on that chain is raised without raising this.
     */
    <T,>(event: "bet:place" | "bet:cashout" | "bet:cancel", payload: unknown, ms = 15000): Promise<T> =>
      new Promise<T>((resolve) => {
        const conn = connRef.current;
        if (!conn || !conn.connected()) {
          resolve({ ok: false, reason: "not connected" } as T);
          return;
        }
        const timer = setTimeout(
          () => resolve({ ok: false, reason: "the server did not answer in time; nothing was confirmed" } as T),
          ms,
        );
        const socketEmit = conn.socket as unknown as {
          emit: (event: string, payload: unknown, ack: (r: unknown) => void) => void;
        };
        socketEmit.emit(event, payload, (ack) => {
          clearTimeout(timer);
          resolve(ack as T);
        });
      }),
    [],
  );

  const subscribeOutcomes = useCallback((handlers: BetOutcomeHandlers) => {
    outcomeHandlers.current.add(handlers);
    return () => {
      outcomeHandlers.current.delete(handlers);
    };
  }, []);

  const api = useMemo<RealtimeApi>(
    () => ({
      connected,
      connectionId,
      subscribeOutcomes,
      placeBet: (input) => emitWithAck<BetResult>("bet:place", input),
      cashout: (betId) => emitWithAck("bet:cashout", { betId }),
      cancel: (betId) => emitWithAck("bet:cancel", { betId }),
    }),
    [connected, connectionId, subscribeOutcomes, emitWithAck],
  );

  return <RealtimeContext.Provider value={api}>{children}</RealtimeContext.Provider>;
}

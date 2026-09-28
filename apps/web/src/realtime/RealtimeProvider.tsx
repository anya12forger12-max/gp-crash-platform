import { useEffect, useRef, type ReactNode } from "react";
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
export function RealtimeProvider({ children }: { children: ReactNode }) {
  const store = useStore<RootState>();
  const dispatch = useDispatch<AppDispatch>();
  const status = useSelector((s: RootState) => s.session.status);
  const accessToken = useSelector((s: RootState) => s.session.accessToken);
  const connRef = useRef<RealtimeConnection | null>(null);
  const tokenRef = useRef<string | null>(null);

  useEffect(() => {
    const action = decideRealtime({
      status,
      accessToken,
      connected: connRef.current !== null,
      socketToken: tokenRef.current,
    });

    if (action.kind === "none") return;

    if (action.kind === "close" || action.kind === "reopen") {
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
      tokenRef.current = accessToken;
    }

    // `status`/`accessToken` are the inputs to the decision above; the effect
    // reruns exactly when the decision can change
  }, [status, accessToken, store, dispatch]);

  // close on unmount, independent of the effect's cleanup ordering
  useEffect(() => () => connRef.current?.close(), []);

  return <>{children}</>;
}

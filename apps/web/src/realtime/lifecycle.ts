/**
 * The realtime socket lifecycle, as a pure decision.
 *
 * Extracted from the React provider so the rule that decides when a socket opens
 * and closes can be tested directly. This project has no DOM in its test
 * environment, and a React-render test would have meant introducing one for a
 * five-line branch.
 */

export type RealtimeAction =
  | { kind: "none" }
  | { kind: "open" }
  /** close first: a token change means a new identity must not share the old socket */
  | { kind: "reopen" }
  | { kind: "close" };

export interface LifecycleInput {
  status: "idle" | "loading" | "authenticated" | "anonymous";
  accessToken: string | null;
  /** whether a socket is currently open */
  connected: boolean;
  /** the token the currently-open socket was opened with */
  socketToken: string | null;
}

/**
 * Decide what to do with the socket.
 *
 * Two cases that are easy to get wrong and are asserted in the tests:
 *
 *  * a **changed token** while still authenticated. A socket left bound to the
 *    previous token keeps receiving nothing once the server starts rejecting it,
 *    and the feed silently freezes. The correct action is reopen, not none.
 *  * **becoming anonymous with a socket still open**, which is what a logout
 *    mid-round looks like. The socket must close rather than keep streaming.
 */
export function decideRealtime(input: LifecycleInput): RealtimeAction {
  const { status, accessToken, connected, socketToken } = input;

  if (status !== "authenticated" || !accessToken) {
    return connected ? { kind: "close" } : { kind: "none" };
  }

  if (!connected) return { kind: "open" };
  // authenticated with a token, and the open socket was opened with a different
  // one: the session refreshed underneath us
  if (socketToken !== accessToken) return { kind: "reopen" };
  return { kind: "none" };
}

/** True when the given action should clear locally-tracked own-bet ids. */
export function clearsOwnBets(action: RealtimeAction): boolean {
  return action.kind === "close" || action.kind === "reopen";
}

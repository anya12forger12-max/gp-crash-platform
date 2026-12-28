import { useGameStore } from "./store";
import { getFirebaseIdToken } from "./firebase";
import { API_BASE } from "./api";
import type { ServerFrame } from "./protocol";

/* ========================================================================
   WebSocket client with automatic reconnect + exponential backoff.
   On reconnect a fresh snapshot restores full state
   (Frontend Design Specification §12).
   ======================================================================== */

export interface Session {
  playerId: string;
  operatorId: string;
  roomId: string;
  currency: string;
  /** Firebase ID token; when present the server derives the player id from it. */
  idToken?: string;
  mode?: "demo" | "play";
}

let socket: WebSocket | null = null;
let session: Session | null = null;
let reconnectAttempts = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let intentionalClose = false;
let opening = false;

const WS_URL = (() => {
  // Same-origin on the web; the Capacitor build points VITE_API_BASE at the
  // deployed backend.
  const base = API_BASE ? new URL(API_BASE) : null;
  const secure = base ? base.protocol === "https:" : location.protocol === "https:";
  const host = base ? base.host : location.host;
  return `${secure ? "wss" : "ws"}://${host}/ws`;
})();

function clearReconnectTimer(): void {
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function clearHeartbeat(): void {
  if (heartbeatTimer !== null) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

export function connect(s: Session): void {
  session = s;
  intentionalClose = false;
  clearReconnectTimer();
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }
  void openSocket();
}

/**
 * Firebase ID tokens expire after ~1 hour. Fetch a fresh one before every
 * (re)connect so a reconnect never replays an expired token; on failure the
 * previous token is kept and the server decides.
 */
async function refreshIdToken(): Promise<void> {
  if (!session?.idToken) return;
  try {
    const fresh = await getFirebaseIdToken();
    if (fresh && session) session.idToken = fresh;
  } catch {
    /* keep the old token */
  }
}

async function openSocket(): Promise<void> {
  if (!session || intentionalClose || opening) return;
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;

  opening = true;
  clearReconnectTimer();
  try {
    await refreshIdToken();
    if (!session || intentionalClose) return;
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
    socket = new WebSocket(WS_URL);
  } catch {
    scheduleReconnect();
    return;
  } finally {
    opening = false;
  }

  const ws = socket;
  const store = useGameStore.getState();

  ws.onopen = () => {
    if (socket !== ws) return;
    reconnectAttempts = 0;
    clearHeartbeat();
    store.setConnected(true);
    ws.send(
      JSON.stringify({
        t: "auth",
        playerId: session!.playerId,
        operatorId: session!.operatorId,
        roomId: session!.roomId,
        currency: session!.currency,
        ...(session!.idToken ? { idToken: session!.idToken } : {}),
        ...(session!.mode ? { mode: session!.mode } : {}),
      }),
    );

    // Heartbeat: ping every 15s (API Design §4 behavior rules).
    heartbeatTimer = setInterval(() => {
      if (socket === ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ t: "ping", ts: Date.now() }));
      }
    }, 15_000);
  };

  ws.onmessage = (ev) => {
    if (socket !== ws) return;
    try {
      const frame = JSON.parse(ev.data as string) as ServerFrame;
      useGameStore.getState().handleFrame(frame);
    } catch {
      /* ignore malformed frames */
    }
  };

  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    clearHeartbeat();
    useGameStore.getState().setConnected(false);
    if (intentionalClose || !session) return;
    scheduleReconnect();
  };

  ws.onerror = () => {
    if (socket !== ws) return;
    try {
      ws.close();
    } catch {
      /* already closing */
    }
  };
}

function scheduleReconnect(): void {
  if (intentionalClose || !session) return;
  clearReconnectTimer();
  // Exponential backoff: 0.5s, 1s, 2s, 4s, capped at 8s.
  const delay = Math.min(500 * 2 ** reconnectAttempts, 8000);
  reconnectAttempts += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void openSocket();
  }, delay);
}

export function disconnect(): void {
  intentionalClose = true;
  session = null;
  clearReconnectTimer();
  clearHeartbeat();
  const ws = socket;
  socket = null;
  reconnectAttempts = 0;
  if (ws) {
    try {
      ws.close();
    } catch {
      /* already closed */
    }
  }
  useGameStore.getState().setConnected(false);
}

export function send(frame: Record<string, unknown>): boolean {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(frame));
    return true;
  }
  return false;
}

/** Stable-ish request id for idempotency (API Design §2). */
let reqSeq = 0;
export function nextReqId(prefix = "c"): string {
  reqSeq += 1;
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${reqSeq}_${rand}`;
}

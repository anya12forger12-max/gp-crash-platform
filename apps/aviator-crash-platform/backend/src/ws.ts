import { WebSocketServer, WebSocket } from "ws";
import { type Server as HttpServer } from "node:http";
import { randomUUID } from "node:crypto";
import { GameEngine } from "./engine.js";
import { verifyFirebaseIdToken, firebaseRequired, firebaseConfigured, type FirebaseIdentity } from "./firebase.js";
import type { NotificationService } from "./notifications.js";
import {
  AuthLockout,
  clientIpFromSocket,
  originAllowed,
  parseAllowedOrigins,
  parseTrustProxy,
} from "./security.js";
import {
  type ServerFrame,
  AVIATOR_ERROR_CODES,
  type AviatorError,
} from "./types.js";

/* ========================================================================
   WebSocket server — real-time protocol for the Aviator client.

   Based on the PDFs (Reference Architecture §6, API Design §4, Feature
   Backend Design).

   Client → Server frames: auth, bet, cancel_bet, cashout, auto_start,
   auto_stop, chat, ping.
   Server → Client frames: snapshot, round_start, betting_closed, tick,
   crash, bet_ok, bet_err, cashout_ok, cashout_err, balance, feed,
   chat_msg, auto_stopped, error, reality_check, pong, ok.

   Every request carries reqId; server echoes it in replies. Room events
   are scoped to (operatorId, roomId); player events are routed only to
   the owning player's sockets.
   ======================================================================== */

export interface PlayerSession {
  playerId: string;
  operatorId: string;
  roomId: string;
  currency: string;
  isDemo: boolean;
  /** Firebase token expiry (epoch seconds), when an ID token was used. */
  expiresAt?: number;
  lastActivity?: number;
}

export interface WsContext {
  engine: GameEngine;
  wss: WebSocketServer;
  playerSessions: Map<WebSocket, PlayerSession>;
  /** Send a frame to every socket of one player (used by notifications). */
  sendToPlayer: (operatorId: string | undefined, playerId: string | undefined, frame: ServerFrame) => void;
}

const HEARTBEAT_TIMEOUT_DEFAULT_MS = 45_000;

const MAX_CHAT_LEN = 280;
const CHAT_WINDOW_MS = 10_000;
const CHAT_MAX_PER_WINDOW = 5;

const MSG_WINDOW_MS = 1_000;
const MSG_MAX_PER_WINDOW = 40;

const envPositiveInt = (name: string, fallback: number): number => {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};


function validationError(message: string): { status: number; error: AviatorError } {
  return {
    status: 422,
    error: { code: AVIATOR_ERROR_CODES.VALIDATION_FAILED, message },
  };
}

function isNonEmptyString(value: unknown, max = 128): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

export function createWebSocketServer(
  httpServer: HttpServer,
  engine: GameEngine,
  path = "/ws",
  notifier?: NotificationService,
): WsContext {
  const trustProxy = parseTrustProxy(process.env.TRUST_PROXY);
  const allowedOrigins = parseAllowedOrigins(process.env.ALLOWED_ORIGINS);
  const heartbeatTimeoutMs = envPositiveInt("WS_HEARTBEAT_TIMEOUT_MS", HEARTBEAT_TIMEOUT_DEFAULT_MS);
  const maxConnectionsPerIp = envPositiveInt("WS_MAX_CONNECTIONS_PER_IP", 50);
  // Repeated invalid auth frames from one IP lock that IP out temporarily.
  const authLockout = new AuthLockout(
    envPositiveInt("WS_AUTH_MAX_FAILURES", 10),
    60_000,
    envPositiveInt("WS_AUTH_BLOCK_MS", 5 * 60_000),
  );
  const wss = new WebSocketServer({
    server: httpServer,
    path,
    maxPayload: 64 * 1024,
    verifyClient: (info, done) => {
      const origin = info.origin || info.req.headers.origin;
      const host = info.req.headers.host;
      if (!originAllowed(origin, allowedOrigins, host)) {
        done(false, 403, "Forbidden origin");
        return;
      }
      const ip = clientIpFromSocket(info.req, trustProxy);
      const current = Array.from(wss.clients).filter((c: any) => (c as any)._ip === ip).length;
      if (current >= maxConnectionsPerIp) {
        done(false, 429, "Too many connections");
        return;
      }
      (info.req as any)._clientIp = ip;
      done(true);
    },
  });
  const playerSessions = new Map<WebSocket, PlayerSession>();
  const socketActivity = new Map<WebSocket, number>();

  // Engine event → broadcast to the room (operator + room scoped).
  const broadcastToRoom = (
    operatorId: string | undefined,
    roomId: string | undefined,
    frame: ServerFrame,
    exclude?: WebSocket,
  ) => {
    if (!roomId) return;
    const payload = JSON.stringify(frame);
    wss.clients.forEach((client) => {
      if (client === exclude || client.readyState !== WebSocket.OPEN) return;
      const session = playerSessions.get(client);
      if (!session) return;
      if (session.roomId !== roomId) return;
      if (operatorId !== undefined && session.operatorId !== operatorId) return;
      client.send(payload);
    });
  };

  const sendToClient = (client: WebSocket, frame: ServerFrame) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify(frame));
    }
  };

  const sendToPlayer = (
    operatorId: string | undefined,
    playerId: string | undefined,
    frame: ServerFrame,
  ) => {
    if (!operatorId || !playerId) return;
    const payload = JSON.stringify(frame);
    wss.clients.forEach((client) => {
      if (client.readyState !== WebSocket.OPEN) return;
      const session = playerSessions.get(client);
      if (!session) return;
      if (session.operatorId !== operatorId || session.playerId !== playerId) return;
      client.send(payload);
    });
  };

  const sendError = (client: WebSocket, code: string, message: string, reqId?: string) => {
    sendToClient(client, { t: "error", code, message, requestId: reqId } as any);
  };

  // Strip internal routing metadata before sending engine frames to clients.
  const splitRouting = (frame: any) => {
    const { _roomId, _operatorId, _playerId, ...publicFrame } = frame;
    return {
      publicFrame: publicFrame as ServerFrame,
      roomId: _roomId as string | undefined,
      operatorId: _operatorId as string | undefined,
      playerId: _playerId as string | undefined,
    };
  };

  // ----- Engine event wiring -----
  const roomEvent = (event: string) => {
    engine.on(event, (raw: any) => {
      const { publicFrame, roomId, operatorId } = splitRouting(raw);
      broadcastToRoom(operatorId, roomId, publicFrame);
    });
  };

  const playerEvent = (event: string) => {
    engine.on(event, (raw: any) => {
      const { publicFrame, operatorId, playerId } = splitRouting(raw);
      sendToPlayer(operatorId, playerId, publicFrame);
    });
  };

  // Round lifecycle + live feed broadcast to everyone in the room.
  roomEvent("round:start");
  roomEvent("round:tick");
  roomEvent("round:crash");
  roomEvent("round:settled");
  roomEvent("feed");

  // Player-targeted replies / balance updates (manual and auto paths).
  playerEvent("bet:accepted");
  playerEvent("cashout:accepted");
  playerEvent("balance:update");
  playerEvent("auto:stopped");

  // Close connections that have been silent for longer than the heartbeat
  // timeout (API Design §4: server closes silent connections after 45s), and
  // sessions whose Firebase token has expired (the client reconnects with a
  // fresh token and restores state from the snapshot).
  const sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const client of wss.clients) {
      const last = socketActivity.get(client) ?? now;
      if (now - last > heartbeatTimeoutMs) {
        try {
          client.close(4001, "heartbeat timeout");
        } catch {
          /* already closing */
        }
        continue;
      }
      const session = playerSessions.get(client);
      if (session?.expiresAt && now > session.expiresAt * 1000 + 30_000) {
        try {
          client.close(4003, "auth token expired");
        } catch {
          /* already closing */
        }
      }
    }
  }, Math.max(1000, Math.min(5000, Math.floor(heartbeatTimeoutMs / 4))));
  sweepTimer.unref?.();
  wss.on("close", () => clearInterval(sweepTimer));

  wss.on("connection", (client, req) => {
    const connectionIp = (req as any)._clientIp || clientIpFromSocket(req, trustProxy);
    (client as any)._ip = connectionIp;
    let session: PlayerSession | null = null;
    let realityTimer: NodeJS.Timeout | null = null;
    let chatTimes: number[] = [];
    let msgTimes: number[] = [];
    const sessionStartedAt = Date.now();
    socketActivity.set(client, Date.now());

    // An unauthenticated socket must not be able to sit open forever: the
    // heartbeat alone would keep it alive. Close it if auth does not arrive.
    const authTimer = setTimeout(() => {
      if (!session) {
        try {
          client.close(4008, "auth timeout");
        } catch {
          /* already closing */
        }
      }
    }, envPositiveInt("WS_AUTH_TIMEOUT_MS", 30_000));
    authTimer.unref?.();

    const cleanup = () => {
      clearTimeout(authTimer);
      if (realityTimer) {
        clearInterval(realityTimer);
        realityTimer = null;
      }
      socketActivity.delete(client);
      if (session) {
        const stopped = session;
        session = null;
        playerSessions.delete(client);
        // Auto-bet sessions stop automatically on disconnect (Feature Backend §5).
        try {
          engine.stopAutoSessionsForPlayer(stopped.operatorId, stopped.playerId, "disconnected");
        } catch {
          /* best effort */
        }
      }
    };

    client.on("message", (raw: Buffer) => {
      socketActivity.set(client, Date.now());
      if (session) session.lastActivity = Date.now();
      const now = Date.now();
      msgTimes = msgTimes.filter((ts) => now - ts < MSG_WINDOW_MS);
      if (msgTimes.length >= MSG_MAX_PER_WINDOW) {
        sendError(client, AVIATOR_ERROR_CODES.RATE_LIMITED, "Too many messages; slow down");
        return;
      }
      msgTimes.push(now);
      let msg: any;
      try {
        msg = JSON.parse(raw.toString("utf8"));
      } catch {
        sendError(client, "VALIDATION_FAILED", "Invalid JSON frame");
        return;
      }
      if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
        sendError(client, "VALIDATION_FAILED", "Frame must be a JSON object");
        return;
      }
      handleMessage(client, msg).catch((err) => {
        const isProtocol = Boolean(err?.status && err?.error);
        if (!isProtocol) console.error("socket handler error:", err);
        const code = isProtocol ? err.error.code : AVIATOR_ERROR_CODES.INTERNAL;
        const message = isProtocol ? err.error.message : "Internal error";
        sendError(client, code, message, typeof msg.reqId === "string" ? msg.reqId : undefined);
      });
    });

    client.on("close", cleanup);
    client.on("error", cleanup);

    async function handleMessage(target: WebSocket, msg: any): Promise<void> {
      const t = msg.t;
      const reqId = typeof msg.reqId === "string" ? msg.reqId : undefined;

      // --- Authentication ---
      if (t === "auth") {
        const lockKey = `ws:${connectionIp}`;
        const blockedMs = authLockout.blockedFor(lockKey);
        if (blockedMs > 0) {
          sendError(
            target,
            AVIATOR_ERROR_CODES.RATE_LIMITED,
            "Too many failed auth attempts; try again later",
            reqId,
          );
          return;
        }
        const rejectAuth = (code: string, message: string) => {
          authLockout.recordFailure(lockKey);
          sendError(target, code, message, reqId);
        };
        if (session) {
          sendError(target, AVIATOR_ERROR_CODES.VALIDATION_FAILED, "Already authenticated", reqId);
          return;
        }
        const isDemo = msg.mode === "demo";
        let operatorId: string;
        if (isDemo) {
          // Demo sessions use a provider-internal play wallet namespace and can
          // never reach the operator wallet surface (Features PDF §Demo mode).
          operatorId = "demo_op";
        } else {
          if (!isNonEmptyString(msg.operatorId, 64)) {
            rejectAuth(AVIATOR_ERROR_CODES.UNAUTHORIZED, "operatorId required");
            return;
          }
          operatorId = msg.operatorId.trim();
          // The operator namespace is server configuration, not a client
          // choice: a player must not be able to enter another tenant's room.
          // ALLOW_CLIENT_OPERATOR=1 keeps the old multi-tenant sandbox behavior.
          const configuredOperator = process.env.OPERATOR_ID;
          if (
            configuredOperator &&
            operatorId !== configuredOperator &&
            process.env.ALLOW_CLIENT_OPERATOR !== "1"
          ) {
            rejectAuth(AVIATOR_ERROR_CODES.FORBIDDEN, "operatorId is not allowed");
            return;
          }
        }
        const currencyRaw = msg.currency === undefined ? "INR" : msg.currency;
        if (typeof currencyRaw !== "string" || !/^[A-Za-z]{3,10}$/.test(currencyRaw)) {
          rejectAuth(AVIATOR_ERROR_CODES.VALIDATION_FAILED, "invalid currency");
          return;
        }
        const currency = currencyRaw.toUpperCase();

        const roomId = isDemo
          ? "demo_room"
          : msg.roomId === undefined
            ? "room_default"
            : msg.roomId;
        if (!isNonEmptyString(roomId, 128) || /[\u0000-\u001f\u007f]/.test(roomId)) {
          rejectAuth(AVIATOR_ERROR_CODES.VALIDATION_FAILED, "invalid roomId");
          return;
        }

        // Firebase is the identity provider: a valid ID token decides who the
        // player is, never a client-supplied id. Once Firebase is configured,
        // anonymous identities are refused unless FIREBASE_ALLOW_ANONYMOUS=1
        // explicitly re-opens the sandbox path (FIREBASE_REQUIRED=1 always does).
        let playerId: string;
        let tokenExpiresAt: number | undefined;
        if (msg.idToken) {
          if (typeof msg.idToken !== "string") {
            rejectAuth(AVIATOR_ERROR_CODES.UNAUTHORIZED, "invalid Firebase ID token");
            return;
          }
          let identity: FirebaseIdentity | null;
          try {
            identity = await verifyFirebaseIdToken(msg.idToken);
          } catch {
            // Firebase unreachable / misconfigured: not the player's fault.
            sendError(target, AVIATOR_ERROR_CODES.INTERNAL, "Identity verification unavailable", reqId);
            return;
          }
          if (!identity) {
            rejectAuth(AVIATOR_ERROR_CODES.UNAUTHORIZED, "invalid Firebase ID token");
            return;
          }
          playerId = identity.uid;
          tokenExpiresAt = identity.expiresAt;
        } else if (
          firebaseRequired() ||
          (firebaseConfigured() && process.env.FIREBASE_ALLOW_ANONYMOUS !== "1")
        ) {
          rejectAuth(AVIATOR_ERROR_CODES.UNAUTHORIZED, "Firebase sign-in required");
          return;
        } else {
          if (!isNonEmptyString(msg.playerId, 128) || /[\u0000-\u001f\u007f]/.test(msg.playerId)) {
            rejectAuth(AVIATOR_ERROR_CODES.UNAUTHORIZED, "playerId or idToken required");
            return;
          }
          playerId = msg.playerId;
        }

        // The socket may have closed while awaiting token verification.
        if (target.readyState !== WebSocket.OPEN) return;

        engine.ensurePlayer(operatorId, playerId, currency);
        // Demo sessions share one dedicated demo room with its own round loop.
        if (isDemo) engine.ensureDemoRound(roomId);

        session = {
          playerId,
          operatorId,
          roomId,
          currency,
          isDemo,
          expiresAt: tokenExpiresAt,
          lastActivity: Date.now(),
        };
        playerSessions.set(target, session);
        clearTimeout(authTimer);
        authLockout.recordSuccess(lockKey);

        // Reality check (Features PDF §Protection): periodic session-time
        // reminder over the socket. An empty env value means "use the default".
        const sessionMinutes = engine.getSessionMinutes(operatorId, playerId);
        const defaultMs = (sessionMinutes ?? 60) * 60_000;
        let realityMs = defaultMs;
        const rawReality = process.env.REALITY_CHECK_MS;
        if (rawReality !== undefined && rawReality.trim() !== "") {
          const parsed = Number(rawReality);
          if (Number.isFinite(parsed) && parsed > 0) realityMs = parsed;
        }
        if (realityMs > 0) {
          realityTimer = setInterval(() => {
            const elapsedMs = Date.now() - sessionStartedAt;
            const message = `You have been playing for ${Math.round(elapsedMs / 60000)} minutes. Take a break?`;
            sendToClient(target, {
              t: "reality_check",
              elapsedMs,
              message,
            } as any);
            notifier?.notifyPlayer({
              operatorId,
              playerId,
              type: "reality_check",
              title: "Reality check",
              body: message,
              data: { elapsedMs },
            });
          }, realityMs);
          realityTimer.unref?.();
        }

        const snapshot = engine.getSnapshot(
          session.playerId,
          session.operatorId,
          session.roomId,
          session.currency,
        ) as any;
        if (notifier) {
          snapshot.notifications = notifier.listForPlayer(session.operatorId, session.playerId, 20);
          snapshot.unreadNotifications = notifier.unreadForPlayer(session.operatorId, session.playerId);
        }
        sendToClient(target, snapshot);
        return;
      }

      if (!session) {
        sendError(target, "UNAUTHORIZED", "Not authenticated", reqId);
        return;
      }

      switch (t) {
        case "bet": {
          if (!isNonEmptyString(reqId, 128)) {
            sendToClient(target, {
              t: "bet_err",
              reqId: reqId ?? "",
              code: AVIATOR_ERROR_CODES.VALIDATION_FAILED,
              message: "reqId is required",
            } as any);
            return;
          }
          if (msg.panel !== 1 && msg.panel !== 2) {
            sendToClient(target, {
              t: "bet_err",
              reqId,
              code: AVIATOR_ERROR_CODES.VALIDATION_FAILED,
              message: "panel must be 1 or 2",
            } as any);
            return;
          }
          try {
            let resolvedRoundId = msg.roundId;
            if (resolvedRoundId !== undefined) {
              if (!isNonEmptyString(resolvedRoundId, 128)) {
                throw validationError("invalid roundId");
              }
            } else {
              const current = engine.getSnapshot(
                session.playerId,
                session.operatorId,
                session.roomId,
                session.currency,
              );
              resolvedRoundId = current.round?.id;
            }
            if (!resolvedRoundId) {
              throw {
                status: 409,
                error: { code: AVIATOR_ERROR_CODES.INTERNAL, message: "No active round" },
              };
            }
            engine.placeBet({
              roundId: resolvedRoundId,
              playerId: session.playerId,
              operatorId: session.operatorId,
              roomId: session.roomId,
              panel: msg.panel,
              reqId,
              stake: msg.amount,
              currency: session.currency,
              autoCashout: msg.autoCashout,
              isDemo: session.isDemo,
            });
            // bet_ok and balance are emitted by the engine and routed to
            // this player's sockets; no direct reply is needed.
          } catch (err: any) {
            sendToClient(target, {
              t: "bet_err",
              reqId,
              code: err?.error?.code || AVIATOR_ERROR_CODES.INTERNAL,
              message: err?.error?.message || "Bet rejected",
            } as any);
          }
          break;
        }

        case "cashout": {
          if (!isNonEmptyString(reqId, 128)) {
            sendToClient(target, {
              t: "cashout_err",
              betId: typeof msg.betId === "string" ? msg.betId : "",
              reqId: reqId ?? "",
              code: AVIATOR_ERROR_CODES.VALIDATION_FAILED,
              message: "reqId is required",
            } as any);
            return;
          }
          if (!isNonEmptyString(msg.betId, 128)) {
            sendToClient(target, {
              t: "cashout_err",
              betId: typeof msg.betId === "string" ? msg.betId : "",
              reqId,
              code: AVIATOR_ERROR_CODES.VALIDATION_FAILED,
              message: "betId is required",
            } as any);
            return;
          }
          try {
            engine.cashout({
              betId: msg.betId,
              reqId,
              operatorId: session.operatorId,
              playerId: session.playerId,
            });
            // cashout_ok and balance are emitted by the engine.
          } catch (err: any) {
            sendToClient(target, {
              t: "cashout_err",
              betId: msg.betId,
              code: err?.error?.code || AVIATOR_ERROR_CODES.INTERNAL,
              message: err?.error?.message || "Cash-out rejected",
              reqId,
            } as any);
          }
          break;
        }

        case "cancel_bet": {
          if (!isNonEmptyString(reqId, 128) || !isNonEmptyString(msg.betId, 128)) {
            sendToClient(target, {
              t: "bet_err",
              reqId: reqId ?? "",
              code: AVIATOR_ERROR_CODES.VALIDATION_FAILED,
              message: "reqId and betId are required",
            } as any);
            return;
          }
          try {
            engine.cancelBet({
              betId: msg.betId,
              operatorId: session.operatorId,
              playerId: session.playerId,
              currency: session.currency,
            });
            sendToClient(target, {
              t: "ok",
              reqId,
              action: "cancel_bet",
              betId: msg.betId,
            } as any);
          } catch (err: any) {
            sendToClient(target, {
              t: "bet_err",
              reqId,
              code: err?.error?.code || AVIATOR_ERROR_CODES.INTERNAL,
              message: err?.error?.message || "Cancel rejected",
            } as any);
          }
          break;
        }

        case "auto_start": {
          if (!isNonEmptyString(reqId, 128)) {
            sendError(target, AVIATOR_ERROR_CODES.VALIDATION_FAILED, "reqId is required");
            return;
          }
          try {
            engine.startAutoSession({
              operatorId: session.operatorId,
              playerId: session.playerId,
              roomId: session.roomId,
              panel: msg.panel,
              stake: msg.amount,
              autoCashout: msg.autoCashout,
              rounds: msg.rounds,
              stopRules: msg.stopRules ?? {},
            });
            sendToClient(target, {
              t: "ok",
              reqId,
              action: "auto_start",
              panel: msg.panel,
            } as any);
          } catch (err: any) {
            sendToClient(target, {
              t: "error",
              code: err?.error?.code || AVIATOR_ERROR_CODES.INTERNAL,
              message: err?.error?.message || "Auto start rejected",
              requestId: reqId,
            } as any);
          }
          break;
        }

        case "auto_stop": {
          if (!isNonEmptyString(reqId, 128)) {
            sendError(target, AVIATOR_ERROR_CODES.VALIDATION_FAILED, "reqId is required");
            return;
          }
          if (msg.panel !== 1 && msg.panel !== 2) {
            sendError(target, AVIATOR_ERROR_CODES.VALIDATION_FAILED, "panel must be 1 or 2", reqId);
            return;
          }
          engine.stopAutoSession(session.playerId, msg.panel, session.operatorId, "manual_stop");
          sendToClient(target, {
            t: "ok",
            reqId,
            action: "auto_stop",
            panel: msg.panel,
          } as any);
          break;
        }

        case "ping": {
          sendToClient(target, {
            t: "pong",
            ts: msg.ts,
            serverTime: Date.now(),
          } as any);
          break;
        }

        case "chat": {
          if (typeof msg.text !== "string") {
            sendError(target, AVIATOR_ERROR_CODES.VALIDATION_FAILED, "chat text required", reqId);
            return;
          }
          const text = msg.text.replace(/[\u0000-\u001f\u007f]/g, "").trim();
          if (!text) {
            sendError(target, AVIATOR_ERROR_CODES.VALIDATION_FAILED, "chat text required", reqId);
            return;
          }
          if (text.length > MAX_CHAT_LEN) {
            sendError(
              target,
              AVIATOR_ERROR_CODES.VALIDATION_FAILED,
              `chat message must be <= ${MAX_CHAT_LEN} characters`,
              reqId,
            );
            return;
          }
          const now = Date.now();
          chatTimes = chatTimes.filter((ts) => now - ts < CHAT_WINDOW_MS);
          if (chatTimes.length >= CHAT_MAX_PER_WINDOW) {
            sendError(
              target,
              AVIATOR_ERROR_CODES.RATE_LIMITED,
              "Too many chat messages; slow down",
              reqId,
            );
            return;
          }
          chatTimes.push(now);
          try {
            const frame = engine.addChatMessage({
              operatorId: session.operatorId,
              playerId: session.playerId,
              roomId: session.roomId,
              text,
            });
            broadcastToRoom(
              session.operatorId,
              session.roomId,
              frame as unknown as ServerFrame,
            );
          } catch {
            sendError(target, AVIATOR_ERROR_CODES.INTERNAL, "Unable to send chat message", reqId);
          }
          break;
        }

        default:
          sendError(target, "VALIDATION_FAILED", `Unknown frame type: ${t}`, reqId);
      }
    }
  });

  return { engine, wss, playerSessions, sendToPlayer };
}

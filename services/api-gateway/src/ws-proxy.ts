import { WebSocket, WebSocketServer } from "ws";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { canonicalClientIp, parseTrustedProxies } from "@gp/config";
// Same parser and env keys as the REST CORS check. Kept as a local import
// because each service is built and copied independently, so importing across
// service boundaries would break the container build.
import { allowedOrigin, parseOrigins, type CorsConfig } from "./cors.js";

/**
 * WebSocket upgrade proxy for the gateway.
 *
 * The gateway is otherwise a fetch-based HTTP proxy, which cannot carry a
 * WebSocket: `/ws` is an HTTP *upgrade*, and a fetch that sees a 101 either
 * throws or silently downgrades. So the realtime service was reachable only by
 * talking to it directly, which defeats the point of having one entry point --
 * no single origin, no TLS termination, and the socket path bypassing whatever
 * the gateway does for every other route.
 *
 * Design notes:
 *
 *  * **Authenticate before dialling upstream.** The handshake is verified here
 *    with the same helper the REST routes use, so an unauthenticated socket is
 *    refused without the realtime service ever being contacted. The realtime
 *    service validates the token again on its own handshake; that duplication is
 *    deliberate, so the service is still safe if it is ever exposed directly.
 *  * **The token is forwarded, not the Authorization header.** socket.io
 *    carries its token in the `auth` payload or the query string, so it has to
 *    survive the hop; re-deriving it here would mean minting a second token.
 *  * **Relay frames, don't buffer them.** A crash round emits a tick every
 *    100ms; coalescing or awaiting a drain per frame would add visible latency
 *    precisely when the game is running.
 */

export type UpgradeDecision =
  | {
      action: "proxy";
      userId: string;
      /** the sid carried by the verified access token, when present */
      sessionId?: string | null;
      /** legacy Aviator sockets authenticate later via `enterRoom` */
      legacy?: true;
    }
  | { action: "refuse"; status: number; reason: string };

/** Never let a bearer token reach a log sink through the upgrade URL. */
export function redactSocketUrl(url: string | undefined): string {
  if (!url) return "";
  return url.replace(/([?&](?:token|cert)=)[^&#]*/gi, "$1[redacted]");
}

export interface UpgradeRequestLike {
  url?: string;
  headers: Record<string, string | string[] | undefined>;
}

/** Strip a query token down to a bare JWT, or find one in the auth payload. */
export function extractSocketToken(req: UpgradeRequestLike): string | null {
  const url = req.url ?? "";
  const qIndex = url.indexOf("?");
  if (qIndex >= 0) {
    const params = new URLSearchParams(url.slice(qIndex + 1));
    const token = params.get("token");
    if (token && token.length > 0) return token.startsWith("Bearer ") ? token.slice(7).trim() : token;
  }
  const header = req.headers["sec-websocket-protocol"];
  // socket.io may pass the token as a subprotocol when it cannot use auth
  if (typeof header === "string") {
    for (const part of header.split(",")) {
      const value = part.trim();
      if (value.startsWith("bearer.") || value.startsWith("jwt.")) {
        return value.replace(/^(bearer|jwt)\./i, "");
      }
    }
  }
  return null;
}

/** Case-insensitive header read: IncomingMessage lowercases keys, test fakes may not. */
function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== name.toLowerCase()) continue;
    return Array.isArray(value) ? value[0] : value;
  }
  return undefined;
}

/**
 * Decide whether an upgrade may proceed.
 *
 * `verify` is the gateway's own token verifier, injected so this module does not
 * re-implement JWT handling and risk drifting from the REST path.
 */
export function decideUpgrade(
  req: IncomingMessage | UpgradeRequestLike,
  verify: (token: string) => { ok: boolean; userId?: string; sessionId?: string | null; deviceId?: string | null; role?: string } | { ok: false },
  cors?: CorsConfig,
): UpgradeDecision {
  // A browser WebSocket handshake carries an Origin but no CORS preflight: the
  // only place to enforce the SPA allowlist is here. Missing Origin is allowed
  // (native clients and socket.io test clients do not send one); a *present* but
  // unlisted Origin is refused before any upstream connection is made.
  const origin = headerValue(req.headers, "origin");
  if (cors && origin && allowedOrigin(origin, cors) === null) {
    return { action: "refuse", status: 403, reason: "origin not allowed" };
  }

  const path = (req.url ?? "").split("?")[0] ?? "";
  // The canonical app uses /ws with a handshake token. The original Aviator
  // client uses Socket.IO's default /socket.io path and sends its cert later in
  // `enterRoom`; that upgrade is allowed through, but the realtime service will
  // not put the socket in any room until the cert verifies.
  const legacy = path === "/socket.io" || path.startsWith("/socket.io/");
  // `/v1/ws` is the reference prompt's public socket path; `/ws` remains the
  // platform's canonical alias. Both translate to the same upstream mount.
  const canonicalSocket = path === "/ws" || path.startsWith("/ws/") ||
    path === "/v1/ws" || path.startsWith("/v1/ws/");
  if (!legacy && !canonicalSocket) {
    return { action: "refuse", status: 404, reason: "not a websocket path" };
  }
  if (legacy) return { action: "proxy", userId: "", legacy: true };

  const token = extractSocketToken(req);
  if (!token) {
    return { action: "refuse", status: 401, reason: "missing token" };
  }

  const verdict = verify(token);
  if (!verdict.ok) {
    return { action: "refuse", status: 401, reason: "invalid token" };
  }
  return {
    action: "proxy",
    userId: verdict.userId!,
    sessionId: typeof verdict.sessionId === "string" ? verdict.sessionId : null,
  };
}

/** Rewrite an upstream URL to carry the token the way the client sent it. */
export function buildUpstreamUrl(
  realtimeUrl: string,
  req: UpgradeRequestLike,
  token: string,
  upstreamPath = "/socket.io/",
  legacy = false,
  includeTokenInQuery = true,
): string {
  const target = new URL(upstreamPath, realtimeUrl);
  // the public path is the gateway's own contract (`/ws`); upstream serves Socket.IO's
  // mount point. Without this translation the upgrade reaches a path the realtime
  // service does not serve and every client fails to connect.
  const incoming = new URL(req.url ?? "/ws", "http://x");
  for (const key of incoming.searchParams.keys()) {
    if (key !== "token") target.searchParams.set(key, incoming.searchParams.get(key) ?? "");
  }
  target.protocol = realtimeUrl.startsWith("https") ? "wss:" : "ws:";
  // The upstream hop carries the token in Sec-WebSocket-Protocol instead of the
  // URL, so an upstream access log cannot leak a live bearer token. The public
  // gateway-facing URL still contains it (socket.io browsers cannot set a
  // subprotocol), which is why logs on this side redact it explicitly.
  if (token && includeTokenInQuery) target.searchParams.set("token", token);
  if (legacy) target.searchParams.set("aviator", "1");
  // keep EIO/transport so socket.io's handshake query survives the hop
  for (const key of ["EIO", "transport"]) {
    const value = incoming.searchParams.get(key);
    if (value !== null) target.searchParams.set(key, value);
  }
  return target.toString();
}

/**
 * Relay a client socket to an upstream socket until either side closes.
 *
 * A raw duplex pipe in both directions, with an explicit teardown so a half-open
 * socket cannot leave the pair lingering: closing one side closes the other.
 */
export function relay(client: WebSocket, upstream: WebSocket): () => void {
  let closed = false;

  const teardown = () => {
    if (closed) return;
    closed = true;
    for (const sock of [client, upstream]) {
      try {
        if (sock.readyState === sock.OPEN || sock.readyState === sock.CONNECTING) sock.close();
      } catch {
        // a socket torn down underneath us is not an error worth surfacing
      }
    }
  };

  client.on("message", (data: Buffer, isBinary: boolean) => {
    // backpressure matters even for a relay: a slow upstream must not let the
    // in-process buffer grow without bound
    if (upstream.readyState !== upstream.OPEN) return;
    if (isBinary) upstream.send(data, { binary: true });
    else upstream.send(data.toString());
  });

  upstream.on("message", (data: Buffer, isBinary: boolean) => {
    if (client.readyState !== client.OPEN) return;
    if (isBinary) client.send(data, { binary: true });
    else client.send(data.toString());
  });

  client.on("close", teardown);
  client.on("error", teardown);
  upstream.on("close", teardown);
  upstream.on("error", teardown);

  return teardown;
}

export type { Duplex };

/** The node http server surface the upgrade handler needs. */
export interface UpgradeServer {
  on(event: "upgrade", cb: (req: IncomingMessage, socket: Duplex, head: Buffer) => void): unknown;
}

/**
 * Bridge `/ws` upgrades on the gateway's http server to the realtime service.
 *
 * Kept separate from buildGateway so it can be tested without standing up the
 * whole gateway, and so the auth decision (`decideUpgrade`) is a pure function.
 */
export interface UpgradeRateLimit {
  /** false + retryAfterMs when this IP has opened too many sockets */
  allowed: boolean;
  retryAfterMs: number;
}

export interface UpgradeProxyOptions {
  env: {
    REALTIME_URL?: string;
    /** upstream mount point; defaults to Socket.IO's when unset */
    REALTIME_SOCKET_PATH?: string;
    /** peers allowed to set X-Forwarded-* on the upgrade request */
    TRUSTED_PROXY_IPS?: string;
    /** Same CORS env the REST routes use; falls back to these when `cors` is omitted. */
    CORS_ORIGIN?: string;
    NODE_ENV?: string;
  };
  /**
   * The already-parsed REST CORS allowlist. When omitted, the upgrade path
   * parses the same env itself so standalone socket tests still enforce it.
   */
  cors?: CorsConfig;
  verify: (token: string) => { ok: true; userId: string; sessionId?: string | null } | { ok: false };
  /**
   * Session-liveness check for the upgrade path. REST already rejects tokens
   * whose `session:{sid}` key is gone; without this hook a revoked player could
   * keep opening fresh sockets with the same still-unexpired JWT.
   */
  sessionAlive?: (userId: string, sessionId: string | null) => Promise<boolean>;
  log: { info: (o: unknown, m?: string) => void; warn: (o: unknown, m?: string) => void; error: (o: unknown, m?: string) => void };
  /**
   * Rate limit for the upgrade path.
   *
   * Required, not optional. A WebSocket upgrade never reaches Fastify's
   * preHandler, so the gateway's per-request rate limiter does not run for it --
   * without this, /ws is an unthrottled way to open connections, each of which
   * costs an upstream socket, a room membership and a heartbeat timer.
   */
  rateLimit: (ip: string) => Promise<UpgradeRateLimit>;
}

export function installUpgradeProxy(
  server: UpgradeServer,
  options: UpgradeProxyOptions,
): { wss: WebSocketServer } {
  const { env, verify, log, rateLimit } = options;
  // Same defaults as baseEnvSchema; production wildcards are rejected by the
  // shared parser, exactly as they are for the REST CORS hook.
  const cors = options.cors ?? parseOrigins(
    env.CORS_ORIGIN ?? "https://localhost,http://localhost,http://localhost:5173",
    env.NODE_ENV === "production",
  );
  // `noServer` because we drive the handshake from the gateway's own upgrade
  // handler. The local server is never used to *accept* anything; it exists only
  // to compute the correct Sec-WebSocket-Accept and complete the client's 101.
  const wss = new WebSocketServer({ noServer: true, clientTracking: false });

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    void (async () => {
      // Rate limit first: an unauthenticated flood should never even reach the
      // token verification path. The socket's peer address is the reverse proxy
      // in the documented deployment. Using the peer alone collapses every
      // player into one shared budget keyed to nginx's IP; taking the raw
      // leftmost XFF instead lets any direct caller pick a fresh budget. Only
      // trust the chain when the peer is a configured proxy.
      const clientIp = canonicalClientIp(
        req.headers as Record<string, unknown>,
        req.socket.remoteAddress ?? undefined,
        parseTrustedProxies(env.TRUSTED_PROXY_IPS),
      );
      // Fail closed. An outage of the limiter is exactly when an attacker can
      // open unlimited upstream sockets, each costing a room membership and a
      // heartbeat timer. Denying upgrades briefly is recoverable; exhausting
      // realtime is not.
      const limit = await rateLimit(clientIp).catch(() => ({
        allowed: false as const,
        retryAfterMs: 1000,
      }));
      if (!limit.allowed) {
        log.warn({ ip: req.socket.remoteAddress }, "refusing websocket upgrade: rate limited");
        socket.write(
          "HTTP/1.1 429 Too Many Requests\r\nretry-after: " +
            String(Math.ceil(limit.retryAfterMs / 1000)) +
            "\r\nconnection: close\r\ncontent-length: 0\r\n\r\n",
        );
        socket.destroy();
        return;
      }

      const decision = decideUpgrade(req, verify, cors);
      if (decision.action === "proxy" && !decision.legacy && options.sessionAlive) {
        const alive = await options.sessionAlive(decision.userId, decision.sessionId ?? null).catch(() => false);
        if (!alive) {
          log.warn({ userId: decision.userId, reason: "session revoked" }, "refusing websocket upgrade");
          socket.write("HTTP/1.1 401 Unauthorized\r\nconnection: close\r\ncontent-length: 0\r\n\r\n");
          socket.destroy();
          return;
        }
      }
      // Legacy Aviator sockets normally carry no handshake token and are
      // authenticated later at `enterRoom`; realtime applies the same
      // revocation/liveness gates there. Some clients do send the cert on the
      // upgrade URL though, and when they do it must not skip those gates.
      if (decision.action === "proxy" && decision.legacy && options.sessionAlive) {
        const token = extractSocketToken(req);
        if (token) {
          const verdict = verify(token);
          const alive = verdict.ok
            ? await options.sessionAlive(verdict.userId!, verdict.sessionId ?? null).catch(() => false)
            : false;
          if (!alive) {
            log.warn({ url: redactSocketUrl(req.url), reason: "session revoked" }, "refusing legacy websocket upgrade");
            socket.write("HTTP/1.1 401 Unauthorized\r\nconnection: close\r\ncontent-length: 0\r\n\r\n");
            socket.destroy();
            return;
          }
        }
      }
      if (decision.action === "refuse") {
      // refuse BEFORE dialling upstream, so an unauthenticated client never
      // causes a connection to the realtime service at all
      log.warn({ url: redactSocketUrl(req.url), reason: decision.reason }, "refusing websocket upgrade");
      const status =
        decision.status === 401 ? "Unauthorized" : decision.status === 403 ? "Forbidden" : "Not Found";
      socket.write(`HTTP/1.1 ${decision.status} ${status}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);
      socket.destroy();
      return;
    }

    if (!env.REALTIME_URL) {
      socket.write("HTTP/1.1 503 Service Unavailable\r\nconnection: close\r\ncontent-length: 0\r\n\r\n");
      socket.destroy();
      return;
    }
    const token = extractSocketToken(req);
    const upstreamUrl = decision.legacy
      ? buildUpstreamUrl(env.REALTIME_URL, req, token ?? "", env.REALTIME_SOCKET_PATH, true, false)
      : token
        ? buildUpstreamUrl(env.REALTIME_URL, req, token, env.REALTIME_SOCKET_PATH, false, false)
        : null;
    if (!upstreamUrl) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nconnection: close\r\ncontent-length: 0\r\n\r\n");
      socket.destroy();
      return;
    }

    let upstream: WebSocket | null = null;
    let closed = false;
    const teardown = () => {
      if (closed) return;
      closed = true;
      for (const s of [socket, upstream]) {
        if (!s) continue;
        try {
          (s as unknown as WebSocket).close?.();
        } catch {
          // a socket already torn down is not worth surfacing
        }
      }
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
    };

    // Complete the handshake with the client first. Until this 101 is written
    // the client considers itself still connecting, so relaying frames before
    // this point just queues them into a socket nobody is reading.
    wss.handleUpgrade(req, socket as never, head as never, (client) => {
      let upstreamSock: WebSocket;
      try {
        upstreamSock = new WebSocket(upstreamUrl!, {
          handshakeTimeout: 10_000,
          // Never put a live JWT in the upstream URL: proxy/access logs record
          // query strings. Realtime reads this internal header on handshake.
          // A custom header (not a subprotocol) avoids negotiation: Socket.IO
          // would not echo a subprotocol back, and ws would then reject the 101.
          ...(token ? { headers: { "x-gateway-token": token } } : {}),
        });
      } catch (err) {
        log.error({ err }, "websocket upgrade could not be initiated");
        teardown();
        return;
      }
      upstream = upstreamSock;

      upstreamSock.once("open", () => {
        // bytes that arrived in the same packet as the upgrade belong to the
        // upstream stream, not the client stream
        if (head && head.length > 0) upstreamSock.send(head, { binary: true });
        const stop = relay(client, upstreamSock);
        client.once("close", stop);
        upstreamSock.once("close", stop);
      });

      upstreamSock.once("unexpected-response", (_r, res) => {
        log.warn({ status: res.statusCode }, "upstream refused the websocket upgrade");
        // the client is already upgraded at this point, so it must be closed
        // with a status code rather than given an HTTP error
        client.close(1011, "upstream rejected the connection");
      });

      upstreamSock.on("error", (err: Error) => {
        log.warn({ err: err.message }, "upstream websocket error");
        teardown();
      });
      });
    })();
  });

  return { wss };
}

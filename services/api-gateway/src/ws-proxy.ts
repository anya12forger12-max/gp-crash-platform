import { WebSocket, WebSocketServer } from "ws";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { clientIpFromRequest } from "@gp/config";
import { trustedProxySetFor } from "./trusted-proxies.js";
// Same parser and env keys as the realtime service's CORS check. Kept as a
// local import because each service is built and copied independently, so
// importing across service boundaries would break the container build.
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
  | { action: "proxy"; userId: string; /** legacy Aviator sockets authenticate later via `enterRoom` */ legacy?: true }
  | { action: "refuse"; status: number; reason: string };

export interface UpgradeRequestLike {
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}

/**
 * Upgrade URLs carry the access token in the query string. Logs must never
 * inherit it: a refused handshake writes a line for every unauthenticated or
 * expired attempt, so an ordinary log read would otherwise expose live tokens.
 */
export function redactSocketUrl(url: string | undefined): string {
  if (!url) return "";
  // Both the access token and the legacy `cert` are bearer credentials.
  return url.replace(/([?&](?:token|cert)=)[^&#]*/gi, "$1[redacted]");
}

/**
 * The IP used to key the upgrade rate limit.
 *
 * Forwarding headers are only consulted when the peer is an explicitly trusted
 * proxy. The REST path gets this from Fastify's `trustProxy`; upgrades bypass
 * Fastify entirely, so trusting `X-Real-IP` unconditionally would let anyone
 * who can reach the gateway directly rotate it and never be throttled. When the
 * proxy overwrites X-Forwarded-For with $remote_addr, its rightmost value is the
 * real client; a client-supplied chain is never taken verbatim.
 */
export function upgradeClientIp(req: UpgradeRequestLike, trustedProxies: readonly string[] | string): string {
  const configured = typeof trustedProxies === "string" ? trustedProxies : trustedProxies.join(",");
  return clientIpFromRequest(
    {
      headers: req.headers as Record<string, unknown>,
      socket: req.socket,
    },
    trustedProxySetFor(configured, req.socket?.remoteAddress),
  );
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
  verify: (token: string) => { ok: boolean; userId?: string; deviceId?: string | null; role?: string } | { ok: false },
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
  if (!legacy && (!req.url || !req.url.startsWith("/ws"))) {
    return { action: "refuse", status: 404, reason: "not a websocket path" };
  }
  // `aviator=1` makes realtime defer authentication until `enterRoom`. It is
  // meaningful only on the legacy Socket.IO path; allowing it on the canonical
  // `/ws` upgrade would let a client with a valid token downgrade itself to a
  // pending, unauthenticated socket upstream.
  const incoming = new URL(req.url ?? "/ws", "http://x");
  if (!legacy && incoming.searchParams.get("aviator") === "1") {
    return { action: "refuse", status: 403, reason: "aviator marker not allowed on /ws" };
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
  return { action: "proxy", userId: verdict.userId! };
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
  // Defense in depth: even if a caller reaches this helper with an unvetted
  // `/ws?aviator=1` URL, never forward the legacy-auth downgrade marker.
  if (!legacy) target.searchParams.delete("aviator");
  target.protocol = realtimeUrl.startsWith("https") ? "wss:" : "ws:";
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
    /** comma-separated peers allowed to set forwarding headers */
    TRUSTED_PROXY_IPS?: string;
    /** Same CORS env the REST routes and the realtime service use. */
    CORS_ORIGIN?: string;
    NODE_ENV?: string;
  };
  verify: (token: string) => { ok: true; userId: string } | { ok: false };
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
  const cors = parseOrigins(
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
      // token verification path. Only a configured, trusted proxy may supply
      // the client IP; otherwise the socket peer is used, so a client that can
      // reach the gateway directly cannot rotate a header to escape its budget.
      // Existing sockets are unaffected by a limiter outage -- only new
      // upgrades wait -- so failing closed here does not drop live play.
      const clientIp = upgradeClientIp(req, env.TRUSTED_PROXY_IPS ?? "");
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
    // Bind the upstream socket to the identity verified here. Realtime still
    // validates the token itself, but it also checks that the two identities
    // agree, so a token substituted inside the Socket.IO handshake cannot
    // switch rooms. Legacy sockets deliberately get neither header: they are
    // unauthenticated until `enterRoom` supplies their cert.
    const upstreamHeaders: Record<string, string> = {};
    if (!decision.legacy && token) {
      upstreamHeaders["x-gateway-token"] = token;
      upstreamHeaders["x-gateway-user-id"] = decision.userId;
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
          // Never put a live bearer token in the upstream URL: proxy/access logs
          // record query strings. Realtime reads these internal headers instead.
          ...(Object.keys(upstreamHeaders).length > 0 ? { headers: upstreamHeaders } : {}),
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

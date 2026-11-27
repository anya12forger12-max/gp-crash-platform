import { Server, type Socket } from "socket.io";
import {
  parseAviatorCert,
  parseCorsOrigins,
  verifyAviatorToken,
  verifyServiceCredential,
  type BridgeIdentity,
} from "./auth.bridge.js";

export interface BridgeEventMap {
  bettedUserInfo: (data: any) => void;
  myBetState: (data: any) => void;
  myInfo: (data: any) => void;
  gameState: (data: any) => void;
  previousHand: (data: any) => void;
  finishGame: (data: any) => void;
  getBetLimits: (data: any) => void;
  recharge: (data: any) => void;
  error: (data: any) => void;
  success: (data: any) => void;
}

/** Handlers receive the identity verified at handshake, never a request header. */
export type BridgeEventHandler = (data: any, userId: string | null) => void;

export interface BridgeOptions {
  pathPrefix?: string;
  jwtSecret?: string;
  serviceToken?: string;
  corsOrigin?: string | string[];
  /** Service credentials may assert an acting userId; no unauthenticated client can. */
  serviceUserId?: string;
  publicEvents?: readonly (keyof BridgeEventMap)[];
}

const DEFAULT_PUBLIC_EVENTS: ReadonlySet<keyof BridgeEventMap> = new Set([
  "gameState",
  "previousHand",
  "finishGame",
  "getBetLimits",
]);

const userRoom = (userId: string): string => `user:${userId}`;

function handshakeToken(socket: Socket): string | null {
  const fromQuery = parseAviatorCert(socket.handshake.query);
  if (fromQuery) return fromQuery;
  const auth = socket.handshake.auth as Record<string, unknown> | undefined;
  if (typeof auth?.token === "string" && auth.token.length > 0) return auth.token;
  const authorization = socket.handshake.headers.authorization;
  if (typeof authorization === "string" && authorization.startsWith("Bearer ")) {
    return authorization.slice("Bearer ".length).trim();
  }
  return null;
}

export class EventBridge {
  private io: Server;
  private events: Partial<Record<keyof BridgeEventMap, BridgeEventHandler>> = {};
  private authenticatedClients: Map<string, BridgeIdentity> = new Map();
  private readonly jwtSecret: string;
  private readonly serviceToken: string | undefined;
  private readonly serviceUserId: string;
  private readonly publicEvents: ReadonlySet<keyof BridgeEventMap>;

  constructor(httpServer: any, options: BridgeOptions = {}) {
    const {
      pathPrefix = "/bridge",
      jwtSecret = process.env.JWT_ACCESS_SECRET,
      serviceToken = process.env.SERVICE_TOKEN,
      corsOrigin,
      serviceUserId = "service",
      publicEvents,
    } = options;
    this.jwtSecret = jwtSecret ?? "";
    this.serviceToken = serviceToken;
    this.serviceUserId = serviceUserId;
    this.publicEvents = new Set(publicEvents ?? DEFAULT_PUBLIC_EVENTS);

    this.io = new Server(httpServer, {
      // A bridge socket can read game state and private player frames. A wildcard
      // CORS policy would let any site open one, so only the configured SPA
      // origins are allowed.
      cors: { origin: parseCorsOrigins(corsOrigin), methods: ["GET", "POST"] },
      path: pathPrefix,
    });

    this.setupAuth();
    this.setupEventHandlers();
  }

  private setupAuth() {
    this.io.use((socket: Socket, next) => {
      const identity = this.authenticate(socket);
      if (identity) {
        socket.data.user = identity;
        this.authenticatedClients.set(socket.id, identity);
      } else {
        // Public events still work, but every private event on this socket is
        // rejected in handleEvent. No identity is inferred from a header here.
        socket.data.user = null;
      }
      next();
    });
  }

  private authenticate(socket: Socket): BridgeIdentity | null {
    const token = handshakeToken(socket);
    if (token && this.jwtSecret) {
      const verified = verifyAviatorToken(token, this.jwtSecret);
      if (verified) return verified;
    }

    // A service credential is a separate trust boundary: it is only accepted
    // from the service-token field, never from x-user-id / xUserId. The acting
    // userId is taken only after the secret has been verified.
    const auth = socket.handshake.auth as Record<string, unknown> | undefined;
    const serviceToken = auth?.serviceToken ?? socket.handshake.headers["x-service-token"];
    if (verifyServiceCredential(serviceToken, this.serviceToken)) {
      const asserted = typeof auth?.userId === "string" && auth.userId.length > 0 ? auth.userId : this.serviceUserId;
      return { userId: asserted, service: true };
    }
    return null;
  }

  private setupEventHandlers() {
    this.io.on("connection", (socket: Socket) => {
      const identity = socket.data.user as BridgeIdentity | null;
      if (identity) {
        void socket.join(userRoom(identity.userId));
      } else {
        this.authenticatedClients.delete(socket.id);
      }

      // Per-socket, never a global emit: a connecting client must not announce
      // itself (or another user's identity) to every connected player.
      socket.emit("bridge_connected", {
        clientId: socket.id,
        user: identity,
        timestamp: Date.now(),
      });

      const events: (keyof BridgeEventMap)[] = [
        "bettedUserInfo", "myBetState", "myInfo", "gameState", "previousHand",
        "finishGame", "getBetLimits", "recharge", "error", "success",
      ];
      for (const event of events) {
        socket.on(event, (data: any) => this.handleEvent(event, socket, data));
      }
      socket.on("disconnect", () => {
        this.authenticatedClients.delete(socket.id);
      });
    });
  }

  private handleEvent(event: keyof BridgeEventMap, socket: Socket, data: any) {
    const identity = socket.data.user as BridgeIdentity | null;
    const isPublic = this.publicEvents.has(event);
    if (!identity && !isPublic) {
      socket.emit("bridge:error", { code: "UNAUTHORIZED", message: "authentication required" });
      return;
    }
    const userId = identity?.userId ?? null;
    this.events[event]?.(data, userId);

    const echo = { clientId: socket.id, data, timestamp: Date.now() };
    if (isPublic || !userId) {
      // Public frames answer only the sender; a private frame goes to the
      // verified user's room so other sessions of the *same* player see it and
      // nobody else does.
      socket.emit(`bridge:${event}`, echo);
    } else {
      this.io.to(userRoom(userId)).emit(`bridge:${event}`, echo);
    }
  }

  on(event: keyof BridgeEventMap, handler: BridgeEventHandler) {
    this.events[event] = handler;
  }

  getClients(): Map<string, BridgeIdentity> {
    return this.authenticatedClients;
  }

  /**
   * Broadcast a frame to the intended audience only.
   *
   * Public frames are global by definition; private frames require an explicit
   * verified userId. Without that guard a service bug would turn one player's
   * `myInfo` into a platform-wide leak.
   */
  broadcast(event: keyof BridgeEventMap, data: any, userId?: string) {
    if (this.publicEvents.has(event)) {
      this.io.emit(`bridge:${event}`, data);
      return;
    }
    if (!userId) throw new Error(`private bridge event "${event}" requires a userId`);
    this.io.to(userRoom(userId)).emit(`bridge:${event}`, data);
  }
}

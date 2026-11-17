import { Server } from "socket.io";
import { Request, Response } from "express";
import { parseAviatorCert, verifyAviatorToken } from "./auth.bridge";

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

export interface BridgeOptions {
  pathPrefix?: string;
  namespace?: string;
}

export class EventBridge {
  private io: Server;
  private events: Record<string, (data: any) => void> = {};
  private authenticatedClients: Map<string, any> = new Map();

  constructor(httpServer: any, options: BridgeOptions = {}) {
    const { pathPrefix = "/bridge", namespace } = options;
    this.io = new Server(httpServer, {
      cors: { origin: "*", methods: ["GET", "POST"] },
      path: pathPrefix,
    });

    this.setupAuth();
    this.setupEventHandlers();
  }

  private setupAuth() {
    this.io.use((socket: any, next: any) => {
      // Support both auth styles
      const cert = this.parseAviatorCert(socket.handshake.query);
      const headerToken = socket.handshake.auth?.xUserId ||
                         socket.handshake.headers?.["x-user-id"];

      if (cert) {
        const user = this.verifyAviatorToken(cert);
        if (user) {
          socket.data.user = user;
          return next();
        }
      }

      if (headerToken) {
        socket.data.user = { userId: headerToken };
        return next();
      }

      // Allow unauthenticated connections for public events
      socket.data.user = null;
      next();
    });
  }

  private parseAviatorCert(query: any): string | null {
    try {
      const params = new URLSearchParams(query.cert as string);
      return params.get("cert");
    } catch {
      return null;
    }
  }

  private verifyAviatorToken(cert: string): any | null {
    try {
      return verifyAviatorToken(cert);
    } catch {
      return null;
    }
  }

  private setupEventHandlers() {
    this.io.on("connection", (socket: any) => {
      const user = socket.data.user;

      // Register all aviator-crash compatible event handlers
      this.io.emit("bridge_connected", {
        clientId: socket.id,
        user: socket.data.user,
        timestamp: Date.now(),
      });

      socket.on("bettedUserInfo", (data: any) => this.handleEvent("bettedUserInfo", socket, data));
      socket.on("myBetState", (data: any) => this.handleEvent("myBetState", socket, data));
      socket.on("myInfo", (data: any) => this.handleEvent("myInfo", socket, data));
      socket.on("gameState", (data: any) => this.handleEvent("gameState", socket, data));
      socket.on("previousHand", (data: any) => this.handleEvent("previousHand", socket, data));
      socket.on("finishGame", (data: any) => this.handleEvent("finishGame", socket, data));
      socket.on("getBetLimits", (data: any) => this.handleEvent("getBetLimits", socket, data));
      socket.on("recharge", (data: any) => this.handleEvent("recharge", socket, data));
      socket.on("error", (data: any) => this.handleEvent("error", socket, data));
      socket.on("success", (data: any) => this.handleEvent("success", socket, data));
    });
  }

  private handleEvent(event: keyof BridgeEventMap, socket: any, data: any) {
    const handler = this.events[event];
    if (handler) {
      handler(data);
    }
    // Echo back with client id
    this.io.emit(`bridge:${event}`, {
      clientId: socket.id,
      data,
      timestamp: Date.now(),
    });
  }

  on(event: keyof BridgeEventMap, handler: (data: any) => void) {
    this.events[event] = handler;
  }

  getClients(): Map<string, any> {
    return this.authenticatedClients;
  }

  broadcast(event: keyof BridgeEventMap, data: any) {
    this.io.emit(`bridge:${event}`, data);
  }
}
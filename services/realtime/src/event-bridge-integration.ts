/**
 * EventBridge Integration for the Realtime Service
 * 
 * Bridges aviator-crash Socket.io clients to the gaming platform.
 * Connects to the existing Socket.io instance and maps events.
 * 
 * Uses local event-bridge service files directly to avoid workspace alias issues.
 */

import { Server, Socket } from "socket.io";
import { EventBridge } from "./event-bridge/src/index";
import { parseAviatorCert, verifyAviatorToken } from "./event-bridge/src/auth.bridge";
import { mapAviatorState, mapBetToAviator } from "./event-bridge/src/state.adapter";
import type { ContextDataType } from "@gp/shared-types";
import { publish } from "@gp/event-bus";

/**
 * Map aviator-crash event names to gaming platform event handlers
 */
interface AviatorEventHandler {
  (socket: Socket, data: any, user: any): void;
}

/**
 * Integration class that wires EventBridge into the realtime service
 */
export class EventBridgeIntegration {
  private bridge: EventBridge;
  private userSockets: Map<string, Set<string>> = new Map(); // userId -> socketIds

  constructor(httpServer: any) {
    this.bridge = new EventBridge(httpServer);

    // Set up event handlers that bridge aviator-crash events to platform
    this.setupEventHandlers();
  }

  private setupEventHandlers() {
    // Register all aviator-crash compatible event handlers
    // These will be called when events come from aviator-crash clients
    // and will be mapped to gaming platform format
    // @ts-expect-error - events are dynamically registered
    this.bridge.on("bettedUserInfo", this.handleBettedUserInfo.bind(this));
    // @ts-expect-error - events are dynamically registered
    this.bridge.on("myBetState", this.handleMyBetState.bind(this));
    // @ts-expect-error - events are dynamically registered
    this.bridge.on("myInfo", this.handleMyInfo.bind(this));
    // @ts-expect-error - events are dynamically registered
    this.bridge.on("gameState", this.handleGameState.bind(this));
    // @ts-expect-error - events are dynamically registered
    this.bridge.on("previousHand", this.handlePreviousHand.bind(this));
    // @ts-expect-error - events are dynamically registered
    this.bridge.on("finishGame", this.handleFinishGame.bind(this));
    // @ts-expect-error - events are dynamically registered
    this.bridge.on("getBetLimits", this.handleGetBetLimits.bind(this));
    // @ts-expect-error - events are dynamically registered
    this.bridge.on("recharge", this.handleRecharge.bind(this));
    // @ts-expect-error - events are dynamically registered
    this.bridge.on("error", this.handleError.bind(this));
    // @ts-expect-error - events are dynamically registered
    this.bridge.on("success", this.handleSuccess.bind(this));
  }

  /** Connect the bridge to the realtime service's Socket.io */
  attachToIo(io: Server) {
    this.bridge.io = io; // Replace the dummy server with real one

    io.use((socket: any, next: any) => {
      // Support both auth styles from EventBridge
      const cert = this.parseAviatorCert(socket.handshake.query);
      const headerToken = socket.handshake.auth?.xUserId ||
                         socket.handshake.headers?.[ "x-user-id"];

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

      // Allow unauthenticated for public events
      socket.data.user = null;
      next();
    });

    // Handle all aviator-crash events on connection
    io.on("connection", (socket: any) => {
      const user = socket.data.user;
      const userId = user?.userId;

      // Track which sockets belong to which user
      if (userId) {
        if (!this.userSockets.has(userId)) {
          this.userSockets.set(userId, new Set());
        }
        this.userSockets.get(userId)!.add(socket.id);
      }

      // Echo bridge connected event
      this.bridge.io.emit("bridge_connected", {
        clientId: socket.id,
        user: socket.data.user,
        timestamp: Date.now(),
      });

      // Register all aviator-crash event handlers
      // @ts-expect-error - dynamic event registration
      this.bridge.io.on("bettedUserInfo", (data: any) => this.handleSocketEvent("bettedUserInfo", socket, data));
      // @ts-expect-error - dynamic event registration
      this.bridge.io.on("myBetState", (data: any) => this.handleSocketEvent("myBetState", socket, data));
      // @ts-expect-error - dynamic event registration
      this.bridge.io.on("myInfo", (data: any) => this.handleSocketEvent("myInfo", socket, data));
      // @ts-expect-error - dynamic event registration
      this.bridge.io.on("gameState", (data: any) => this.handleSocketEvent("gameState", socket, data));
      // @ts-expect-error - dynamic event registration
      this.bridge.io.on("previousHand", (data: any) => this.handleSocketEvent("previousHand", socket, data));
      // @ts-expect-error - dynamic event registration
      this.bridge.io.on("finishGame", (data: any) => this.handleSocketEvent("finishGame", socket, data));
      // @ts-expect-error - dynamic event registration
      this.bridge.io.on("getBetLimits", (data: any) => this.handleSocketEvent("getBetLimits", socket, data));
      // @ts-expect-error - dynamic event registration
      this.bridge.io.on("recharge", (data: any) => this.handleSocketEvent("recharge", socket, data));
      // @ts-expect-error - dynamic event registration
      this.bridge.io.on("error", (data: any) => this.handleSocketEvent("error", socket, data));
      // @ts-expect-error - dynamic event registration
      this.bridge.io.on("success", (data: any) => this.handleSocketEvent("success", socket, data));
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

  private handleSocketEvent(event: string, socket: any, data: any) {
    const user = socket.data.user;
    this.handleEvent(event, socket, data, user);
  }

  private handleEvent(event: string, socket: any, data: any, user: any | null) {
    switch (event) {
      case "bettedUserInfo": {
        // Map aviator state and publish to event bus
        const platformState: ContextDataType = mapAviatorState(data as any);
        if (user?.userId) {
          try {
            publish("wallet.updated", {
              userId: user.userId,
              balance: platformState.userInfo.balance,
              direction: "update",
              amount: platformState.userInfo.balance.toString(),
              at: Date.now(),
            });
          } catch (err) {
            console.error("[EventBridge] Failed to publish state update:", err);
          }
        }
        // Echo back with platform mapping
        this.bridge.io.emit(`bridge:${event}`, {
          clientId: socket.id,
          data: platformState,
          timestamp: Date.now(),
        });
        break;
      }

      case "myBetState": {
        const mappedBet = mapBetToAviator(data as any);
        if (user?.userId) {
          try {
            publish("bet.placed", {
              userId: user.userId,
              amount: mappedBet.betAmount,
              roundId: mappedBet.target?.toString() ?? "",
              game: "crash",
              idempotencyKey: `eb-${Date.now()}-${user.userId}`,
              at: Date.now(),
            });
          } catch (err) {
            console.error("[EventBridge] Failed to publish bet update:", err);
          }
        }
        this.bridge.io.emit(`bridge:${event}`, {
          clientId: socket.id,
          data: mappedBet,
          timestamp: Date.now(),
        });
        break;
      }

      case "myInfo": {
        this.bridge.io.emit(`bridge:${event}`, {
          clientId: socket.id,
          data,
          timestamp: Date.now(),
        });
        break;
      }

      case "gameState": {
        const platformState: ContextDataType = mapAviatorState(data as any);
        if (user?.userId) {
          try {
            publish("wallet.updated", {
              userId: user.userId,
              balance: platformState.userInfo.balance,
              direction: "update",
              amount: platformState.userInfo.balance.toString(),
              at: Date.now(),
            });
          } catch (err) {
            console.error("[EventBridge] Failed to publish state update:", err);
          }
        }
        this.bridge.io.emit(`bridge:${event}`, {
          clientId: socket.id,
          data: platformState,
          timestamp: Date.now(),
        });
        break;
      }

      case "previousHand": {
        this.bridge.io.emit(`bridge:${event}`, {
          clientId: socket.id,
          data,
          timestamp: Date.now(),
        });
        break;
      }

      case "finishGame": {
        this.bridge.io.emit(`bridge:${event}`, {
          clientId: socket.id,
          data,
          timestamp: Date.now(),
        });
        break;
      }

      case "getBetLimits": {
        this.bridge.io.emit(`bridge:${event}`, {
          clientId: socket.id,
          data,
          timestamp: Date.now(),
        });
        break;
      }

      case "recharge": {
        this.bridge.io.emit(`bridge:${event}`, {
          clientId: socket.id,
          data,
          timestamp: Date.now(),
        });
        break;
      }

      case "error": {
        this.bridge.io.emit(`bridge:${event}`, {
          clientId: socket.id,
          data,
          timestamp: Date.now(),
        });
        break;
      }

      case "success": {
        this.bridge.io.emit(`bridge:${event}`, {
          clientId: socket.id,
          data,
          timestamp: Date.now(),
        });
        break;
      }
    }
  }

  /** Get all sockets for a user */
  getSockets(userId: string): Set<string> | undefined {
    return this.userSockets.get(userId);
  }

  /** Broadcast to all connected aviator-crash clients */
  broadcast(event: string, data: any) {
    this.bridge.broadcast(event, data);
  }
}
import { Server as HttpServer } from "node:http";
import { Server as IOServer, type Socket } from "socket.io";
import { createServer } from "node:http";
import jwt from "jsonwebtoken";
import { z } from "zod";

const JoinRoomSchema = z.object({
  room: z.string().min(1).max(64),
});

export interface UserContext {
  userId: string;
  username: string;
}

export interface AuthedSocket extends Socket {
  user?: UserContext;
}

export interface RealtimeService {
  io: IOServer;
  httpServer: HttpServer;
  close: () => Promise<void>;
}

export function createRealtimeService(jwtAccessSecret: string): RealtimeService {
  const httpServer = createServer();
  const io = new IOServer(httpServer, {
    cors: { origin: true },
    transports: ["websocket", "polling"],
    pingTimeout: 20_000,
    pingInterval: 25_000,
  });

  // Middleware: authenticate socket connections using JWT from query param or header
  io.use((socket: AuthedSocket, next) => {
    const token =
      socket.handshake.auth?.token ||
      socket.handshake.headers.authorization?.replace("Bearer ", "");
    if (!token) {
      return next(new Error("missing authentication token"));
    }
    try {
      const payload = verifySocketToken(token, jwtAccessSecret);
      if (!payload) {
        return next(new Error("invalid authentication token"));
      }
      socket.user = payload;
      next();
    } catch {
      next(new Error("authentication failed"));
    }
  });

  io.on("connection", (socket: AuthedSocket) => {
    const user = socket.user!;

    // Join a room (game session or chat room)
    socket.on("join:room", (data: { room: string }, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const parsed = JoinRoomSchema.safeParse(data);
      if (!parsed.success) {
        ack?.({ ok: false, error: "invalid room" });
        return;
      }
      socket.join(parsed.data.room);
      socket.to(parsed.data.room).emit("user:joined", {
        room: parsed.data.room,
        userId: user.userId,
        username: user.username,
        at: new Date().toISOString(),
      });
      ack?.({ ok: true });
    });

    // Leave a room
    socket.on("leave:room", (data: { room: string }, ack?: (res: { ok: boolean }) => void) => {
      socket.leave(data.room);
      socket.to(data.room).emit("user:left", {
        room: data.room,
        userId: user.userId,
        username: user.username,
        at: new Date().toISOString(),
      });
      ack?.({ ok: true });
    });

    // Send a chat message to a room
    socket.on(
      "chat:message",
      (data: { room: string; content: string }, ack?: (res: { ok: boolean; error?: string }) => void) => {
        if (!data.room || !data.content) {
          ack?.({ ok: false, error: "room and content required" });
          return;
        }
        const message = {
          id: socket.id + "-" + Date.now(),
          room: data.room,
          userId: user.userId,
          username: user.username,
          content: data.content,
          createdAt: new Date().toISOString(),
        };
        io.to(data.room).emit("chat:message", message);
        ack?.({ ok: true });
      },
    );

    // Typing indicator
    socket.on("chat:typing", (data: { room: string; typing: boolean }) => {
      socket.to(data.room).emit("chat:typing", {
        room: data.room,
        userId: user.userId,
        username: user.username,
        typing: data.typing,
      });
    });

    // Disconnect
    socket.on("disconnect", () => {
      // Socket.io automatically leaves all rooms on disconnect
    });
  });

  const close = async () => {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  };

  return { io, httpServer, close };
}

/**
 * A socket is a second door into the platform, so the handshake uses the same
 * signature check as the REST gateway. Decoding the payload without verifying
 * its signature let anyone mint a token for any player.
 */
function verifySocketToken(token: string, secret: string): UserContext | null {
  try {
    const decoded = jwt.verify(token, secret, { algorithms: ["HS256"] });
    if (typeof decoded === "string") return null;
    const { userId, username } = decoded as jwt.JwtPayload;
    if (typeof userId !== "string" || typeof username !== "string" || !userId || !username) {
      return null;
    }
    return { userId, username };
  } catch {
    return null;
  }
}

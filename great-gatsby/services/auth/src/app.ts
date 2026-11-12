import { randomUUID } from "node:crypto";
import { z } from "zod";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";

import { type AuthEnv } from "./env.js";
import { getPool, closePool, createUser, getUserByEmail, getUserByUsername, getUserById } from "./db.js";
import { hashPassword, verifyPassword, generateRefreshToken, hashRefreshToken } from "./crypto.js";

const RegisterSchema = z.object({
  username: z.string().min(3).max(32),
  email: z.string().email(),
  password: z.string().min(8).max(128),
});

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

type JWTPayload = {
  userId: string;
  username: string;
};

async function authenticate(req: FastifyRequest, app: FastifyInstance): Promise<JWTPayload | null> {
  // Allow unauthenticated access to auth routes
  if (req.routerPath === "/v1/auth/register" || req.routerPath === "/v1/auth/login") {
    return null;
  }
  try {
    const token = req.headers.authorization?.replace("Bearer ", "");
    if (!token) return null;
    return await app.jwt.verify<JWTPayload>(token);
  } catch {
    return null;
  }
}

export async function buildAuthService(env: AuthEnv): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: env.LOG_LEVEL ?? "info" } });

  await app.register(cors, { origin: env.CORS_ORIGIN?.split(",") ?? ["http://localhost:5173"] });
  await app.register(jwt, {
    secret: env.JWT_ACCESS_SECRET,
    sign: { expiresIn: Math.floor(env.JWT_ACCESS_TTL_MS / 1000) },
  });

  // ---------- register ----------
  app.post("/v1/auth/register", async (req, reply) => {
    const parsed = RegisterSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }
    const { username, email, password } = parsed.data;

    const pool = getPool(env.DATABASE_URL);

    // username and email must be unique
    const existingByEmail = await getUserByEmail(pool, email);
    if (existingByEmail) {
      return reply.code(409).send({ error: "DUPLICATE_EMAIL", message: "email already registered" });
    }
    const existingByUsername = await getUserByUsername(pool, username);
    if (existingByUsername) {
      return reply.code(409).send({ error: "DUPLICATE_USERNAME", message: "username already taken" });
    }

    const id = randomUUID();
    const passwordHash = await hashPassword(password);
    const user = await createUser(pool, { id, username, email, password_hash: passwordHash });

    const accessToken = app.jwt.sign({ userId: user.id, username: user.username });
    const refreshToken = generateRefreshToken();
    const refreshTokenHash = await hashRefreshToken(refreshToken);

    // Store refresh token hash
    await pool.query(
      `INSERT INTO refresh_tokens (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '7 days')
       ON CONFLICT (user_id) DO UPDATE SET token_hash = $2, expires_at = NOW() + INTERVAL '7 days'`,
      [user.id, refreshTokenHash],
    );

    return reply.code(201).send({
      user: { id: user.id, username: user.username, email: user.email },
      accessToken,
      refreshToken,
    });
  });

  // ---------- login ----------
  app.post("/v1/auth/login", async (req, reply) => {
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }
    const { email, password } = parsed.data;

    const pool = getPool(env.DATABASE_URL);
    const user = await getUserByEmail(pool, email);
    if (!user) {
      return reply.code(401).send({ error: "INVALID_CREDENTIALS", message: "invalid email or password" });
    }

    const valid = await verifyPassword(password, user.password_hash);
    if (!valid) {
      return reply.code(401).send({ error: "INVALID_CREDENTIALS", message: "invalid email or password" });
    }

    const accessToken = app.jwt.sign({ userId: user.id, username: user.username });
    const refreshToken = generateRefreshToken();
    const refreshTokenHash = await hashRefreshToken(refreshToken);

    await pool.query(
      `INSERT INTO refresh_tokens (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '7 days')
       ON CONFLICT (user_id) DO UPDATE SET token_hash = $2, expires_at = NOW() + INTERVAL '7 days'`,
      [user.id, refreshTokenHash],
    );

    return reply.send({
      user: { id: user.id, username: user.username, email: user.email },
      accessToken,
      refreshToken,
    });
  });

  // ---------- verify (protected route for clients to check auth) ----------
  app.get("/v1/auth/me", async (req, reply) => {
    const user = await authenticate(req, app);
    if (!user) {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "missing or invalid bearer token" });
    }
    const pool = getPool(env.DATABASE_URL);
    const dbUser = await getUserById(pool, user.userId);
    if (!dbUser) {
      return reply.code(404).send({ error: "USER_NOT_FOUND", message: "user not found" });
    }
    return reply.send({ user: { id: dbUser.id, username: dbUser.username, email: dbUser.email } });
  });

  // ---------- refresh ----------
  app.post("/v1/auth/refresh", async (req, reply) => {
    const { refreshToken } = z.object({ refreshToken: z.string() }).parse(req.body);
    const pool = getPool(env.DATABASE_URL);
    const refreshTokenHash = await hashRefreshToken(refreshToken);

    const result = await pool.query(
      `SELECT user_id FROM refresh_tokens WHERE token_hash = $1 AND expires_at > NOW()`,
      [refreshTokenHash],
    );
    if (result.rows.length === 0) {
      return reply.code(401).send({ error: "INVALID_REFRESH_TOKEN", message: "refresh token invalid or expired" });
    }

    const userId = result.rows[0].user_id;
    const user = await getUserById(pool, userId);
    if (!user) {
      return reply.code(404).send({ error: "USER_NOT_FOUND", message: "user not found" });
    }

    const accessToken = app.jwt.sign({ userId: user.id, username: user.username });
    return reply.send({ accessToken, user: { id: user.id, username: user.username, email: user.email } });
  });

  app.addHook("onClose", async () => {
    await closePool();
  });

  return app;
}

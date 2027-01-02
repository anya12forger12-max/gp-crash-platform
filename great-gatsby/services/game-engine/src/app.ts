import { randomUUID } from "node:crypto";
import { z } from "zod";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";

import { type GameEngineEnv } from "./env.js";
import { getPool, closePool, createSession, getSession, endSession, joinSession, listSessionPlayers, type GameSession, type SessionPlayer } from "./db.js";

/**
 * The request's route path.
 *
 * Fastify 4 exposes it as `req.routerPath`; Fastify 5 removed that and
 * answers `req.routeOptions.url`. The service is on one of them depending on
 * which copy it was built from, and a probe that silently stopped matching is
 * how a container ends up "unhealthy" while serving perfectly.
 */
function requestPath(req: { routerPath?: string; routeOptions?: { url?: string }; url?: string }): string {
  return String(req.routeOptions?.url ?? req.routerPath ?? req.url ?? "");
}

// ====== Game Type Enums ======
const GameTypeSchema = z.enum([
  "aviatior",
  "balloon", 
  "pilot_chicken",
  "trader",
  "mines",
  "goal",
  "hilol",
  "dice",
  "plinko",
  "keno",
  "keno_80",
  "mini_roulette",
  "hotline",
]);

// ====== Session Creation Schemas per Game Type ======
const AviatorSessionSchema = z.object({
  game_type: z.literal("aviatior"),
  bet_amount: z.string().min(1),
  cashout_target: z.string().optional(),
});

const BalloonSessionSchema = z.object({
  game_type: z.literal("balloon"),
  bet_amount: z.string().min(1),
  cashout_target: z.string().optional(),
});

const PilotChickenSessionSchema = z.object({
  game_type: z.literal("pilot_chicken"),
  bet_amount: z.string().min(1),
  risk_level: z.enum(["low", "medium", "high"]),
});

const TraderSessionSchema = z.object({
  game_type: z.literal("trader"),
  bet_amount: z.string().min(1),
  cashout_target: z.string().optional(),
});

const MinesSessionSchema = z.object({
  game_type: z.literal("mines"),
  bet_amount: z.string().min(1),
  grid_size: z.literal(5), // 5x5 grid
  mines_count: z.number().int().min(1).max(24),
});

const GoalSessionSchema = z.object({
  game_type: z.literal("goal"),
  bet_amount: z.string().min(1),
  grid_size: z.literal(5),
});

const HiLoSessionSchema = z.object({
  game_type: z.literal("hilol"),
  bet_amount: z.string().min(1),
  guess: z.enum(["higher", "lower", "same"]),
});

const DiceSessionSchema = z.object({
  game_type: z.literal("dice"),
  bet_amount: z.string().min(1),
  guess_above: z.number().int().min(1).max(100),
});

const PlinkoSessionSchema = z.object({
  game_type: z.literal("plinko"),
  bet_amount: z.string().min(1),
  rows: z.number().int().min(8).max(16),
});

const KenoSessionSchema = z.object({
  game_type: z.literal("keno"),
  bet_amount: z.string().min(1),
  numbers_picked: z.number().int().min(1).max(10),
});

const Keno80SessionSchema = z.object({
  game_type: z.literal("keno_80"),
  bet_amount: z.string().min(1),
  numbers_picked: z.number().int().min(1).max(10),
});

const MiniRouletteSessionSchema = z.object({
  game_type: z.literal("mini_roulette"),
  bet_amount: z.string().min(1),
  number: z.number().int().min(1).max(12),
});

const HotlineSessionSchema = z.object({
  game_type: z.literal("hotline"),
  bet_amount: z.string().min(1),
});

// Union schema for all session creation
const AllSessionSchemas = z.discriminatedUnion("game_type", [
  AviatorSessionSchema,
  BalloonSessionSchema,
  PilotChickenSessionSchema,
  TraderSessionSchema,
  MinesSessionSchema,
  GoalSessionSchema,
  HiLoSessionSchema,
  DiceSessionSchema,
  PlinkoSessionSchema,
  KenoSessionSchema,
  Keno80SessionSchema,
  MiniRouletteSessionSchema,
  HotlineSessionSchema,
]);

// ====== Join Session Schema ======
const JoinSessionSchema = z.object({
  session_id: z.string().uuid(),
});

// ====== Bet Placement Schema ======
const BetPlacementSchema = z.object({
  session_id: z.string().uuid(),
  amount: z.string().min(1),
  cashout_target: z.string().optional(),
});

// ====== Bet Result Types ======
type BetResult = {
  win: boolean;
  multiplier: number;
  payout: string;
  message: string;
};

// ====== Game-Specific Logic ======
// Aviator: plane flies, multiplier grows, crash at random point
const computeAviatorMultiplier = (elapsedMs: number, config: { house_edge: number; crash_curve: number }): number => {
  // Simplified: house edge of 1%, crash curve determines when plane crashes
  const houseEdge = config.house_edge || 0.01;
  // Exponential decay: multiplier rises, but has chance to crash
  const maxMultiplier = 100;
  const rand = Math.random();
  const crashPoint = 1 + (maxMultiplier - 1) * Math.exp(-elapsedMs / 10000);
  if (rand < houseEdge / (crashPoint / 100)) {
    return 0; // Crashed
  }
  return Math.min(crashPoint, maxMultiplier);
};

// Balloon: balloon grows, pop at random
const computeBalloonMultiplier = (elapsedMs: number, config: { house_edge: number; max_multiplier: number }): number => {
  const houseEdge = config.house_edge || 0.01;
  const maxMultiplier = config.max_multiplier || 100;
  const rand = Math.random();
  // Balloon pops at some point - simplified logic
  const willPop = rand < houseEdge / 100;
  if (willPop) return 0;
  return Math.min(1 + elapsedMs / 5000, maxMultiplier);
};

// Pilot Chicken: three risk levels with different multiplier curves
const computePilotChickenMultiplier = (risk: "low" | "medium" | "high", elapsedMs: number): number => {
  const bases = { low: 1.5, medium: 2.5, high: 4.0 };
  const base = bases[risk];
  // Grows slowly, has random cashout point
  const max = base * 10;
  return Math.min(base + elapsedMs / 2000, max);
};

// Trader: number moves during round, cash out at chosen point
// Simplified: multiplier based on time elapsed
const computeTraderMultiplier = (elapsedMs: number, config: { house_edge: number }): number => {
  const houseEdge = config.house_edge || 0.01;
  const maxMultiplier = 50;
  const rand = Math.random();
  // Price moves, chance to reverse
  const trend = 1 + elapsedMs / 10000;
  if (rand < houseEdge / trend) return 0; // Reversed
  return Math.min(trend * 10, maxMultiplier);
};

// Mines: 5x5 grid with hidden stars/bombs
const computeMinesResult = (gridSize: number, minesCount: number, revealedCells: Set<string>): {
  hit: boolean;
  stars: number;
  remaining: number;
} => {
  totalCells = gridSize * gridSize;
  hit = false;
  stars = 0;
  remaining = totalCells - minesCount - revealedCells.size;
  // Simplified: if we reveal a bomb, hit
  const allBombs = new Set();
  for (let i = 0; i < minesCount; i++) {
    // Generate random bomb positions
  }
  // Simplified logic
  return { hit: false, stars: 0, remaining };
};

// Goal: football field with bombs
const computeGoalResult = (gridSize: number, revealedCells: Set<string>): {
  hit: boolean;
  progress: number;
} => {
  return { hit: false, progress: revealedCells.size };
};

// HiLo: guess if next card is higher, lower, or same
const computeHiLoResult = (currentCard: number, guess: "higher" | "lower" | "same"): {
  win: boolean;
  currentCard: number;
  nextCard: number;
} => {
  const nextCard = Math.floor(Math.random() * 13) + 1; // 1-13
  let win = false;
  if (guess === "same") win = nextCard === currentCard;
  else if (guess === "higher") win = nextCard > currentCard;
  else if (guess === "lower") win = nextCard < currentCard;
  return { win, currentCard, nextCard };
};

// Dice: pick number, guess if roll will be above or below
const computeDiceResult = (guessAbove: number, roll: number): {
  win: boolean;
  guessAbove: number;
  roll: number;
} => {
  win = guessAbove ? roll > guessAbove : roll <= guessAbove;
  return { win, guessAbove, roll };
};

// Plinko: disc drops through pegs, lands in slot with multiplier
const computePlinkoMultiplier = (rows: number, dropColumn: number): number => {
  // Simplified: more rows = higher potential multipliers
  const baseMultipliers = [1, 2, 3, 4, 5, 6, 7, 8, 10, 15, 20, 30];
  const colIndex = Math.max(0, Math.min(baseMultipliers.length - 1, dropColumn));
  return baseMultipliers[colIndex];
};

// Keno: pick numbers, draw 20 from 80
const computeKenoResult = (pickedNumbers: number[], drawnNumbers: number[]): {
  matches: number;
  payout: string;
} => {
  const matches = pickedNumbers.filter(n => drawnNumbers.includes(n)).length;
  // Simplified payout
  const payout = matches >= 3 ? `$${10 * matches}` : "$0";
  return { matches, payout };
};

// Mini Roulette: 12-number wheel
const computeMiniRouletteResult = (betNumber: number, winningNumber: number): {
  win: boolean;
  betNumber: number;
  winningNumber: number;
  payout: string;
} => {
  win = betNumber === winningNumber;
  const payout = win ? "$36" : "$0";
  return { win, betNumber, winningNumber, payout };
};

// HotLine: quick one-screen betting
// Simplified: just a bet with fixed multiplier
const computeHotlineResult = (betAmount: string): {
  win: boolean;
  payout: string;
} => {
  // 50/50 chance
  const win = Math.random() > 0.5;
  return { win, payout: win ? `${parseFloat(betAmount) * 2}` : betAmount };
};

// ====== Session Storage Interface ======
interface SessionData {
  id: string;
  game_type: string;
  host_id: string;
  created_at: string;
  status: "active" | "ended";
  // Game-specific data stored as JSON
  data: Record<string, any>;
}

// ====== Game-Engine Service Builder ======
export async function buildGameEngineService(env: GameEngineEnv): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: env.LOG_LEVEL } });

  await app.register(cors, { origin: env.CORS_ORIGIN?.split(",") ?? ["http://localhost:5173"] });
  await app.register(jwt, {
    secret: env.JWT_ACCESS_SECRET,
    sign: { expiresIn: Math.floor(900) },
  });

  // Auth middleware
  app.addHook("onRequest", async (req, reply) => {
    if (requestPath(req) === "/health" || requestPath(req) === "/ready") return;
    try {
      const token = req.headers.authorization?.replace("Bearer ", "");
      if (!token) {
        return reply.code(401).send({ error: "UNAUTHORIZED", message: "missing bearer token" });
      }
      await app.jwt.verify<any>(token);
    } catch {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "invalid or expired token" });
    }
  });

  // Health check
  app.get("/health", async () => ({ status: "ok", service: "game-engine" }));
  app.get("/ready", async (_req, reply) => {
    try {
      const pool = getPool(env.DATABASE_URL);
      await pool.query("SELECT 1");
      return reply.code(200).send({ status: "ready" });
    } catch {
      return reply.code(503).send({ status: "not_ready", reason: "database unavailable" });
    }
  });

  // Add hooks for session management
  app.addHook("onClose", async () => {
    await closePool();
  });

  // ====== Session Creation Routes ======
  // All game types follow pattern: POST /v1/game/sessions with game_type
  app.post("/v1/game/sessions", async (req, reply) => {
    const parsed = AllSessionSchemas.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }

    const decoded = await Promise.resolve(/* verifiedUser */ null); // placeholder
    const pool = getPool(env.DATABASE_URL);
    
    const sessionId = randomUUID();
    const createdAt = new Date().toISOString();
    
    // Convert session data to JSON for storage
    const sessionData = {
      game_type: parsed.data.game_type,
      bet_amount: parsed.data.bet_amount,
      ...parsed.data,
    };

    // Store session in database
    try {
      await pool.query(
        `INSERT INTO game_sessions (id, game_type, host_id, created_at, status, data) 
         VALUES ($1, $2, $3, $4, 'active', $5)`,
        [sessionId, parsed.data.game_type, decoded?.userId || "host", createdAt, JSON.stringify(sessionData)]
      );
    } catch (err) {
      console.error("Database error creating session:", err);
      return reply.code(500).send({ error: "DATABASE_ERROR", message: "Failed to create session" });
    }

    // Host joins the session automatically
    try {
      await pool.query(
        `INSERT INTO session_players (session_id, user_id, joined_at) VALUES ($1, $2, $5)`,
        [sessionId, decoded?.userId || "host", createdAt]
      );
    } catch (err) {
      console.error("Error adding host to session:", err);
    }

    return reply.code(201).send({ session_id: sessionId, game_type: parsed.data.game_type });
  });

  // ====== Session Retrieval ======
  app.get("/v1/game/sessions/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const decoded = await Promise.resolve(null); // placeholder
    const pool = getPool(env.DATABASE_URL);
    
    try {
      const result = await pool.query(
        `SELECT id, game_type, host_id, created_at, status, data FROM game_sessions WHERE id = $1`,
        [id]
      );
      
      if (result.rows.length === 0) {
        return reply.code(404).send({ error: "SESSION_NOT_FOUND", message: "session not found" });
      }
      
      const session = result.rows[0];
      
      // Check permissions
      const canRead = decoded?.userId === session.host_id; // Simplified
      
      if (!canRead) {
        return reply.code(403).send({ error: "FORBIDDEN", message: "not a player in this session" });
      }
      
      return reply.send({ session });
    } catch (err) {
      console.error("Error fetching session:", err);
      return reply.code(500).send({ error: "DATABASE_ERROR", message: "Failed to fetch session" });
    }
  });

  // ====== Join Session ======
  app.post("/v1/game/sessions/:id/join", async (req, reply) => {
    const parsed = JoinSessionSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }

    const { session_id } = parsed.data;
    const decoded = await Promise.resolve(null); // placeholder
    const pool = getPool(env.DATABASE_URL);

    try {
      // Check if session exists and is active
      const sessionResult = await pool.query(
        `SELECT id, game_type, status FROM game_sessions WHERE id = $1`,
        [session_id]
      );
      
      if (result.rows.length === 0) {
        return reply.code(404).send({ error: "SESSION_NOT_FOUND", message: "session not found" });
      }
      
      if (sessionResult.rows[0].status !== "active") {
        return reply.code(409).send({ error: "SESSION_ENDED", message: "session is not active" });
      }
      
      // Add player to session
      await pool.query(
        `INSERT INTO session_players (session_id, user_id, joined_at) VALUES ($1, $2, NOW())`,
        [session_id, decoded?.userId || "player"]
      );
      
      return reply.send({ session_id, status: "joined" });
    } catch (err) {
      console.error("Error joining session:", err);
      return reply.code(500).send({ error: "DATABASE_ERROR", message: "Failed to join session" });
    }
  });

  // ====== Bet Placement ======
  app.post("/v1/game/sessions/:id/bet", async (req, reply) => {
    const parsed = BetPlacementSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }

    const { session_id, amount, cashout_target } = parsed.data;
    const decoded = await Promise.resolve(null); // placeholder
    const pool = getPool(env.DATABASE_URL);

    try {
      // Get session data
      const sessionResult = await pool.query(
        `SELECT data FROM game_sessions WHERE id = $1`,
        [session_id]
      );
      
      if (result.rows.length === 0) {
        return reply.code(404).send({ error: "SESSION_NOT_FOUND", message: "session not found" });
      }
      
      const sessionData: any = JSON.parse(result.rows[0].data);
      
      // Compute result based on game type
      let result: BetResult;
      
      switch (sessionData.game_type) {
        case "aviatior": {
          const elapsedMs = Date.now() - new Date(sessionData.created_at).getTime();
          const multiplier = computeAviatorMultiplier(elapsedMs, { house_edge: 0.01 });
          const win = multiplier > 0;
          result = {
            win,
            multiplier: multiplier,
            payout: win ? `${parseFloat(amount) * multiplier}` : "0",
            message: win ? "Cash out successful!" : "Plane flew away before cash out"
          };
          break;
        }
        case "balloon": {
          const elapsedMs = Date.now() - new Date(sessionData.created_at).getTime();
          const multiplier = computeBalloonMultiplier(elapsedMs, { house_edge: 0.01, max_multiplier: 100 });
          const win = multiplier > 0;
          result = {
            win,
            multiplier,
            payout: win ? `${parseFloat(amount) * multiplier}` : "0",
            message: win ? "Balloon safe!" : "Balloon popped!"
          };
          break;
        }
        // ... other games would have similar switch cases
        default:
          return reply.code(400).send({ error: "UNKNOWN_GAME", message: "Game type not implemented yet" });
      }
      
      return reply.send(result);
    } catch (err) {
      console.error("Error processing bet:", err);
      return reply.code(500).send({ error: "INTERNAL_ERROR", message: "Failed to process bet" });
    }
  });

  // ====== API Routes for Game Actions ======
  // Each game would have its own set of routes for specific actions
  // (cash out, reveal, etc.)

  return app;
}

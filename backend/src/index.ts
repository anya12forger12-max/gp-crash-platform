import { createServer } from "node:http";
import { chmodSync } from "node:fs";
import { CrashDatabase } from "./db.js";
import { WalletService } from "./wallet.js";
import { GameEngine } from "./engine.js";
import { createWebSocketServer } from "./ws.js";
import { createRestApi } from "./api.js";
import { NotificationService } from "./notifications.js";
import { PushService } from "./push.js";
import { DEFAULT_CONFIG, type GameConfig } from "./types.js";

function positiveNumber(name: string, fallback: number, opts: { integer?: boolean; max?: number } = {}): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || (opts.integer && !Number.isInteger(value))) {
    throw new Error(`${name} must be a positive${opts.integer ? " integer" : " number"} (got ${JSON.stringify(raw)})`);
  }
  if (opts.max !== undefined && value > opts.max) {
    throw new Error(`${name} must be <= ${opts.max} (got ${value})`);
  }
  return value;
}

/** Config comes from the environment so sandbox/tests can accelerate rounds. */
function configFromEnv(): GameConfig {
  const houseEdge = process.env.HOUSE_EDGE || DEFAULT_CONFIG.houseEdge;
  const edgeNumber = Number(houseEdge);
  if (!Number.isFinite(edgeNumber) || edgeNumber < 0 || edgeNumber >= 1) {
    throw new Error(`HOUSE_EDGE must be a decimal between 0 and 1 (got ${JSON.stringify(houseEdge)})`);
  }
  return {
    ...DEFAULT_CONFIG,
    bettingWindowMs: positiveNumber("BETTING_WINDOW_MS", DEFAULT_CONFIG.bettingWindowMs),
    pauseBetweenRoundsMs: positiveNumber("PAUSE_BETWEEN_ROUNDS_MS", DEFAULT_CONFIG.pauseBetweenRoundsMs),
    tickIntervalMs: positiveNumber("TICK_INTERVAL_MS", DEFAULT_CONFIG.tickIntervalMs),
    crashMax: positiveNumber("CRASH_MAX", DEFAULT_CONFIG.crashMax),
    houseEdge,
  };
}

function validateProductionSecrets(): void {
  if (process.env.NODE_ENV !== "production") return;
  const isWeak = (value: string | undefined, placeholder: string) => {
    if (!value || value.length < 16 || value === placeholder) return true;
    const lower = value.toLowerCase();
    return lower.includes("replace") || lower.includes("changeme") || lower.includes("example");
  };
  if (isWeak(process.env.ADMIN_API_KEY, "dev-admin-key")) {
    throw new Error("ADMIN_API_KEY must be set to a strong value (>= 16 chars) when NODE_ENV=production");
  }
  if (isWeak(process.env.OPERATOR_WEBHOOK_SECRET, "dev-operator-secret")) {
    throw new Error("OPERATOR_WEBHOOK_SECRET must be set to a strong value (>= 16 chars) when NODE_ENV=production");
  }
}

function validateIdentityConfig(): void {
  // Fail loudly instead of silently rejecting every socket at runtime.
  if (process.env.FIREBASE_REQUIRED === "1" && !process.env.FIREBASE_PROJECT_ID) {
    throw new Error("FIREBASE_REQUIRED=1 requires FIREBASE_PROJECT_ID to be configured");
  }
  if (process.env.NODE_ENV === "production") {
    if (process.env.FIREBASE_AUTH_EMULATOR_HOST) {
      throw new Error(
        "FIREBASE_AUTH_EMULATOR_HOST must not be set in production (unsigned emulator tokens would be accepted)",
      );
    }
    if (process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_CHECK_REVOKED !== "1") {
      console.warn(
        "WARNING: FIREBASE_CHECK_REVOKED is not enabled - revoked or disabled accounts keep access until their ID token expires (~1h).",
      );
    }
  }
  // Sandbox identity trusts whatever playerId the client sends: fine for a
  // local play-money demo, never for a public deployment.
  if (process.env.NODE_ENV === "production" && !process.env.FIREBASE_PROJECT_ID) {
    if (process.env.ALLOW_INSECURE_DEMO === "1") {
      console.warn(
        "WARNING: ALLOW_INSECURE_DEMO=1 in production - any client can claim any playerId. " +
          "Unset this and configure Firebase for a real deployment.",
      );
    } else {
      throw new Error(
        "FIREBASE_PROJECT_ID must be configured in production (or set ALLOW_INSECURE_DEMO=1 for an explicit sandbox).",
      );
    }
  }
  if (process.env.NODE_ENV === "production" && process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_REQUIRED !== "1") {
    console.warn("WARNING: FIREBASE_REQUIRED is not 1 - set FIREBASE_REQUIRED=1 to reject anonymous socket/API access.");
  }
  if (process.env.NODE_ENV === "production" && !process.env.ALLOWED_ORIGINS) {
    console.warn("WARNING: ALLOWED_ORIGINS is not set - browser cross-origin requests will be rejected unless same-origin.");
  }
}

/* ========================================================================
   Aviator Crash Game Platform — entry point.
   
   Wires together:
   - SQLite database (source of truth for rounds, bets, ledger)
   - Wallet service (idempotent debit/credit/rollback)
   - Game engine (round state machine: BETTING → FLYING → CRASHED → SETTLING)
   - WebSocket server (real-time: ticks, bets, cash-outs)
   - REST API (history, fairness verify, rules, etc.)
   ======================================================================== */

const PORT = positiveNumber("PORT", 3000, { integer: true, max: 65535 });
const HOST = process.env.HOST || "0.0.0.0";
const DB_PATH = process.env.DB_PATH || "./data/aviator.db";
const OPERATOR_ID = process.env.OPERATOR_ID || "op_default";
const ROOM_ID = process.env.ROOM_ID || "room_default";
const CURRENCY = process.env.CURRENCY || "INR";

// Seed demo players with balances
const initialBalances: Record<string, string> = {
  [`${OPERATOR_ID}:demo_player`]: "10000.00",
  [`${OPERATOR_ID}:player_1`]: "5000.00",
};

async function main() {
  // Restrict everything this process creates (SQLite DB, WAL/SHM journals,
  // temp archives) to the service user.
  process.umask(0o077);
  validateProductionSecrets();
  validateIdentityConfig();

  // 1. Database
  const db = new CrashDatabase(DB_PATH);
  try {
    chmodSync(DB_PATH, 0o600);
  } catch {
    /* e.g. :memory: or a read-only volume; umask still covers new files */
  }

  // 2. Register operator + currencies
  db.upsertOperator({
    id: OPERATOR_ID,
    name: "Aviator Operator",
    wallet_url: "http://localhost:3002/wallet",
  });
  db.upsertOperatorCurrency({
    operator_id: OPERATOR_ID,
    currency: CURRENCY,
    min_bet: DEFAULT_CONFIG.minBet,
    max_bet: DEFAULT_CONFIG.maxBet,
    max_win: DEFAULT_CONFIG.maxWin,
  });

  // Register demo players
  for (const [key] of Object.entries(initialBalances)) {
    const [operatorId, playerId] = key.split(":");
    db.upsertPlayer({ id: playerId, operator_id: operatorId, currency: CURRENCY, display_name: playerId });
  }

  // 3. Wallet
  const wallet = new WalletService(db, initialBalances);

  // 4. Game engine
  const config = configFromEnv();
  const engine = new GameEngine(db, wallet, config);

  // 4b. Notifications: fan out notable game events to in-app, web push, FCM
  // and operator alerts. Delivery is best-effort and never blocks the round.
  // Native FCM is restricted to two fixed-template categories (app updates
  // and account security) through a durable outbox with dedupe + retries.
  const push = PushService.fromEnv(db);
  const notifier = NotificationService.fromEnv(db, push);
  push.start();
  engine.on("cashout:accepted", (frame: any) => notifier.handleEngineFrame("cashout:accepted", frame));
  engine.on("auto:stopped", (frame: any) => notifier.handleEngineFrame("auto:stopped", frame));

  // Start the first round
  engine.startRound(OPERATOR_ID, ROOM_ID);

  // 5. HTTP + WebSocket
  const httpServer = createServer();

  // REST API mounted on the same server
  const app = createRestApi({ db, engine, wallet, config, operatorId: OPERATOR_ID, currency: CURRENCY, notifier, push });
  httpServer.on("request", app);

  // WebSocket
  const wsContext = createWebSocketServer(httpServer, engine, "/ws", notifier);
  // Route in-app notifications to the player's sockets.
  notifier.on("player", (n: { operatorId: string; playerId: string; frame: any }) => {
    wsContext.sendToPlayer(n.operatorId, n.playerId, n.frame);
  });

  httpServer.listen(PORT, HOST, () => {
    console.log(`Aviator crash platform listening on http://${HOST}:${PORT}`);
    console.log(`WebSocket at ws://${HOST}:${PORT}/ws`);
    console.log(`Operator: ${OPERATOR_ID} | Room: ${ROOM_ID} | Currency: ${CURRENCY}`);
  });

  // Graceful shutdown (SIGTERM from Docker/systemd, SIGINT from local runs)
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}, shutting down...`);
    push.stop();
    engine.shutdown();
    for (const client of wsContext.wss.clients) {
      try {
        client.close(1001, "server shutting down");
      } catch {
        /* already closed */
      }
    }
    wsContext.wss.close();
    httpServer.closeAllConnections?.();
    httpServer.close(() => {
      try {
        db.close();
      } catch {
        /* ignore */
      }
      process.exit(0);
    });
    setTimeout(() => {
      try {
        db.close();
      } catch {
        /* ignore */
      }
      process.exit(0);
    }, 5000).unref();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("Failed to start platform:", err);
  process.exit(1);
});

#!/usr/bin/env node
/* ========================================================================
   End-to-end smoke check (README "Tests" section).

   Run the built server, then:
     PORT=3902 DB_PATH=./data/smoke.db node dist/index.js &
     node smoke.mjs

   The script connects over WebSocket as the seeded demo player, waits for
   a betting window, places a bet, cashes out after the first profitable
   tick, waits for the crash reveal, and then verifies the crash point via
   both the REST round endpoint and POST /v1/fairness/verify.
   ======================================================================== */

import { createHash } from "node:crypto";
import WebSocket from "ws";

const BASE = (
  process.env.SMOKE_URL ||
  `http://127.0.0.1:${process.env.SMOKE_PORT || 3902}`
).replace(/\/+$/, "");
const WS_URL = BASE.replace(/^http/i, "ws") + "/ws";
const PLAYER = {
  playerId: process.env.SMOKE_PLAYER || "demo_player",
  operatorId: process.env.SMOKE_OPERATOR || "op_default",
  roomId: process.env.SMOKE_ROOM || "room_default",
  currency: "INR",
};
const STEAK = "10.00";
const MAX_ROUNDS = Number(process.env.SMOKE_MAX_ROUNDS || 12);
// With the default 10000x crash cap, a round can take up to ~154s to fly
// (multiplier grows as exp(0.00006 * elapsedMs)). Leave enough headroom for
// the full round plus verification; set CRASH_MAX lower on the server (or
// SMOKE_TIMEOUT_MS) for faster local runs.
const DEADLINE_MS = Number(process.env.SMOKE_TIMEOUT_MS || 240_000);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fail(message) {
  throw new Error(message);
}

async function waitForHealth(timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/healthz`);
      if (res.ok) return;
      lastErr = new Error(`healthz HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    await sleep(200);
  }
  fail(`server did not become healthy at ${BASE}: ${lastErr?.message ?? "timeout"}`);
}

class Client {
  constructor(ws) {
    this.ws = ws;
    this.queue = [];
    this.waiters = [];
    this.closed = false;
    ws.on("message", (raw) => {
      let frame;
      try {
        frame = JSON.parse(raw.toString());
      } catch {
        return;
      }
      this.push(frame);
    });
    ws.on("close", () => {
      this.closed = true;
      for (const waiter of this.waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error("websocket closed"));
      }
    });
  }

  static connect(url, timeoutMs = 5_000) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { handshakeTimeout: timeoutMs });
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error(`timeout connecting to ${url}`));
      }, timeoutMs);
      ws.once("open", () => {
        clearTimeout(timer);
        resolve(new Client(ws));
      });
      ws.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  push(frame) {
    const index = this.waiters.findIndex((waiter) => waiter.predicate(frame));
    if (index >= 0) {
      const [waiter] = this.waiters.splice(index, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(frame);
      return;
    }
    this.queue.push(frame);
  }

  send(frame) {
    if (this.closed) fail("cannot send on closed socket");
    this.ws.send(JSON.stringify(frame));
  }

  waitFor(predicate, timeoutMs = 10_000, label = "frame") {
    const index = this.queue.findIndex(predicate);
    if (index >= 0) return Promise.resolve(this.queue.splice(index, 1)[0]);
    if (this.closed) return Promise.reject(new Error(`socket closed waiting for ${label}`));
    return new Promise((resolve, reject) => {
      const waiter = {
        predicate,
        resolve,
        reject,
        timer: setTimeout(() => {
          const at = this.waiters.indexOf(waiter);
          if (at >= 0) this.waiters.splice(at, 1);
          reject(new Error(`timeout waiting for ${label}`));
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* already closed */
    }
  }
}

function remaining() {
  const ms = DEADLINE_MS - (Date.now() - startedAt);
  if (ms <= 0) throw new Error("smoke check timed out");
  return ms;
}

let startedAt = Date.now();

async function main() {
  startedAt = Date.now();
  console.log(`[smoke] target ${BASE}`);
  await waitForHealth();

  const client = await Client.connect(WS_URL);
  try {
    client.send({ t: "auth", ...PLAYER });
    const snapshot = await client.waitFor((f) => f.t === "snapshot", 10_000, "snapshot");
    if (!snapshot.round?.id) fail("snapshot missing round id");
    const limits = snapshot.limits ?? {};
    console.log(
      `[smoke] connected as ${PLAYER.playerId} balance=${snapshot.balance?.amount} ` +
        `round=${snapshot.round.id} state=${snapshot.round.state} ` +
        `limits=${JSON.stringify(limits)}`,
    );

    let current = null;
    if (snapshot.round.state === "BETTING") {
      current = {
        id: snapshot.round.id,
        seedHash: snapshot.round.seedHash,
        clientSeed: snapshot.round.clientSeed,
        nonce: snapshot.round.nonce,
      };
    }

    for (let roundNo = 1; roundNo <= MAX_ROUNDS; roundNo++) {
      if (!current) {
        const next = await client.waitFor(
          (f) => f.t === "round_start",
          Math.min(remaining(), 30_000),
          "next round_start",
        );
        current = {
          id: next.roundId,
          seedHash: next.seedHash,
          clientSeed: next.clientSeed,
          nonce: next.nonce,
        };
      }

      const roundId = current.id;
      const reqId = `smoke-bet-${roundId}`;
      client.send({ t: "bet", reqId, panel: 1, amount: STEAK });
      const betResult = await client.waitFor(
        (f) =>
          (f.t === "bet_ok" || f.t === "bet_err") &&
          f.reqId === reqId &&
          (f.betId !== undefined || f.code !== undefined),
        Math.min(remaining(), 10_000),
        "bet result",
      );

      if (betResult.t === "bet_err") {
        console.log(
          `[smoke] round ${roundNo}: bet rejected (${betResult.code}: ${betResult.message}); trying next round`,
        );
        // If the error was a race against the betting close, the round will
        // still crash; wait for the next round_start to try again.
        current = null;
        continue;
      }

      const betId = betResult.betId;
      console.log(
        `[smoke] round ${roundNo} ${roundId}: bet ${betId} stake=${betResult.amount} ` +
          `balance=${betResult.balance}`,
      );

      // Wait for the first tick above 1.00x (or a crash if it happens first).
      let cashout = null;
      let crash = null;
      while (!crash && !cashout) {
        const frame = await client.waitFor(
          (f) =>
            (f.t === "tick" && f.roundId === roundId) ||
            (f.t === "crash" && f.roundId === roundId) ||
            f.t === "betting_closed",
          Math.min(remaining(), 30_000),
          "tick/crash",
        );
        if (frame.t === "crash") {
          crash = frame;
          break;
        }
        if (frame.t !== "tick") continue;
        if (Number(frame.mult) > 1) {
          const cashReq = `smoke-cash-${roundId}`;
          client.send({ t: "cashout", reqId: cashReq, betId });
          const result = await client.waitFor(
            (f) =>
              ((f.t === "cashout_ok" || f.t === "cashout_err") && f.reqId === cashReq) ||
              (f.t === "crash" && f.roundId === roundId),
            Math.min(remaining(), 10_000),
            "cashout result",
          );
          if (result.t === "cashout_ok") {
            cashout = result;
            console.log(
              `[smoke] round ${roundNo} ${roundId}: cashed out at ${result.mult}x ` +
                `payout=${result.payout} balance=${result.balance}`,
            );
          } else if (result.t === "cashout_err") {
            console.log(
              `[smoke] round ${roundNo} ${roundId}: cashout rejected (${result.code}: ${result.message})`,
            );
            // Crash will follow; wait for it below.
          } else {
            crash = result;
          }
        }
      }

      if (!crash) {
        crash = await client.waitFor(
          (f) => f.t === "crash" && f.roundId === roundId,
          Math.min(remaining(), 180_000),
          "crash frame",
        );
      }

      console.log(
        `[smoke] round ${roundNo} ${roundId}: crashed at ${crash.mult}x seed=${crash.seed}`,
      );

      // 1. Commitment check: SHA-256(seed) must equal the published seed hash.
      const seedHash = createHash("sha256").update(String(crash.seed)).digest("hex");
      const expectedHash = current.seedHash || snapshot.round?.seedHash;
      if (expectedHash && seedHash !== expectedHash) {
        fail(`seed hash mismatch: expected ${expectedHash}, computed ${seedHash}`);
      }

      // 2. REST round endpoint exposes the same seed and crash point.
      const roundRes = await fetch(`${BASE}/v1/rounds/${encodeURIComponent(roundId)}`);
      if (!roundRes.ok) fail(`GET /v1/rounds/${roundId} -> HTTP ${roundRes.status}`);
      const roundBody = await roundRes.json();
      if (!roundBody.success) fail("round endpoint returned success=false");
      const round = roundBody.data;
      if (round.crashPoint !== crash.mult) {
        fail(`round crashPoint ${round.crashPoint} != crash frame ${crash.mult}`);
      }
      if (round.serverSeed !== crash.seed) {
        fail("round endpoint serverSeed differs from crash reveal");
      }
      if (round.clientSeed !== crash.clientSeed || Number(round.nonce) !== Number(crash.nonce)) {
        fail("round endpoint clientSeed/nonce differs from crash reveal");
      }

      // 3. Stateless verifier agrees with the published crash point.
      const verifyRes = await fetch(`${BASE}/v1/fairness/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          serverSeed: crash.seed,
          clientSeed: crash.clientSeed,
          nonce: crash.nonce,
        }),
      });
      if (!verifyRes.ok) fail(`POST /v1/fairness/verify -> HTTP ${verifyRes.status}`);
      const verifyBody = await verifyRes.json();
      if (!verifyBody.success) fail("fairness verify returned success=false");
      if (verifyBody.data.seedHash !== seedHash) {
        fail("fairness verify seedHash mismatch");
      }
      if (verifyBody.data.crashPoint !== crash.mult) {
        fail(`fairness verify ${verifyBody.data.crashPoint} != crash ${crash.mult}`);
      }

      if (cashout) {
        // Confirm the settled bet is visible via REST.
        const betRes = await fetch(`${BASE}/v1/bets/${encodeURIComponent(betId)}`);
        if (!betRes.ok) fail(`GET /v1/bets/${betId} -> HTTP ${betRes.status}`);
        const betBody = await betRes.json();
        if (!betBody.success || betBody.data.status !== "won") {
          fail(`bet ${betId} is not won: ${JSON.stringify(betBody.data)}`);
        }
        if (betBody.data.payout !== cashout.payout) {
          fail(`bet payout ${betBody.data.payout} != cashout ${cashout.payout}`);
        }
        console.log(
          `[smoke] OK: bet -> cash-out -> crash -> verify passed ` +
            `(round ${roundId}, ${cashout.mult}x, payout ${cashout.payout})`,
        );
        return;
      }

      console.log(`[smoke] round ${roundNo} lost before cash-out; trying next round`);
      current = null;
    }

    fail(`no successful cash-out within ${MAX_ROUNDS} rounds`);
  } finally {
    client.close();
  }
}

main().catch((err) => {
  console.error(`[smoke] FAILED: ${err?.stack || err}`);
  process.exit(1);
});

import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import {
  AVIATOR_PHASE_TRANSITIONS,
  assertAviatorPhaseTransition,
  aviatorClientMessageSchema,
  aviatorServerFrameSchema,
  computeCrashPoint,
  moneySchema,
  serverSeedHash,
} from "../src/index.js";

/**
 * Prompt 5 is an architecture/layout PDF, so its guarantees are mostly already
 * embodied in other services. This suite guards the parts that are easy to
 * drift silently: a second client/fairness/social tree appearing, the two
 * protocol dialects losing their shapes, or the five-phase cycle being edited
 * into a shortcut. Behavioural evidence (RTP, idempotency, recovery, chat
 * isolation) lives in the service suites named in
 * `docs/specs/15_REFERENCE_ARCHITECTURE.md`.
 */
const root = fileURLToPath(new URL("../../../", import.meta.url));
const at = (path: string): string => join(root, path);

describe("reference architecture layout (prompt 5 §9)", () => {
  it("keeps one owner for every reference component", () => {
    const required = [
      "apps/web/src/features/crash",
      "apps/admin",
      "apps/aviator-crash",
      "services/api-gateway",
      "services/game",
      "services/wallet",
      "services/realtime",
      "services/history",
      "services/admin-risk",
      "packages/shared-types",
      "packages/event-bus",
      "packages/config",
      "packages/ui",
      "infra/nginx",
      "docs/specs/15_REFERENCE_ARCHITECTURE.md",
    ];
    for (const path of required) {
      expect(existsSync(at(path)), `${path} must exist`).toBe(true);
    }
  });

  it("does not fork the client, fairness, social or protocol packages", () => {
    const forks = [
      "apps/web-client",
      "services/fairness",
      "services/social",
      "packages/protocol",
      "packages/common",
    ];
    for (const path of forks) {
      expect(existsSync(at(path)), `${path} would split authority`).toBe(false);
    }
  });

  it("keeps canonical socket events and the opt-in t dialect separate", () => {
    const canonical = readFileSync(at("packages/shared-types/src/ws.ts"), "utf8");
    for (const event of ["round:waiting", "round:start", "round:tick", "round:crash", "bet:accepted"]) {
      expect(canonical, `${event} is the canonical contract`).toContain(`"${event}"`);
    }
    const v1 = readFileSync(at("services/realtime/src/aviator-v1.ts"), "utf8");
    for (const frame of ["round_start", "betting_closed", "tick", "crash", "cashout"]) {
      expect(v1, `${frame} belongs to the additive v1 dialect`).toContain(`"${frame}"`);
    }
  });
});

describe("reference protocol and fairness contracts (prompt 5 §§5–6)", () => {
  const roundId = "00000000-0000-4000-8000-000000000001";

  it("accepts the double-bet client frame only with 8dp money", () => {
    const bet = {
      t: "bet",
      reqId: "req-1",
      panel: 2,
      amount: "100.00000000",
      autoCashout: "1.50",
    };
    expect(aviatorClientMessageSchema.safeParse(bet).success).toBe(true);
    expect(aviatorClientMessageSchema.safeParse({ ...bet, amount: 100 }).success).toBe(false);
    expect(aviatorClientMessageSchema.safeParse({ ...bet, panel: 3 }).success).toBe(false);
    expect(moneySchema.safeParse("100.00").success).toBe(true);
  });

  it("publishes a seed hash before the round, never the outcome in the frame", () => {
    const frame = aviatorServerFrameSchema.safeParse({
      t: "round_start",
      roundId,
      seedHash: serverSeedHash("reference-seed"),
      bettingEndsAt: 1_764_000_005_000,
    });
    expect(frame.success).toBe(true);
    if (frame.success) {
      expect(frame.data).not.toHaveProperty("crashPoint");
      expect(frame.data).not.toHaveProperty("seed");
    }
  });

  it("derives the same crash point from the same seed tuple", () => {
    const first = computeCrashPoint("reference-seed", "player-seed", 7, 0.01);
    const replay = computeCrashPoint("reference-seed", "player-seed", 7, 0.01);
    expect(first.eq(replay)).toBe(true);
    expect(first.gte(1)).toBe(true);
    expect(first.lte(10000)).toBe(true);
  });
});

describe("reference round lifecycle (prompt 5 §4)", () => {
  it("exposes the exact five-phase cycle with no shortcut", () => {
    expect(AVIATOR_PHASE_TRANSITIONS.WAITING).toEqual(["BETTING"]);
    expect(AVIATOR_PHASE_TRANSITIONS.BETTING).toEqual(["FLYING"]);
    expect(AVIATOR_PHASE_TRANSITIONS.FLYING).toEqual(["CRASHED"]);
    expect(AVIATOR_PHASE_TRANSITIONS.CRASHED).toEqual(["SETTLING"]);
    expect(AVIATOR_PHASE_TRANSITIONS.SETTLING).toEqual(["WAITING"]);
    expect(() => assertAviatorPhaseTransition("CRASHED", "WAITING")).toThrow();
    expect(() => assertAviatorPhaseTransition("BETTING", "SETTLING")).toThrow();
  });

  it("runs the guard on the authoritative engine and owns one leader lock", () => {
    const engine = readFileSync(at("services/game/src/engine.ts"), "utf8");
    expect(engine).toContain("assertAviatorPhaseTransition");
    expect(engine).toContain("lock:round-leader");
    expect(engine).toContain("void:");
  });
});

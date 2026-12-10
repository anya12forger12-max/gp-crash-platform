import { createHash } from "node:crypto";
import type { RoundSnapshotPayload } from "@gp/shared-types";

/**
 * Additive Aviator JSON envelope protocol.
 *
 * The canonical Socket.io colon events (`bet:place`, `round:tick`, ...) remain the
 * platform contract. This module describes a second, *versioned* dialect carried
 * by the single `protocol` event so an Aviator-style client can speak JSON
 * envelopes without replacing or weakening the canonical stream.
 *
 * Wire shape:
 *   client -> server: `{ t, reqId?, ...data }` on `protocol` (a nested `data`
 *                     object is accepted too), with optional `v` (default 1)
 *   server -> client: `{ t, reqId?, data?, ok? }` on `protocol`
 *
 * Server frames do not repeat `v` by default, which keeps the documented v1
 * response shape exact. A client naming a future version is refused rather than
 * silently misread.
 */

export const PROTOCOL_EVENT = "protocol";
export const PROTOCOL_VERSION = 1;

export const CLIENT_FRAME_TYPES = [
  "snapshot",
  "bet",
  "cancel_bet",
  "cashout",
  "auto_start",
  "auto_stop",
  "ping",
] as const;
export type ClientFrameType = (typeof CLIENT_FRAME_TYPES)[number];

export const SERVER_FRAME_TYPES = [
  "snapshot",
  "round_start",
  "betting_closed",
  "tick",
  "crash",
  "bet_ok",
  "bet_err",
  "cancel_ok",
  "cancel_err",
  "cashout_ok",
  "cashout_err",
  "balance",
  "feed",
  "pong",
  "auto_start",
  "auto_started",
  "auto_start_ok",
  "auto_stop",
  "auto_stopped",
  "auto_stop_ok",
  "auto_err",
  "error",
] as const;
export type ServerFrameType = (typeof SERVER_FRAME_TYPES)[number];

/**
 * Trivial named aliases inside the envelope only. These never register a new
 * Socket.io event, so the canonical colon-event contract is untouched.
 */
const CLIENT_ALIASES: Readonly<Record<string, ClientFrameType>> = {
  place_bet: "bet",
  placeBet: "bet",
  "bet:place": "bet",
  cancelBet: "cancel_bet",
  "bet:cancel": "cancel_bet",
  cashOut: "cashout",
  "bet:cashout": "cashout",
  autoStart: "auto_start",
  autoStop: "auto_stop",
  state: "snapshot",
};

export interface ProtocolClientFrame<T = Record<string, unknown>> {
  t: string;
  reqId?: string;
  data?: T;
  v?: number | string;
}

export interface ProtocolServerFrame<T = Record<string, unknown>> {
  t: string;
  reqId?: string;
  data?: T;
  ok?: boolean;
  /**
   * PDF v1 frames carry their key fields at the top level, e.g.
   * `{ t: "tick", roundId, mult }`. The canonical nested `data` object is kept
   * as well so existing platform clients do not have to change.
   */
  [field: string]: unknown;
}

export type ParsedClientFrame =
  | { ok: true; t: ClientFrameType; reqId?: string; data: Record<string, unknown> }
  | { ok: false; code: string; message: string };

/** Stored response for a replayed `reqId`, including an in-flight frame list. */
export interface ProtocolReply {
  frames: ProtocolServerFrame[];
  ack: unknown;
  done: Promise<void>;
  /** Whether `respond()` emitted a reply; false for intentional silence. */
  replied: boolean;
}

/**
 * The live snapshot read model is owned by Game. Its core type on this branch is
 * deliberately narrower than the envelope's view; the extra read-model fields
 * are optional so an older Game build can stay silent rather than invent data.
 */
export interface SnapshotView extends RoundSnapshotPayload {
  balance?: string;
  recentHistory?: Array<{
    roundId: string;
    status: string;
    crashPoint?: string;
    serverSeedHash?: string;
    endedAt?: string;
  }>;
  limits?: {
    minBet: string;
    maxBet: string;
    maxPayout: string;
    autoCashoutMin: string;
    autoCashoutMax: string;
  };
}

const REQ_ID_MAX = 128;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parse and normalize one client envelope.
 *
 * The web bridge emits `{ t, reqId, ...payload }` (fields at the top level);
 * other Aviator-style clients nest them under `data`. Both are accepted, with
 * top-level fields winning, so no client has to change its framing to work.
 */
export function parseClientFrame(raw: unknown): ParsedClientFrame {
  if (!isRecord(raw)) {
    return { ok: false, code: "VALIDATION_ERROR", message: "protocol frame must be an object" };
  }
  if (raw.v !== undefined && raw.v !== PROTOCOL_VERSION && raw.v !== String(PROTOCOL_VERSION)) {
    return { ok: false, code: "UNSUPPORTED_PROTOCOL_VERSION", message: "unsupported protocol version" };
  }
  const named = typeof raw.t === "string" ? CLIENT_ALIASES[raw.t] ?? raw.t : "";
  if (!CLIENT_FRAME_TYPES.includes(named as ClientFrameType)) {
    return { ok: false, code: "VALIDATION_ERROR", message: "unknown protocol frame type" };
  }
  if (
    raw.reqId !== undefined &&
    (typeof raw.reqId !== "string" || raw.reqId.length === 0 || raw.reqId.length > REQ_ID_MAX)
  ) {
    return { ok: false, code: "VALIDATION_ERROR", message: "invalid reqId" };
  }
  if (raw.data !== undefined && !isRecord(raw.data)) {
    return { ok: false, code: "VALIDATION_ERROR", message: "data must be an object" };
  }
  const flat: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key !== "t" && key !== "v" && key !== "reqId" && key !== "data") flat[key] = value;
  }
  return {
    ok: true,
    t: named as ClientFrameType,
    ...(typeof raw.reqId === "string" ? { reqId: raw.reqId } : {}),
    data: isRecord(raw.data) ? { ...raw.data, ...flat } : flat,
  };
}

/**
 * Build a v1 server frame.
 *
 * Key fields are mirrored at the top level for the PDF envelope dialect and
 * retained under `data` for the workspace's canonical dialect. `t`, `reqId` and
 * `ok` always win over same-named payload fields so a payload can never rewrite
 * the frame type or an acknowledgement. Rejections carry `message` as the PDF
 * spelling of the canonical `reason`.
 */
export function serverFrame<T>(
  t: ServerFrameType,
  data?: T,
  reqId?: string,
  ok?: boolean,
): ProtocolServerFrame<T> {
  const flat = isRecord(data) ? data : undefined;
  const frame: ProtocolServerFrame<T> = {
    ...(flat ?? {}),
    t,
    ...(reqId !== undefined ? { reqId } : {}),
    ...(ok !== undefined ? { ok } : {}),
    ...(data !== undefined ? { data } : {}),
  };
  if (flat && typeof flat.reason === "string" && typeof flat.message !== "string") {
    frame.message = flat.reason;
  }
  return frame;
}

/**
 * Bounded replay cache for `reqId`.
 *
 * Keyed on the authenticated user *and* socket, never globally: one player's id
 * must not suppress another player's request. Insertion-order eviction keeps a
 * hostile client from growing it without limit; a read refreshes the entry so a
 * genuinely long-lived request is not evicted mid-flight.
 */
export class ReqIdCache<T = ProtocolReply> {
  private readonly entries = new Map<string, T>();

  constructor(private readonly limit = 500) {}

  private static key(userId: string, socketId: string, reqId: string): string {
    return `${userId}\u0000${socketId}\u0000${reqId}`;
  }

  get(userId: string, socketId: string, reqId: string): T | undefined {
    const key = ReqIdCache.key(userId, socketId, reqId);
    const hit = this.entries.get(key);
    if (hit !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, hit);
    }
    return hit;
  }

  set(userId: string, socketId: string, reqId: string, value: T): void {
    const key = ReqIdCache.key(userId, socketId, reqId);
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
  }

  delete(userId: string, socketId: string, reqId: string): boolean {
    return this.entries.delete(ReqIdCache.key(userId, socketId, reqId));
  }

  get size(): number {
    return this.entries.size;
  }
}

/** UUID v4, matching the game service's own `Idempotency-Key` grammar. */
export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuidV4(value: unknown): value is string {
  return typeof value === "string" && UUID_V4.test(value);
}

/**
 * Same derivation the game service uses for deterministic money keys: a stable
 * SHA-256 prefix laid out as a UUID. A non-UUID `reqId` is a correlation id, not
 * money identity, so it must never be forwarded as the bet idempotency key.
 */
export function deterministicUuid(input: string): string {
  const h = createHash("sha256").update(input).digest("hex").slice(0, 32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export function deriveIdempotencyKey(input: {
  userId: string;
  reqId?: string;
  clientKey?: unknown;
  roundId?: string;
  amount?: string;
  autoCashout?: string;
}): string {
  const reqId = typeof input.reqId === "string" ? input.reqId : "";
  if (isUuidV4(input.clientKey)) return input.clientKey;
  if (UUID_V4.test(reqId)) return reqId;
  const clientPart = typeof input.clientKey === "string" && input.clientKey.length > 0 ? input.clientKey : "";
  const fallback = `${input.roundId ?? ""}:${input.amount ?? ""}:${input.autoCashout ?? ""}`;
  const seed = reqId.length > 0 ? reqId : clientPart || fallback;
  return deterministicUuid(`aviator:${input.userId}:${seed}`);
}

/**
 * Full reconnect snapshot in the PDF envelope dialect.
 *
 * Only fields the game service already exposes in its read model are forwarded.
 * A raw server seed is never part of a snapshot: it is revealed solely in the
 * `crash` frame after the round has ended.
 */
export function buildSnapshotFrame(
  snapshot: SnapshotView | null,
  balance: string | undefined,
  serverTime: number,
): ProtocolServerFrame {
  const bal = balance ?? "0";
  const limits = snapshot?.limits ?? {
    minBet: "1",
    maxBet: "1000000",
    maxPayout: "0",
    autoCashoutMin: "1.01000000",
    autoCashoutMax: "1000000",
  };
  const frame = serverFrame("snapshot", {
    serverTime,
    round: snapshot
      ? {
          // Canonical read model.
          roundId: snapshot.roundId,
          status: snapshot.status,
          ...(snapshot.serverSeedHash ? { serverSeedHash: snapshot.serverSeedHash } : {}),
          ...(snapshot.startsAt ? { startsAt: snapshot.startsAt } : {}),
          ...(snapshot.startedAt ? { startedAt: snapshot.startedAt } : {}),
          ...(snapshot.multiplier ? { multiplier: snapshot.multiplier } : {}),
          ...(snapshot.crashPoint ? { crashPoint: snapshot.crashPoint } : {}),
          // PDF v1 aliases.
          id: snapshot.roundId,
          state: pdfRoundState(snapshot.status),
          ...(snapshot.serverSeedHash ? { seedHash: snapshot.serverSeedHash } : {}),
          ...(snapshot.startsAt ? { bettingEndsAt: Date.parse(snapshot.startsAt) || undefined } : {}),
          ...(snapshot.startedAt ? { flightStart: Date.parse(snapshot.startedAt) || undefined } : {}),
          ...(snapshot.multiplier ? { mult: snapshot.multiplier } : {}),
        }
      : { roundId: null, status: "idle", id: null, state: "IDLE" },
    balance: bal,
    myBets: snapshot?.myBets ?? [],
    history: snapshot?.recentHistory ?? [],
    limits: { ...limits, maxWin: limits.maxPayout },
  });
  // PDF shape: balance is an object, history is a list of multiplier strings,
  // and limits use maxWin. The canonical values stay under `data`.
  frame.balance = { amount: bal, currency: "COIN" };
  frame.history = (snapshot?.recentHistory ?? []).flatMap((round) =>
    round.crashPoint ? [round.crashPoint] : [],
  );
  frame.limits = { minBet: limits.minBet, maxBet: limits.maxBet, maxWin: limits.maxPayout };
  return frame;
}

/** PDF API design examples use uppercase round states such as `FLYING`. */
function pdfRoundState(status: RoundSnapshotPayload["status"]): string {
  switch (status) {
    case "running":
      return "FLYING";
    case "waiting":
      return "BETTING";
    case "crashed":
      return "CRASHED";
    case "settled":
      return "SETTLED";
    default:
      return "IDLE";
  }
}

/**
 * Crash frame with fairness fields only when the reveal actually carries them.
 * `round.started`, `round.waiting` and `round.tick` never call this builder, so
 * no seed can leak before the reveal.
 */
export function buildCrashFrame(payload: Record<string, unknown>): ProtocolServerFrame {
  const crashPoint = payload.crashPoint ?? "0";
  return serverFrame("crash", {
    roundId: payload.roundId ?? "",
    crashPoint,
    // PDF v1 aliases for the final multiplier and the revealed seed.
    mult: crashPoint,
    ...(typeof payload.serverSeedHash === "string" ? { serverSeedHash: payload.serverSeedHash } : {}),
    ...(typeof payload.serverSeed === "string" ? { serverSeed: payload.serverSeed, seed: payload.serverSeed } : {}),
    ...(typeof payload.clientSeed === "string" ? { clientSeed: payload.clientSeed } : {}),
    ...(payload.nonce !== undefined && payload.nonce !== null ? { nonce: Number(payload.nonce) } : {}),
  });
}

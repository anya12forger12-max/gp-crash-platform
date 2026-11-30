import { api } from "../../api/client.js";
import { isPanelId, type PanelId } from "./stake.js";

/**
 * Player-facing client for the additive auto-bet session contract.
 *
 * These routes are layered on the canonical game/gateway contracts: the same
 * `api()` wrapper supplies the bearer token, refresh-on-401, request timeout,
 * `{ success, data }` envelope unwrapping and canonical error as every other
 * typed endpoint. The session id is kept in component state; no token, secret
 * or operator credential is ever accepted from or echoed to the UI.
 */

const PATH = "/v1/games/crash/auto-sessions";

/** PDF stop rules: balance below X, single win above Y, total loss limit. */
export interface AutoStopRules {
  balanceBelow?: string;
  singleWinAbove?: string;
  totalLossLimit?: string;
  /** Flat aliases accepted by older game-service deployments. */
  stopOnLoss?: string;
  stopProfit?: string;
  targetMultiplier?: string;
}

export interface AutoSessionInput {
  panel: PanelId;
  amount: string;
  autoCashout?: string;
  rounds: number;
  stopRules?: AutoStopRules;
  /** Flat aliases accepted from callers that do not build a `stopRules` object. */
  stopOnLoss?: string;
  stopProfit?: string;
  targetMultiplier?: string;
  /** Same idempotency key as the socket envelope, when one was minted. */
  idempotencyKey?: string;
}

export interface AutoSession {
  id: string;
  panel: PanelId;
  status: string;
  amount: string;
  autoCashout: string | null;
  roundsLeft: number | null;
  stopRules: AutoStopRules;
}

export const autoSessionsApi = {
  list: () => api<unknown>(PATH),
  create: (body: AutoSessionInput) => api<unknown>(PATH, { method: "POST", body: toRequestBody(body) }),
  stop: (id: string) =>
    api<unknown>(`${PATH}/${encodeURIComponent(id)}/stop`, { method: "POST", body: {} }),
};

/**
 * A gateway that predates these routes answers 404 (missing) or 405 (wrong
 * verb) on the REST edge. That is an absence of support, not a player-facing
 * error: the canonical socket flow stays usable and no error is shown.
 */
export function isUnsupportedSessionError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const raw = error as { status?: unknown; code?: unknown };
  return raw.status === 404 || raw.status === 405 ||
    raw.code === "NOT_FOUND" || raw.code === "METHOD_NOT_ALLOWED";
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Copy only renderable fields out of a server session, in either wire shape. */
export function normalizeStopRules(value: unknown): AutoStopRules {
  if (!value || typeof value !== "object") return {};
  const raw = value as Record<string, unknown>;
  return {
    ...(text(raw.balanceBelow) ? { balanceBelow: text(raw.balanceBelow)! } : {}),
    ...(text(raw.singleWinAbove) ? { singleWinAbove: text(raw.singleWinAbove)! } : {}),
    ...(text(raw.totalLossLimit) ? { totalLossLimit: text(raw.totalLossLimit)! } : {}),
    ...(text(raw.stopOnLoss) ? { stopOnLoss: text(raw.stopOnLoss)! } : {}),
    ...(text(raw.stopProfit) ? { stopProfit: text(raw.stopProfit)! } : {}),
    ...(text(raw.targetMultiplier) ? { targetMultiplier: text(raw.targetMultiplier)! } : {}),
  };
}

/**
 * Copy only the renderable fields out of a server session.
 *
 * Never spread the raw payload into React state: an additive future field could
 * be a credential, and the UI has no reason to hold one.
 */
export function normalizeSession(value: unknown): AutoSession | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const id = text(raw.id);
  if (!id || !isPanelId(raw.panel)) return null;
  return {
    id,
    panel: raw.panel,
    status: text(raw.status) ?? "active",
    amount: text(raw.amount) ?? text(raw.stake) ?? "0",
    autoCashout: text(raw.autoCashout) ?? text(raw.auto_cashout),
    roundsLeft: count(raw.roundsLeft) ?? count(raw.rounds_left) ?? count(raw.rounds),
    stopRules: normalizeStopRules(raw.stopRules ?? raw),
  };
}

/** Accept `{session}`, `{items}`, `{sessions}` or a bare array from the service. */
export function unwrapSession(value: unknown): AutoSession | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  return normalizeSession(raw.session ?? raw.autoSession ?? value);
}

export function unwrapSessions(value: unknown): AutoSession[] {
  const rows: unknown[] = Array.isArray(value)
    ? value
    : value && typeof value === "object"
      ? Array.isArray((value as Record<string, unknown>).items)
        ? ((value as Record<string, unknown>).items as unknown[])
        : Array.isArray((value as Record<string, unknown>).sessions)
          ? ((value as Record<string, unknown>).sessions as unknown[])
          : []
      : [];
  return rows.map(normalizeSession).filter((session): session is AutoSession => session !== null);
}

/**
 * Send both spellings of the stop rules so a new gateway can use the nested
 * document and an older one can keep reading its flat columns. Neither shape
 * adds a rule the player did not enter.
 */
export function toRequestBody(input: AutoSessionInput): Record<string, unknown> {
  const rules = input.stopRules ?? {};
  const nested = normalizeStopRules(rules);
  const stopRules: Record<string, string> = {};
  for (const key of ["balanceBelow", "singleWinAbove", "totalLossLimit", "stopOnLoss", "stopProfit", "targetMultiplier"] as const) {
    const value = nested[key] ?? text(rules[key]);
    if (value) stopRules[key] = value;
  }
  const flat: Record<string, string> = {};
  const stopOnLoss = text(input.stopOnLoss) ?? nested.stopOnLoss;
  const stopProfit = text(input.stopProfit) ?? nested.stopProfit;
  const targetMultiplier = text(input.targetMultiplier) ?? nested.targetMultiplier;
  if (stopOnLoss) flat.stopOnLoss = stopOnLoss;
  if (stopProfit) flat.stopProfit = stopProfit;
  if (targetMultiplier) flat.targetMultiplier = targetMultiplier;
  return {
    panel: input.panel,
    amount: input.amount,
    rounds: input.rounds,
    ...(input.autoCashout ? { autoCashout: input.autoCashout } : {}),
    ...(Object.keys(stopRules).length > 0 ? { stopRules } : {}),
    ...flat,
    ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
  };
}

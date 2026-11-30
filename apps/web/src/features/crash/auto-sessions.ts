import { api } from "../../api/client.js";
import { isPanelId, type PanelId } from "./stake.js";

/**
 * Player-facing client for the additive auto-bet session contract.
 *
 * These routes are layered on the canonical game/gateway contracts: the same
 * `api()` wrapper supplies the bearer token, refresh-on-401, request timeout
 * and canonical error envelope as every other typed endpoint. The session id
 * is kept in component state; no token, secret or operator credential is ever
 * accepted from or echoed to the UI.
 */

const PATH = "/v1/games/crash/auto-sessions";

/** PDF stop rules: balance below X, single win above Y, total loss limit. */
export interface AutoStopRules {
  balanceBelow?: string;
  singleWinAbove?: string;
  totalLossLimit?: string;
}

export interface AutoSessionInput {
  panel: PanelId;
  amount: string;
  autoCashout?: string;
  rounds: number;
  stopRules: AutoStopRules;
}

export interface AutoSession {
  id: string;
  panel: PanelId;
  status: string;
  amount: string;
  autoCashout: string | null;
  roundsLeft: number | null;
}

export const autoSessionsApi = {
  list: () => api<unknown>(PATH),
  create: (body: AutoSessionInput) => api<unknown>(PATH, { method: "POST", body }),
  stop: (id: string) =>
    api<unknown>(`${PATH}/${encodeURIComponent(id)}/stop`, { method: "POST", body: {} }),
};

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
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

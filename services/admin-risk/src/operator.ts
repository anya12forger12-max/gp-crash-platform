/**
 * Opt-in provider→operator bridge runtime (17_OPERATOR_INTEGRATION.md).
 *
 * This module never writes a wallet balance. It signs a short-lived launch
 * assertion, mirrors already-committed game events into a settlement outbox,
 * and posts signed notifications from that outbox to the operator. Every entry
 * point returns immediately when the bridge is disabled or partially
 * configured, so removing the bridge leaves gameplay and wallet behaviour
 * unchanged.
 */

import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import { z } from "zod";
import { operatorBridgeEnabled } from "@gp/config";
import {
  deterministicOperatorEventId,
  isRetryableCallbackStatus,
  operatorCallbackBodySchema,
  operatorRetryDelayMs,
  operatorSignatureHeader,
  signLaunchToken,
  type OperatorCallbackBody,
  type OperatorEventType,
} from "@gp/shared-types";
import type { OperatorLaunchBody } from "@gp/shared-types";
import type { AdminRiskEnv } from "./env.js";
import type { AdminRiskRepository, OperatorOutboxEntry } from "./repo.js";

export interface OperatorLaunchResult {
  launchToken: string;
  expiresAt: string;
  launchUrl: string;
}

export interface OperatorLaunchDeps {
  env: AdminRiskEnv;
  redis: Redis;
}

/**
 * Sign a one-time launch assertion. The caller validates the body and the
 * exact return URL first; this helper stays small enough to test with a fake
 * Redis and a fixed clock.
 */
export async function createOperatorLaunch(
  deps: OperatorLaunchDeps,
  body: OperatorLaunchBody,
  nowMs = Date.now(),
): Promise<OperatorLaunchResult | null> {
  const { env, redis } = deps;
  if (!operatorBridgeEnabled(env)) return null;
  if (!env.OPERATOR_ID || !env.OPERATOR_LAUNCH_SECRET || !env.OPERATOR_LAUNCH_URL) return null;
  if (!body.returnUrl || body.returnUrl !== env.OPERATOR_LAUNCH_RETURN_URL) return null;

  const iat = Math.floor(nowMs / 1000);
  const exp = iat + env.OPERATOR_LAUNCH_TTL_SECONDS;
  const jti = randomUUID();
  const stored = await redis.set(
    `operator:launch:${jti}`,
    "1",
    "EX",
    env.OPERATOR_LAUNCH_TTL_SECONDS,
    "NX",
  );
  if (stored !== "OK") return null;

  const token = signLaunchToken({
    sub: body.userId,
    operatorId: env.OPERATOR_ID,
    iat,
    exp,
    jti,
    nonce: randomUUID(),
    returnUrl: body.returnUrl,
    ...(body.sessionId ? { sessionId: body.sessionId } : {}),
  }, env.OPERATOR_LAUNCH_SECRET);

  const launchUrl = new URL(env.OPERATOR_LAUNCH_URL);
  // Fragment, not query: a short-lived single-use token must not land in
  // access logs or referrers.
  launchUrl.hash = `launch=${token}`;
  return { launchToken: token, expiresAt: new Date(exp * 1000).toISOString(), launchUrl: launchUrl.toString() };
}

const settledPayloadSchema = z.object({
  betId: z.string().uuid(),
  userId: z.string().uuid(),
  roundId: z.string().uuid(),
  amount: z.string(),
  payout: z.string(),
  status: z.enum(["cashed_out", "lost", "cancelled"]),
});

const placedPayloadSchema = z.object({
  betId: z.string().uuid(),
  userId: z.string().uuid(),
  roundId: z.string().uuid(),
  amount: z.string(),
});

/** Translate one existing internal game event into a settlement notification. */
export function operatorCallbackFromEvent(
  type: string,
  payload: Record<string, unknown>,
  occurredAt = new Date().toISOString(),
): OperatorCallbackBody | null {
  let eventType: OperatorEventType;
  let amount: string;
  if (type === "bet.placed") {
    const parsed = placedPayloadSchema.safeParse(payload);
    if (!parsed.success) return null;
    eventType = "debit";
    amount = parsed.data.amount;
  } else if (type === "bet.settled") {
    const parsed = settledPayloadSchema.safeParse(payload);
    if (!parsed.success) return null;
    // A losing bet has no operator-side credit; cancelled bets roll back the
    // original stake, and a cash-out pays the authoritative payout.
    if (parsed.data.status === "lost") return null;
    eventType = parsed.data.status === "cancelled" ? "rollback" : "credit";
    amount = parsed.data.status === "cancelled" ? parsed.data.amount : parsed.data.payout;
  } else {
    return null;
  }

  const parsedPayload = type === "bet.placed"
    ? placedPayloadSchema.parse(payload)
    : settledPayloadSchema.parse(payload);
  const parsed = operatorCallbackBodySchema.safeParse({
    type: eventType,
    eventId: deterministicOperatorEventId({
      type: eventType,
      betId: parsedPayload.betId,
      roundId: parsedPayload.roundId,
    }),
    betId: parsedPayload.betId,
    roundId: parsedPayload.roundId,
    userId: parsedPayload.userId,
    amount,
    occurredAt,
  });
  return parsed.success ? parsed.data : null;
}

export interface OperatorEventDeps {
  env: AdminRiskEnv;
  repo: AdminRiskRepository;
}

/** Mirror an already-committed game event into the outbox, at most once. */
export async function enqueueOperatorCallbackForEvent(
  deps: OperatorEventDeps,
  event: { type: string; payload: Record<string, unknown> },
  occurredAt?: string,
): Promise<OperatorOutboxEntry | null> {
  if (!operatorBridgeEnabled(deps.env)) return null;
  const callback = operatorCallbackFromEvent(event.type, event.payload, occurredAt);
  if (!callback) return null;
  return deps.repo.enqueueOperatorCallback({
    id: callback.eventId,
    betId: callback.betId,
    roundId: callback.roundId,
    userId: callback.userId,
    type: callback.type,
    amount: callback.amount,
    payload: callback,
    idempotencyKey: callback.eventId,
  });
}

export function createOperatorCallbackBody(entry: OperatorOutboxEntry): string {
  return JSON.stringify(entry.payload);
}

export interface OperatorAuditInput {
  entry: OperatorOutboxEntry;
  status: number | null;
  attempts: number;
  error: string;
}

export interface OperatorDispatcherDeps {
  env: AdminRiskEnv;
  repo: AdminRiskRepository;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  batchSize?: number;
  audit: (input: OperatorAuditInput) => Promise<void>;
  log?: (message: string, error?: unknown) => void;
}

export interface OperatorDispatchResult {
  delivered: number;
  retried: number;
  dead: number;
  entries: number;
}

/** Deliver due outbox rows. Safe to call repeatedly; rows use SKIP LOCKED. */
export async function dispatchOperatorCallbacks(deps: OperatorDispatcherDeps): Promise<OperatorDispatchResult> {
  const result: OperatorDispatchResult = { delivered: 0, retried: 0, dead: 0, entries: 0 };
  const { env, repo } = deps;
  if (!operatorBridgeEnabled(env)) return result;
  if (!env.OPERATOR_ID || !env.OPERATOR_CALLBACK_BASE_URL || !env.OPERATOR_CALLBACK_SECRET) return result;

  const now = deps.now?.() ?? new Date();
  const nowMs = now.getTime();
  const timestamp = Math.floor(nowMs / 1000);
  const entries = await repo.claimOperatorCallbacks(deps.batchSize ?? 25, now.toISOString());
  const fetchImpl = deps.fetchImpl ?? fetch;
  result.entries = entries.length;

  for (const entry of entries) {
    const rawBody = createOperatorCallbackBody(entry);
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "Idempotency-Key": entry.id,
      "X-Operator-Event-Id": entry.id,
      "X-Operator-Signature": operatorSignatureHeader(rawBody, env.OPERATOR_CALLBACK_SECRET, timestamp),
    };

    let status: number | null = null;
    let error: string | null = null;
    try {
      const response = await fetchImpl(`${env.OPERATOR_CALLBACK_BASE_URL}/wallet/${entry.type}`, {
        method: "POST",
        headers,
        body: rawBody,
      });
      status = response.status;
      if (status < 200 || status >= 300) error = `HTTP ${status}`;
    } catch (err) {
      error = err instanceof Error ? err.message : "network error";
    }

    if (status !== null && status >= 200 && status < 300) {
      await repo.markOperatorCallback({
        id: entry.id,
        status: "delivered",
        attempts: entry.attempts + 1,
        nextAttemptAt: now.toISOString(),
        lastError: null,
      });
      result.delivered += 1;
      continue;
    }

    const attempts = entry.attempts + 1;
    const retryable = status === null || isRetryableCallbackStatus(status);
    const canRetry = retryable && attempts < env.OPERATOR_CALLBACK_MAX_ATTEMPTS;
    const nextAttemptAt = new Date(
      nowMs + (canRetry ? operatorRetryDelayMs(entry.attempts, env.OPERATOR_CALLBACK_BACKOFF_MS) : 0),
    ).toISOString();
    await repo.markOperatorCallback({
      id: entry.id,
      status: canRetry ? "pending" : "dead",
      attempts,
      nextAttemptAt,
      lastError: error ?? "callback failed",
    });
    if (canRetry) result.retried += 1;
    else result.dead += 1;

    try {
      await deps.audit({ entry, status, attempts, error: error ?? "callback failed" });
    } catch (auditError) {
      // A broken audit table must not stall the outbox. The dispatch result
      // still reports the failure and the row is retried or dead-lettered.
      deps.log?.("operator callback failure audit write failed", auditError);
    }
  }

  return result;
}

/** Background loop. Returns a graceful-stop function; no-op when disabled. */
export function startOperatorDispatcher(
  deps: OperatorDispatcherDeps,
  intervalMs = 1000,
): () => Promise<void> {
  if (!operatorBridgeEnabled(deps.env)) return async () => undefined;
  const timer = setInterval(() => {
    void dispatchOperatorCallbacks(deps).catch((err) => {
      deps.log?.("operator dispatcher tick failed", err);
    });
  }, intervalMs);
  timer.unref?.();
  return async () => clearInterval(timer);
}

import { toMoney, toDecimal, checkMoney, describeMoneyProblem } from "@gp/shared-types";
import type { Exclusion, Limits, Attestation } from "./repo.js";

/**
 * The decision: may this account do this thing right now, and if not, why.
 *
 * Kept as pure functions so the rule is testable without a database, and so the
 * gateway and the wallet cannot drift into different interpretations of the same
 * control. A limit that two services interpret differently is not a limit.
 */

export type Decision =
  | { allowed: true; notes?: Record<string, unknown> }
  | {
      allowed: false;
      code: ExcludedCode;
      message: string;
      /** when the control lifts, for a cooling-off exclusion */
      until?: string | null;
    };

export type ExcludedCode =
  | "SELF_EXCLUDED"
  | "COOLING_OFF"
  | "AGE_UNVERIFIED"
  | "DEPOSIT_LIMIT_REACHED"
  | "DEPOSIT_LIMIT_EXCEEDED"
  | "LOSS_LIMIT_REACHED"
  | "SESSION_LIMIT_REACHED";

/**
 * The actions the control understands, as a runtime value as well as a type.
 *
 * The route that receives an action from another service needs to validate it
 * at the boundary; deriving both the type and the schema from this one list is
 * what stops a value the evaluator does not recognise from being silently
 * treated as `play` -- which would skip the deposit checks entirely.
 */
export const DECISION_ACTIONS = ["play", "deposit", "withdraw", "read", "control"] as const;

export type DecisionAction = (typeof DECISION_ACTIONS)[number];

export interface DecisionInput {
  userId: string;
  exclusion: Exclusion | null;
  limits: Limits | null;
  attestation: Attestation | null;
  /** the platform defaults, which apply when an account has set none */
  defaults: {
    depositLimit: string;
    lossLimit: string;
    sessionLimitMinutes: number;
    maxSingleDeposit: string;
  };
  /** what is being attempted */
  action: DecisionAction;
  /** for a deposit or a bet, the amount requested */
  amount?: string;
  /** login session start, from auth.sessions.created_at via the caller's sid */
  sessionStartedAt?: string | null;
  /** window start for the rolling deposit/loss figures */
  windowSince: string;
  /** rolling figures, already summed */
  depositedInWindow: string;
  netLossInWindow: string;
  requireAgeAttestation: boolean;
  now: string;
}

/**
 * Hard ceiling that applies regardless of the account's own limit.
 *
 * A player can always lower their limit; nothing they can do raises this. The
 * per-account number is the guard against a *pattern*, this is the guard against a
 * single mistake.
 */
export function effectiveDepositLimit(
  input: { limits: Limits | null; defaults: Pick<DecisionInput["defaults"], "depositLimit"> },
): string {
  const account = input.limits?.depositLimit ?? null;
  if (account === null) return input.defaults.depositLimit;
  // whichever is lower: an account can restrict itself below the platform
  // default but never above it
  return toDecimal(account).lt(toDecimal(input.defaults.depositLimit)) ? account : input.defaults.depositLimit;
}

export function effectiveLossLimit(
  input: { limits: Limits | null; defaults: Pick<DecisionInput["defaults"], "lossLimit"> },
): string {
  const account = input.limits?.lossLimit ?? null;
  if (account === null) return input.defaults.lossLimit;
  return toDecimal(account).lt(toDecimal(input.defaults.lossLimit)) ? account : input.defaults.lossLimit;
}

export function effectiveSessionLimitMinutes(
  input: { limits: Limits | null; defaults: Pick<DecisionInput["defaults"], "sessionLimitMinutes"> },
): number {
  const account = input.limits?.sessionLimitMinutes ?? null;
  if (account === null) return input.defaults.sessionLimitMinutes;
  return Math.min(account, input.defaults.sessionLimitMinutes);
}

export function evaluate(input: DecisionInput): Decision {
  // 0. control reads are how an excluded player sees and sets the controls that
  //    apply to them. Refusing these would leave the strongest refusal with no
  //    explanation and no way to reach responsible-gaming help.
  if (input.action === "control") return { allowed: true };

  // 1. exclusion, before anything else. A self-excluded account must not be able
  //    to read, bet, deposit, or withdraw -- not even to see its own balance.
  if (input.exclusion) {
    return input.exclusion.type === "self_exclusion"
      ? {
          allowed: false,
          code: "SELF_EXCLUDED",
          // deliberately no `until`: a permanent exclusion has none, and implying
          // a lifting point would invite an appeal process we do not have
          message: "This account is self-excluded and cannot be used.",
          until: null,
        }
      : {
          allowed: false,
          code: "COOLING_OFF",
          message: "This account is in a cooling-off period.",
          until: input.exclusion.endsAt,
        };
  }

  // 2. age attestation, before any play or money movement
  if (input.requireAgeAttestation && input.action !== "read") {
    if (input.attestation?.ageStatus !== "verified") {
      return {
        allowed: false,
        code: "AGE_UNVERIFIED",
        message: "Age verification is required before this account can be used.",
      };
    }
  }

  if (input.action === "read") return { allowed: true };

  // 3. session limit. The login's own start is authoritative: refreshing the
  //    refresh token keeps the sid, so rotating credentials cannot reset the
  //    clock. A caller without a session id cannot be checked against this
  //    control; the gateway and realtime always supply one for player actions.
  if (input.sessionStartedAt) {
    const started = Date.parse(input.sessionStartedAt);
    const nowMs = Date.parse(input.now);
    const limitMinutes = effectiveSessionLimitMinutes(input);
    if (
      Number.isFinite(started) &&
      Number.isFinite(nowMs) &&
      nowMs - started >= limitMinutes * 60_000
    ) {
      return {
        allowed: false,
        code: "SESSION_LIMIT_REACHED",
        message: `Your session limit of ${limitMinutes} minutes has been reached. Sign in again to continue.`,
      };
    }
  }

  // 4. loss limit, checked before a deposit too: a player who has hit their loss
  //    cap must not be able to keep topping the balance up. For a bet, the stake
  //    is projected: waiting until the cap is already crossed would let the bet
  //    that crosses it through.
  const lossLimit = effectiveLossLimit(input);
  const stake = input.action === "play" && input.amount !== undefined && checkMoney(input.amount).ok
    ? toDecimal(input.amount)
    : toDecimal(0);
  if (
    toDecimal(input.netLossInWindow).gte(toDecimal(lossLimit)) ||
    toDecimal(input.netLossInWindow).plus(stake).gt(toDecimal(lossLimit))
  ) {
    return {
      allowed: false,
      code: "LOSS_LIMIT_REACHED",
      message: "Your loss limit for this period has been reached.",
    };
  }

  if (input.action === "withdraw") return { allowed: true };

  // 4. deposit limits
  if (input.action === "deposit") {
    if (input.amount !== undefined) {
      const amount = checkMoney(input.amount);
      if (!amount.ok) {
        return {
          allowed: false,
          code: "DEPOSIT_LIMIT_EXCEEDED",
          message: describeMoneyProblem(amount.problem),
        };
      }
      if (amount.value!.gt(toDecimal(input.defaults.maxSingleDeposit))) {
        return {
          allowed: false,
          code: "DEPOSIT_LIMIT_EXCEEDED",
          message: `A single deposit may not exceed ${toMoney(input.defaults.maxSingleDeposit)}.`,
        };
      }
    }
    const limit = effectiveDepositLimit(input);
    const projected = toDecimal(input.depositedInWindow).plus(
      toDecimal(input.amount ?? "0"),
    );
    if (projected.gt(toDecimal(limit))) {
      return {
        allowed: false,
        code: "DEPOSIT_LIMIT_REACHED",
        message: `Your deposit limit for this period is ${toMoney(limit)}.`,
      };
    }
  }

  return { allowed: true };
}

/** Compact shape cached in Redis for the gateway. */
export interface CachedDecision {
  allowed: boolean;
  code?: ExcludedCode;
  until?: string | null;
}

export function toCached(decision: Decision): CachedDecision {
  if (decision.allowed) return { allowed: true };
  return { allowed: false, code: decision.code, until: decision.until ?? null };
}

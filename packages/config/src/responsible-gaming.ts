import type { Redis } from "ioredis";

/**
 * The responsible-gaming check, shared by every entry point.
 *
 * It lives here rather than in one service because the gateway is **not** the only way
 * in. The web client places real bets over a WebSocket, and that path reaches the game
 * service without passing the gateway's HTTP hook -- so when the checker lived only in
 * the gateway, a self-excluded account (which the responsible-gaming service's own
 * invariant says must not be able to "read, bet, deposit, or withdraw") could connect
 * and keep betting through the socket.
 *
 * One implementation, two call sites. Two implementations would drift, and a
 * player-protection control that one caller interprets differently is not a control --
 * the same reasoning the responsible-gaming service itself uses for owning the decision.
 */
export interface RgDecision {
  allowed: boolean;
  code?: string;
  until?: string | null;
  message?: string;
}

export interface CheckOptions {
  /**
   * Cache for the decision, and optional.
   *
   * The responsible-gaming service recomputes deposits and net loss from the database on
   * every call, so an uncached checker on a hot path is a real cost. It is optional rather
   * than required because the caller may legitimately have no client to offer -- the
   * realtime service has no dedicated Redis connection -- and skipping the cache is a
   * performance question, not a correctness one. Absent a cache the check still runs and
   * still fails closed; it simply asks again.
   */
  redis?: Redis;
  url: string | undefined;
  serviceToken: string;
  userId: string;
  method: string;
  path: string;
  /**
   * Amount being moved, as a money string, for deposit-classified requests.
   *
   * The RG service evaluates `maxSingleDeposit` and the projected total against
   * this. Without it a single 50,000 deposit is indistinguishable from a read
   * and both checks silently pass, so the limit is not a control.
   */
  amount?: string;
  /** override for tests */
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const TTL_SECONDS = 15;

/**
 * Cache namespaces for responsible-gaming decisions.
 *
 * Both the service that invalidates and the callers that populate these keys
 * must use the same builders. Two copies of `rg:gw:${userId}:${action}` drifted
 * apart: the service deleted `rg:decision:${userId}` (a key nobody reads) while
 * the gateway kept serving a stale allow/denial for up to 15 seconds after a
 * self-exclusion or a limit change.
 */
export const RG_DECISION_PREFIX = "rg:decision:";
export const RG_GATEWAY_PREFIX = "rg:gw:";
export type RgAction = "read" | "play" | "deposit" | "withdraw";

export function rgDecisionCacheKey(userId: string): string {
  return `${RG_DECISION_PREFIX}${userId}`;
}

export function rgGatewayCacheKey(userId: string, action: RgAction, amount?: string): string {
  return `${RG_GATEWAY_PREFIX}${userId}:${action}${action === "deposit" ? `:${amount ?? "none"}` : ""}`;
}

/** Match every action/amount-scoped gateway decision for one user. */
export function rgGatewayCachePattern(userId: string): string {
  return `${RG_GATEWAY_PREFIX}${userId}:*`;
}

/** Paths a player may reach while excluded, so a refusal can be explained. */
const ALLOWED_WHEN_EXCLUDED = new Set([
  // These are the paths the responsible-gaming service actually serves. The
  // earlier /v1/rg/* aliases matched no route at all: the client calls
  // /v1/player/limits, /v1/player/exclusions and /v1/player/attestation, so an
  // excluded player could not read the very control that was blocking them.
  "/v1/player/exclusions",
  "/v1/player/limits",
  "/v1/player/attestation",
  "/v1/auth/me",
  "/v1/health",
]);

/**
 * Map a route to the action the responsible-gaming service understands.
 * Defaulting to "read" is deliberate: a route nobody classified is treated as the
 * least restrictive action, and a newly added money route inherits "play" only
 * once it is classified -- so the conservative default is to NOT let it move
 * money, which is why anything touching a payment path maps to deposit/play.
 */
export function classify(method: string, path: string): RgAction {
  if (ALLOWED_WHEN_EXCLUDED.has(path)) return "read";
  if (path.startsWith("/v1/payments/") && path.includes("withdraw")) return "withdraw";
  if (path.startsWith("/v1/payments/") && (method === "POST" || method === "PATCH")) return "deposit";
  /**
   * Anything that mutates under the games prefix is wagering.
   *
   * This used to match `/v1/game/` and `/v1/bets`. Neither is routed: the gateway's route
   * map sends the plural `games` prefix to the game service, and there is no `bets`
   * prefix at all. So the "play" classification covered two paths that do not exist while
   * the path that does exist and moves money -- `POST /v1/games/instant/:code/bets` --
   * fell through to "read".
   *
   * That is a silent failure of a player-protection control: the responsible-gaming
   * service applies wagering limits by action, so a request it believes is a read is
   * checked for nothing that matters. A player past their loss limit, or in a session
   * over the session limit, could still place real instant bets over HTTP.
   *
   * Non-GET under `games` is classified as play rather than trying to enumerate the
   * betting routes, because a new money route must not be able to appear as a read.
   * That deliberately over-classifies harmless writes like rotating a fairness seed --
   * the conservative direction, since it means they are checked against wagering limits
   * rather than exempt from them.
   */
  if (path.startsWith("/v1/games/")) return method === "GET" || method === "HEAD" ? "read" : "play";
  // kept: the game service's own routes, in case a prefix is ever added to the map
  if (path.startsWith("/v1/game/") || path.startsWith("/v1/bets")) return "play";

  // Taking an entry in a tournament is wagering: it debits a fee. Without this
  // it fell through to "read", so a player already over their loss limit could
  // still enter paid tournaments -- the limit is only consulted for actions the
  // RG service recognises as more than a read.
  if (/^\/v1\/tournaments\/[^/]+\/enter$/.test(path)) return "play";

  // Claiming a reward is an incentive to keep playing, which is the specific
  // thing exclusion exists to stop. It is also "read" by default otherwise, so
  // an excluded-but-not-hard-excluded player could farm one.
  if (/^\/v1\/rewards\/claim$/.test(path)) return "play";

  // These claims credit the withdrawable main/bonus wallet. They used to fall
  // through to "read", which skipped the age-attestation and loss-limit checks
  // in the RG service even though money moved. Non-GET is deliberate: a new
  // claim route under these prefixes must not quietly inherit an exemption.
  if (path.startsWith("/v1/referral/") || path.startsWith("/v1/vip/") || path.startsWith("/v1/promotions/")) {
    return method === "GET" || method === "HEAD" ? "read" : "play";
  }

  return "read";
}

export async function checkResponsibleGaming(opts: CheckOptions): Promise<RgDecision> {
  const { redis, url, serviceToken, userId, method, path } = opts;
  const now = opts.now ?? (() => Date.now());

  // no service configured: only acceptable outside production, and the call
  // site treats a missing URL in production as a closed decision
  if (!url) {
    return { allowed: false, code: "RG_UNAVAILABLE", message: "responsible gaming enforcement is not configured" };
  }

  const action = classify(method, path);
  // The decision depends on the action and (for deposits) the amount. A single
  // `rg:gw:{userId}` key made a deposit-limit denial block an unrelated read for
  // 15s, and made an allow for one amount stand in for every later amount.
  // The builder lives in @gp/config so the RG service invalidates exactly the
  // keys this call site writes.
  const key = rgGatewayCacheKey(userId, action, opts.amount);
  try {
    const cached = await redis?.get(key);
    if (cached) {
      const parsed = JSON.parse(cached) as RgDecision;
      // the cached decision applies to a hard-excluded account regardless of route
      if (!parsed.allowed) return withMessage(parsed);
    }
  } catch {
    // a cache read failure must not become a denial by accident; fall through to
    // the authoritative call
  }

  const fetchImpl = opts.fetchImpl ?? fetch;
  let decision: RgDecision;
  try {
    const res = await fetchImpl(`${url}/v1/internal/check`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-service-token": serviceToken },
      body: JSON.stringify({ userId, action, ...(opts.amount !== undefined ? { amount: opts.amount } : {}) }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) {
      // fail closed: an erroring control stops the request
      return { allowed: false, code: "RG_UNAVAILABLE", message: "responsible gaming check failed" };
    }
    const body = (await res.json()) as { data?: { decision?: unknown } };
    const parsed = body.data?.decision;
    /**
     * A 200 without a decision is not permission.
     *
     * This used to default to `{ allowed: true }`, so any response that parsed as
     * JSON but carried no decision -- an empty body from a proxy, a changed
     * response shape, a stub endpoint -- switched the control off for every
     * caller. Absence of a refusal is not an allow; it is an unknown, and an
     * unknown must stop the request like any other outage.
     */
    if (!isDecision(parsed)) {
      return { allowed: false, code: "RG_UNAVAILABLE", message: "responsible gaming check failed" };
    }
    decision = parsed;
  } catch {
    return { allowed: false, code: "RG_UNAVAILABLE", message: "responsible gaming check failed" };
  }

  // A cached allow on a money route is dangerous: the RG service computes the
  // projected deposit/loss from fresh DB state, and replaying an old allow lets
  // several deposits through a limit that the service would have refused. Only
  // reads get cached allows; money routes re-check every time. Denials are safe
  // to cache briefly under their action/amount-scoped key.
  if (!decision.allowed || action === "read") {
    try {
      await redis?.set(key, JSON.stringify(decision), "EX", TTL_SECONDS);
    } catch {
      // caching is an optimisation; never fail a request because of it
    }
  }
  void now;
  return withMessage(decision);
}

/**
 * Runtime shape check for a decision received over the wire.
 *
 * The response crosses a service boundary, so TypeScript's `as` proves nothing.
 * In particular `allowed` must be a real boolean: a string "false" is truthy and
 * would have been read as an allow by the old code.
 */
function isDecision(value: unknown): value is RgDecision {
  if (typeof value !== "object" || value === null) return false;
  const d = value as { allowed?: unknown; code?: unknown; until?: unknown; message?: unknown };
  if (typeof d.allowed !== "boolean") return false;
  if (d.code !== undefined && typeof d.code !== "string") return false;
  if (d.until !== undefined && d.until !== null && typeof d.until !== "string") return false;
  if (d.message !== undefined && typeof d.message !== "string") return false;
  return true;
}

const MESSAGES: Record<string, string> = {
  SELF_EXCLUDED: "This account is self-excluded and cannot be used.",
  COOLING_OFF: "This account is in a cooling-off period.",
  AGE_UNVERIFIED: "Age verification is required before this account can be used.",
  DEPOSIT_LIMIT_REACHED: "Your deposit limit for this period has been reached.",
  DEPOSIT_LIMIT_EXCEEDED: "This deposit exceeds your limit.",
  LOSS_LIMIT_REACHED: "Your loss limit for this period has been reached.",
};

function withMessage(d: RgDecision): RgDecision {
  if (d.allowed) return d;
  return { ...d, message: d.message ?? MESSAGES[d.code ?? ""] ?? "Blocked by a responsible gaming control." };
}

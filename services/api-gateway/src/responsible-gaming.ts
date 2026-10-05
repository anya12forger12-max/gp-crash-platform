import type { Redis } from "ioredis";

/**
 * Responsible-gaming enforcement at the gateway.
 *
 * The decision is cached in Redis for a short window, because a database check on
 * every request is not affordable and a per-request service hop makes the gateway
 * a single point of failure for the whole platform. The TTL is the honest part of
 * that trade: a player who self-excludes is locked out within the TTL, not
 * instantly, and the self-exclusion endpoint invalidates its own cache entry so
 * the common case is immediate.
 *
 * Fails CLOSED by design -- see the call site. An unreachable control must stop
 * money, not wave it through.
 */

export interface RgDecision {
  allowed: boolean;
  code?: string;
  until?: string | null;
  message?: string;
}

export interface CheckOptions {
  redis: Redis;
  url: string | undefined;
  serviceToken: string;
  userId: string;
  method: string;
  path: string;
  /** override for tests */
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const TTL_SECONDS = 15;

/** Paths a player may reach while excluded, so a refusal can be explained. */
const ALLOWED_WHEN_EXCLUDED = new Set([
  "/v1/rg/exclusions",
  "/v1/rg/limits",
  "/v1/rg/attestation",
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
export { checkResponsibleGaming } from "@gp/config";

export function classify(method: string, path: string): "read" | "play" | "deposit" | "withdraw" {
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

  return "read";
}

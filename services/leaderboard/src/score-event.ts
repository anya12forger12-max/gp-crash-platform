import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * `score.submitted` is a service-to-service event, not a player write.
 *
 * The leaderboard's own SERVICE_TOKEN authenticates the producer and keys the
 * signature over the result. A player's access token is signed with a different
 * secret and cannot produce this signature, so a browser can no longer post an
 * arbitrary score. Game/History sign the same canonical payload when they
 * publish a settled result.
 */
export interface GameResult {
  game: string;
  betId: string;
  status: "cashed_out" | "completed";
  score: number;
  userId: string;
}

export interface UnsignedScoreEvent {
  type: "score.submitted";
  eventId: string;
  user_id: string;
  username: string;
  game_type: string;
  score: number;
  result: GameResult;
}

export interface ScoreSubmittedEvent extends UnsignedScoreEvent {
  signature: string;
}

/** Stable field order: verifier and producer must hash byte-identical input. */
export function scoreEventPayload(event: UnsignedScoreEvent): string {
  return JSON.stringify({
    type: event.type,
    eventId: event.eventId,
    user_id: event.user_id,
    username: event.username,
    game_type: event.game_type,
    score: event.score,
    result: {
      game: event.result.game,
      betId: event.result.betId,
      status: event.result.status,
      score: event.result.score,
      userId: event.result.userId,
    },
  });
}

export function signScoreEvent(event: UnsignedScoreEvent, secret: string): string {
  return createHmac("sha256", secret).update(scoreEventPayload(event)).digest("hex");
}

export function scoreEventMatches(event: ScoreSubmittedEvent, secret: string): boolean {
  const expected = Buffer.from(signScoreEvent(event, secret), "hex");
  const actual = Buffer.from(event.signature, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Constant-time comparison for the `x-service-token` header. */
export function serviceTokenMatches(presented: unknown, expected: string): boolean {
  if (typeof presented !== "string" || presented.length === 0) return false;
  const a = Buffer.from(presented, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

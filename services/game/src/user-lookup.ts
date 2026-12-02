import type { InternalEventType } from "@gp/shared-types";
import type { PublishEvent } from "./engine.js";

/**
 * Resolve the display name that `bet.settled` owes downstream consumers.
 *
 * 04_REALTIME_EVENTS.md requires `username` on the event, and History stores it
 * for masked leaderboards. Game only knows the user id from a bet request, so
 * the authoritative value comes from Auth's service-token lookup rather than
 * a client-supplied header. A directory outage must not hold a settlement hostage:
 * the user id remains authoritative and the display name degrades to "".
 */
export interface UsernameLookup {
  lookup(userId: string): Promise<string | null>;
}

export class HttpUsernameLookup implements UsernameLookup {
  private readonly baseUrl: string;
  private readonly serviceToken: string;
  private readonly fetchImpl: typeof fetch;

  constructor(baseUrl: string, serviceToken: string, fetchImpl: typeof fetch = fetch) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.serviceToken = serviceToken;
    this.fetchImpl = fetchImpl;
  }

  async lookup(userId: string): Promise<string | null> {
    const res = await this.fetchImpl(`${this.baseUrl}/internal/users/${encodeURIComponent(userId)}`, {
      method: "GET",
      headers: { "x-service-token": this.serviceToken },
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as {
      data?: { user?: { username?: unknown } };
      user?: { username?: unknown };
    } | null;
    const name = body?.data?.user?.username ?? body?.user?.username;
    return typeof name === "string" && name.length > 0 ? name : null;
  }
}

/** Short TTL: a profile rename should reach a later settlement without a restart. */
export function cachedUsernameLookup(
  source: UsernameLookup,
  ttlMs = 60_000,
  now: () => number = Date.now,
): UsernameLookup {
  const cache = new Map<string, { value: string | null; expiresAt: number }>();
  return {
    async lookup(userId: string): Promise<string | null> {
      const hit = cache.get(userId);
      if (hit && hit.expiresAt > now()) return hit.value;
      let value: string | null;
      try {
        value = await source.lookup(userId);
      } catch (err) {
        // An Auth outage must not stall a settlement. Do not cache this failure:
        // the next settlement may find the directory healthy again.
        if (hit) return hit.value;
        void err;
        return null;
      }
      cache.set(userId, { value, expiresAt: now() + ttlMs });
      return value;
    },
  };
}

/**
 * Decorate the single publish boundary shared by routes and the round engine.
 * An event that already carries a username is left alone, so the decorator is
 * safe to apply twice and replayed settlements keep their original identity.
 */
export function withSettlementUsername(publish: PublishEvent, lookup: UsernameLookup): PublishEvent {
  return async (type: InternalEventType, payload: Record<string, unknown>) => {
    if (type !== "bet.settled" || typeof payload.username === "string") return publish(type, payload);
    const userId = typeof payload.userId === "string" ? payload.userId : "";
    let username = "";
    if (userId) {
      try {
        username = (await lookup.lookup(userId)) ?? "";
      } catch {
        username = "";
      }
    }
    return publish(type, { ...payload, username });
  };
}

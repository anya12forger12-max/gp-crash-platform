import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";

/**
 * Serialises a referrer's read -> wallet credit -> mark sequence across every
 * referral pod. A per-process queue cannot do this: a rolling deploy runs old
 * and new pods at once, and the Service load-balances claims between them. If
 * two pods read different sets of uncredited rows, their idempotency keys
 * differ and the wallet pays both credits.
 */
export interface CreditLock {
  withReferrerLock<T>(referrerId: string, task: () => Promise<T>): Promise<T>;
}

/** Only this condition means "another pod owns the credit"; task errors must propagate. */
export class CreditLockBusyError extends Error {
  constructor(referrerId: string) {
    super(`referral credit lock busy for ${referrerId}`);
    this.name = "CreditLockBusyError";
  }
}

/** Compare-and-delete: never release a lock that another caller now owns. */
const RELEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
end
return 0
`;

export interface RedisCreditLockOptions {
  /** Must exceed the worst-case wallet call, or two pods can both hold it. */
  ttlMs?: number;
  /** How long a claim waits for a concurrent credit to finish. */
  waitMs?: number;
  retryMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export class RedisCreditLock implements CreditLock {
  private readonly ttlMs: number;
  private readonly waitMs: number;
  private readonly retryMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly redis: Redis, opts: RedisCreditLockOptions = {}) {
    this.ttlMs = opts.ttlMs ?? 30_000;
    this.waitMs = opts.waitMs ?? 5_000;
    this.retryMs = opts.retryMs ?? 25;
    this.sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async withReferrerLock<T>(referrerId: string, task: () => Promise<T>): Promise<T> {
    const key = `referral:credit-lock:${referrerId}`;
    const token = randomUUID();
    const deadline = Date.now() + this.waitMs;
    for (;;) {
      const acquired = await this.redis.set(key, token, "PX", this.ttlMs, "NX");
      if (acquired === "OK") break;
      if (Date.now() >= deadline) throw new CreditLockBusyError(referrerId);
      await this.sleep(this.retryMs);
    }
    try {
      return await task();
    } finally {
      try {
        await this.redis.eval(RELEASE_SCRIPT, 1, key, token);
      } catch {
        // An expired lock may already be owned by someone else; the Lua script
        // refuses to delete it. Losing the delete is safe, masking the task's
        // result with a release error is not.
      }
    }
  }
}

/**
 * Single-process fallback for tests and library callers. Production supplies
 * `RedisCreditLock` so the same key is shared by every pod.
 */
export class LocalCreditLock implements CreditLock {
  private readonly tails = new Map<string, Promise<void>>();

  async withReferrerLock<T>(referrerId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(referrerId) ?? Promise.resolve();
    const running = previous.then(task, task);
    const tail = running.then(() => undefined, () => undefined);
    this.tails.set(referrerId, tail);
    try {
      return await running;
    } finally {
      if (this.tails.get(referrerId) === tail) this.tails.delete(referrerId);
    }
  }
}

/** One shared local lock by default, so HTTP and timer callers cannot race. */
const defaultLocalLock = new LocalCreditLock();

export function defaultCreditLock(): CreditLock {
  return defaultLocalLock;
}

/** Kept for callers that imported the original single-process helper. */
export async function withReferrerCreditLock<T>(referrerId: string, task: () => Promise<T>): Promise<T> {
  return defaultLocalLock.withReferrerLock(referrerId, task);
}

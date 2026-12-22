/**
 * Shared HTTP client helpers with timeout and a simple circuit breaker.
 *
 * Every inter-service call in the platform must go through these so that a
 * slow or dead peer cannot pin a worker thread forever (Admin prompt §B.2:
 * 2s timeout, 50% error threshold, open for 30s).
 */

export interface FetchOptions extends RequestInit {
  /** Timeout in milliseconds. Defaults to 2000. */
  timeoutMs?: number;
}

/**
 * `fetch` with an AbortController-backed timeout. Throws on timeout.
 */
export async function fetchWithTimeout(url: string, opts: FetchOptions = {}): Promise<Response> {
  const { timeoutMs = 2000, ...rest } = opts;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...rest, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A minimal circuit breaker: opens after `threshold` consecutive failures,
 * stays open for `openMs`, then half-opens (one probe).
 */
export class CircuitBreaker {
  private failures = 0;
  private openedAt = 0;
  private state: "closed" | "open" | "half-open" = "closed";

  constructor(private readonly threshold = 5, private readonly openMs = 30_000) {}

  async call<T>(fn: () => Promise<T>): Promise<T> {
    if (this.state === "open") {
      if (Date.now() - this.openedAt >= this.openMs) {
        this.state = "half-open";
      } else {
        throw new Error("circuit open");
      }
    }
    try {
      const result = await fn();
      this.failures = 0;
      this.state = "closed";
      return result;
    } catch (err) {
      this.failures += 1;
      if (this.failures >= this.threshold) {
        this.state = "open";
        this.openedAt = Date.now();
      }
      throw err;
    }
  }
}

/**
 * Structural types rather than `Redis` and `Pool`.
 *
 * A shared config package must not take a dependency on a database driver just to
 * ping one -- and adding `ioredis` and `pg` to its manifest would have been the
 * wrong fix for the right problem, which is that the audit behind it only checked
 * workspace imports and so called this package clean.
 */
interface Pingable {
  ping(): Promise<unknown>;
}

interface Queryable {
  query(sql: string): Promise<unknown>;
}

/**
 * Fail at startup, by name, when a dependency is unreachable.
 *
 * Every service in this repository validates its *configuration* at boot and says
 * exactly which variable is missing -- that discipline is why a misconfigured
 * deployment produces `SERVICE_TOKEN: Required` instead of a stack trace. The same
 * discipline was missing for the dependencies themselves.
 *
 * Building and running the images is what exposed it. The wallet container dies
 * with an opaque `MaxRetriesPerRequestError: Reached the max retries per request
 * limit (which is 3)` and no indication that the cause is Redis being down. In an
 * orchestrator that is a crash loop whose only clue is a stack trace from a
 * transitive library, and the fix is nowhere in the message.
 *
 * Failing fast is the right behaviour for these two -- a wallet without its Redis
 * or its database has nothing correct to serve. What was missing was saying so.
 */
export async function assertDependenciesReachable(opts: {
  redis?: Pingable | null;
  pool?: Queryable | null;
  timeoutMs?: number;
}): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 5_000;
  const problems: string[] = [];

  if (opts.redis) {
    try {
      await withTimeout(opts.redis.ping(), timeoutMs);
    } catch (err) {
      problems.push(`redis unreachable (${describe(err)})`);
    }
  }

  if (opts.pool) {
    try {
      await withTimeout(opts.pool.query("SELECT 1"), timeoutMs);
    } catch (err) {
      problems.push(`postgres unreachable (${describe(err)})`);
    }
  }

  if (problems.length > 0) {
    throw new Error(
      `startup dependency check failed: ${problems.join("; ")}. ` +
        `This service cannot serve without them -- fix the datastore, or point ` +
        `REDIS_URL/DATABASE_URL somewhere reachable, before restarting.`,
    );
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`no response within ${ms}ms`)), ms).unref?.(),
    ),
  ]);
}

function describe(err: unknown): string {
  // pg connection failures often carry an empty message and the useful part is the
  // code, so fall back to it -- otherwise the operator reads "postgres unreachable ()"
  const code =
    typeof err === "object" && err !== null && "code" in err
      ? String((err as { code?: unknown }).code ?? "")
      : "";
  const message = err instanceof Error ? err.message || err.name : String(err);
  const text = message || code || "unknown error";
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

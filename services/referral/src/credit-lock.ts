/**
 * Per-referrer serialisation for the read -> wallet credit -> mark sequence.
 *
 * The claim endpoint and the timer-driven batch both select uncredited
 * commissions before calling the wallet. A wallet idempotency key derived from
 * the rows each caller selected only deduplicates *identical* sets: if a new
 * commission lands between the two reads, the keys differ and both credits are
 * paid. Both paths live in this single-replica service, so a short in-process
 * queue per referrer is enough to make the two reads and their marks atomic
 * with respect to each other.
 *
 * The queue must keep running tasks even if the previous task failed, and must
 * not leave an unhandled rejection behind for a caller that did not await it.
 */
const tails = new Map<string, Promise<void>>();

export async function withReferrerCreditLock<T>(referrerId: string, task: () => Promise<T>): Promise<T> {
  const previous = tails.get(referrerId) ?? Promise.resolve();
  const running = previous.then(task, task);
  const tail = running.then(() => undefined, () => undefined);
  tails.set(referrerId, tail);
  try {
    return await running;
  } finally {
    // Only delete our own tail: a newer caller may already be queued behind it.
    if (tails.get(referrerId) === tail) tails.delete(referrerId);
  }
}

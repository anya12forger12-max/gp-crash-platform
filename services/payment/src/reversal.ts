import type { EnqueueReversalInput, PaymentRepository, ReversalJob } from "./repo.js";

/** The Wallet credit leg that puts a failed withdrawal back into USER_MAIN. */
export interface ReversalWallet {
  credit(input: {
    userId: string;
    amount: string;
    type: string;
    referenceType: string;
    referenceId: string;
    idempotencyKey: string;
  }): Promise<boolean>;
}

function creditInput(job: ReversalJob) {
  return {
    userId: job.userId,
    amount: job.amount,
    type: "withdrawal_reversal",
    referenceType: "payment",
    referenceId: job.paymentId,
    idempotencyKey: job.idempotencyKey,
  };
}

/**
 * Try one reversal. A `false` (or a thrown) wallet response is NOT a completed
 * reversal: the job stays pending and will be retried with the same
 * idempotency key. Only a confirmed credit may terminalise the payment.
 */
export async function attemptReversal(
  repo: PaymentRepository,
  wallet: ReversalWallet,
  job: ReversalJob,
): Promise<boolean> {
  let confirmed = false;
  try {
    confirmed = await wallet.credit(creditInput(job));
  } catch {
    confirmed = false;
  }
  if (confirmed) {
    await repo.completeReversal(job.id);
  } else {
    await repo.recordReversalFailure(job.id, "wallet did not confirm the reversal");
  }
  return confirmed;
}

/** Requeue a failure without double-paying: the key comes from the stored job. */
export async function queueReversal(
  repo: PaymentRepository,
  input: EnqueueReversalInput,
): Promise<ReversalJob> {
  return repo.enqueueReversal(input);
}

export interface OutboxRun {
  claimed: number;
  completed: number;
  pending: number;
}

/**
 * Drain due reversal work. Called from the request that failed as well as from
 * the service's retry timer, so a wallet blip is repaired without operator
 * intervention and a crash leaves durable work for the next pass.
 */
export async function processReversalOutbox(
  repo: PaymentRepository,
  wallet: ReversalWallet | null,
  limit = 20,
): Promise<OutboxRun> {
  if (!wallet) return { claimed: 0, completed: 0, pending: 0 };
  const jobs = await repo.claimDueReversals(limit);
  let completed = 0;
  for (const job of jobs) {
    // A job already completed by the request path must not be paid again.
    if (job.status === "done") continue;
    if (await attemptReversal(repo, wallet, job)) completed += 1;
  }
  return { claimed: jobs.length, completed, pending: jobs.length - completed };
}

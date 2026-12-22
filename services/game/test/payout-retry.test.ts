import { describe, it, expect } from "vitest";
import { creditWithRetry } from "../src/app.js";

/**
 * The payout retry, proven against a wallet that is briefly unavailable.
 *
 * Why the retry exists at all: the instant games decide their outcome in the same request
 * that places the bet. A single failed credit therefore leaves nothing for the client to
 * retry -- the outcome is decided, the stake is held, and the win is recorded. The
 * leaderboard sums recorded `cashed_out` payouts, so that is not only a stuck escrow but
 * a ranked win with no money behind it.
 *
 * The retry is only safe because the idempotency key is stable: a second attempt replays
 * rather than paying twice. That is the property these cases pin down, alongside the
 * deliberate decision to give up rather than loop forever.
 *
 * An injected `sleep` keeps the whole file instant and makes the attempt count
 * assertable instead of waited out.
 */
function wallet(behaviour: (n: number) => { ok: boolean; balance: string | null; code?: string }) {
  let calls = 0;
  return {
    calls: () => calls,
    client: {
      async credit() {
        calls++;
        return behaviour(calls);
      },
    } as never,
  };
}

const input = { userId: "u1", amount: "12.00000000", type: "payout" as const, idempotencyKey: "instant-payout:bet-1" };

describe("the payout retry", () => {
  it("succeeds first time and does not retry", async () => {
    const w = wallet((n) => ({ ok: n === 1, balance: n === 1 ? "112.00000000" : null, code: n === 1 ? undefined : "X" }));
    const res = await creditWithRetry(w.client, input, { sleep: async () => undefined });
    expect(res.ok).toBe(true);
    expect(res.balance).toBe("112.00000000");
    expect(w.calls()).toBe(1);
  });

  it("rides out a transient failure without paying twice", async () => {
    // fails twice, then succeeds -- the shape of a wallet briefly unavailable under load
    const w = wallet((n) => (n < 3 ? { ok: false, balance: null, code: "WALLET_UNAVAILABLE" } : { ok: true, balance: "112.00000000" }));
    const res = await creditWithRetry(w.client, input, { sleep: async () => undefined });
    expect(res.ok).toBe(true);
    expect(w.calls()).toBe(3);
  });

  it("gives up rather than looping forever, and reports the wallet's own reason", async () => {
    const w = wallet(() => ({ ok: false, balance: null, code: "WALLET_UNAVAILABLE" }));
    const res = await creditWithRetry(w.client, input, { attempts: 3, sleep: async () => undefined });
    expect(res.ok).toBe(false);
    // not a generic failure of ours: the reason is the wallet's, so an operator reading
    // the log sees the real cause rather than a paraphrase
    expect(res.code).toBe("WALLET_UNAVAILABLE");
    expect(w.calls()).toBe(3);
  });

  it("reuses one idempotency key throughout, so a retry cannot pay twice", async () => {
    // a wallet that only honours the first key would double-pay if the key drifted
    const seen: string[] = [];
    let calls = 0;
    const res = await creditWithRetry(
      {
        async credit(i: { idempotencyKey: string }) {
          calls++;
          seen.push(i.idempotencyKey);
          return calls < 3 ? { ok: false, balance: null, code: "X" } : { ok: true, balance: "1.00000000" };
        },
      } as never,
      input,
      { sleep: async () => undefined },
    );
    expect(res.ok).toBe(true);
    expect(new Set(seen).size).toBe(1);
    expect(seen[0]).toBe("instant-payout:bet-1");
  });
});
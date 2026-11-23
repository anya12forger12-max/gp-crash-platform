import { describe, it, expect } from "vitest";
import type { BetRow, BlackjackHandRow } from "../src/repo.js";
import { findReplayBet, findReplayBlackjackHand } from "../src/app.js";

/**
 * The replay lookup a duplicate request depends on, proven against a repository that
 * makes the winner look slow on purpose.
 *
 * Why the delay is real rather than theoretical: the wallet conflict that marks the
 * loser of a double-tap is raised when the winner's wallet movement commits, and that
 * happens *before* the winner inserts its bet row. A single lookup at that instant is a
 * race the loser usually loses, and losing it produced `409 IDEMPOTENCY_CONFLICT` with
 * no bet id -- so the client was told the bet failed while the stake was in fact held.
 * A player who believes that will bet again, and the second bet really will take the
 * money twice.
 *
 * These cases use an injected `sleep`, so the whole file runs instantly and the number
 * of attempts is asserted rather than waited out.
 */
function bet(id: string): BetRow {
  return { id } as BetRow;
}

describe("the replay lookup waits for a slow winner", () => {
  it("returns the bet as soon as it appears", async () => {
    let calls = 0;
    const found = await findReplayBet(
      {
        async findBetByIdempotencyKey() {
          calls++;
          return calls >= 1 ? bet("b-1") : null;
        },
      },
      "key-1",
      "user-1",
      { sleep: async () => undefined },
    );
    expect(found?.id).toBe("b-1");
    expect(calls).toBe(1);
  });

  it("keeps waiting while the winner has paid but not yet written its bet", async () => {
    let calls = 0;
    const found = await findReplayBet(
      {
        async findBetByIdempotencyKey() {
          calls++;
          // the winner's debit is committed, its insert is still in flight
          return calls >= 4 ? bet("b-slow") : null;
        },
      },
      "key-2",
      "user-1",
      { attempts: 20, delayMs: 25, sleep: async () => undefined },
    );
    expect(found?.id).toBe("b-slow");
    expect(calls).toBe(4);
  });

  it("still finds a winner that is slow, at the default window", async () => {
    /**
     * This is the case that was got wrong. The window was 20 x 25ms -- 500ms, a guess --
     * and the winner still owes three database round trips after its debit commits. Under
     * load that exceeds half a second, the loser gave up, and it answered a conflict with
     * no bet id: the player was told their bet failed while their stake was held.
     *
     * Two consecutive clean runs did not disprove it. The flake came back a dozen runs
     * later, which is exactly what a too-tight window looks like.
     *
     * Asserted against the *defaults*, so tightening the window fails here rather than
     * in production. The winner here appears on the 40th poll -- 2s in at the default
     * 50ms interval -- which the previous configuration could not have reached.
     */
    let calls = 0;
    const found = await findReplayBet(
      {
        async findBetByIdempotencyKey() {
          calls++;
          return calls >= 40 ? bet("b-very-slow") : null;
        },
      },
      "key-slow-winner",
      "user-1",
      { sleep: async () => undefined },
    );
    expect(found?.id).toBe("b-very-slow");
  });

  it("gives up rather than inventing an answer, and reports it as absent", async () => {
    let calls = 0;
    const found = await findReplayBet(
      {
        async findBetByIdempotencyKey() {
          calls++;
          return null;
        },
      },
      "key-3",
      "user-1",
      { attempts: 5, sleep: async () => undefined },
    );
    // null is the honest answer: the caller then reports a conflict, which is
    // defensible, instead of a bet id that may belong to nothing
    expect(found).toBeNull();
    expect(calls).toBe(5);
  });

  it("survives a lookup that throws mid-race", async () => {
    let calls = 0;
    const found = await findReplayBet(
      {
        async findBetByIdempotencyKey() {
          calls++;
          if (calls === 1) throw new Error("connection reset");
          return bet("b-after-throw");
        },
      },
      "key-4",
      "user-1",
      { sleep: async () => undefined },
    );
    expect(found?.id).toBe("b-after-throw");
  });
});

describe("blackjack replay lookup is owner-scoped", () => {
  const hand = (id: string): BlackjackHandRow => ({ id } as BlackjackHandRow);

  it("passes the caller's user id to the repository on every attempt", async () => {
    const seen: string[] = [];
    const found = await findReplayBlackjackHand(
      {
        async findBlackjackHandByIdempotencyKey(key, userId) {
          seen.push(userId);
          return userId === "user-2" ? hand("h-other") : null;
        },
      },
      "shared-key",
      "user-1",
      { attempts: 3, sleep: async () => undefined },
    );
    expect(found).toBeNull();
    expect(seen).toEqual(["user-1", "user-1", "user-1"]);
  });

  it("replays the hand only for the player who owns it", async () => {
    const found = await findReplayBlackjackHand(
      {
        async findBlackjackHandByIdempotencyKey(_key, userId) {
          return userId === "user-1" ? hand("h-mine") : null;
        },
      },
      "shared-key",
      "user-1",
      { sleep: async () => undefined },
    );
    expect(found?.id).toBe("h-mine");
  });

  it("never looks up a hand without an authenticated owner", async () => {
    let calls = 0;
    const found = await findReplayBlackjackHand(
      {
        async findBlackjackHandByIdempotencyKey() {
          calls++;
          return hand("h-any");
        },
      },
      "shared-key",
      "",
      { sleep: async () => undefined },
    );
    expect(found).toBeNull();
    expect(calls).toBe(0);
  });
});

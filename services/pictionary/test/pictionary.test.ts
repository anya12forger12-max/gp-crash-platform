import { describe, it, expect } from "vitest";
import {
  isRoundDrawer,
  pictionaryRoundView,
  canSubmitPictionaryGuess,
} from "../src/app.js";
import type { PictionaryRound } from "../src/db.js";

const drawer = "11111111-1111-4111-8111-111111111111";
const guesser = "22222222-2222-4222-8222-222222222222";

const round: PictionaryRound = {
  id: "33333333-3333-4333-8333-333333333333",
  session_id: "44444444-4444-4444-8444-444444444444",
  word: "secretword",
  drawer_id: drawer,
  status: "drawing",
  started_at: "2026-01-01T00:00:00.000Z",
  ended_at: null,
  winner_id: null,
};

describe("pictionary secret word", () => {
  it("is only returned to the server-recorded drawer", () => {
    expect(pictionaryRoundView(round, drawer).word).toBe("secretword");
    const guesserView = pictionaryRoundView(round, guesser);
    expect(guesserView).not.toHaveProperty("word");
    expect(JSON.stringify(guesserView)).not.toContain("secretword");
    expect(pictionaryRoundView(round, guesser, true).word).toBe("secretword");
  });

  it("does not let a client claim the drawer identity", () => {
    expect(isRoundDrawer(round, drawer)).toBe(true);
    expect(isRoundDrawer(round, guesser)).toBe(false);
    expect(canSubmitPictionaryGuess(round, drawer)).toBe(false);
    expect(canSubmitPictionaryGuess(round, guesser)).toBe(true);
  });
});

import { describe, it, expect } from "vitest";
import {
  redactCodenamesGame,
  canReadCodenamesGame,
  canSetCodenamesStatus,
  canSubmitCodenamesClue,
} from "../src/app.js";
import type { CodenamesGame } from "../src/db.js";

const host = "33333333-3333-4333-8333-333333333333";
const guesser = "44444444-4444-4444-8444-444444444444";

const game: CodenamesGame = {
  id: "11111111-1111-4111-8111-111111111111",
  session_id: "22222222-2222-4222-8222-222222222222",
  host_id: host,
  red_team_words: ["apple", "plum"],
  blue_team_words: ["ocean", "sky"],
  neutral_words: ["cloud"],
  assassin_word: "poison",
  status: "active",
  current_team: "red",
  created_at: "2026-01-01T00:00:00.000Z",
  ended_at: null,
};

describe("codenames hidden state", () => {
  it("never gives a guesser the assassin or the team assignments", () => {
    const view = redactCodenamesGame(game, "guesser", false);
    expect(view).not.toHaveProperty("assassin_word");
    expect(view).not.toHaveProperty("red_team_words");
    expect(view).not.toHaveProperty("blue_team_words");
    expect(view).not.toHaveProperty("neutral_words");
    expect(view.board).toEqual(["apple", "cloud", "ocean", "plum", "sky"]);
    expect(JSON.stringify(view)).not.toContain("poison");
  });

  it("gives the spymaster and an admin the full layout", () => {
    for (const view of [
      redactCodenamesGame(game, "spymaster", false),
      redactCodenamesGame(game, "guesser", true),
    ]) {
      expect(view.assassin_word).toBe("poison");
      expect(view.red_team_words).toEqual(["apple", "plum"]);
      expect(view.blue_team_words).toEqual(["ocean", "sky"]);
    }
  });
});

describe("codenames access checks", () => {
  it("requires a server-seated role (or admin) to read state", () => {
    expect(canReadCodenamesGame(null, false)).toBe(false);
    expect(canReadCodenamesGame("guesser", false)).toBe(true);
    expect(canReadCodenamesGame(null, true)).toBe(true);
  });

  it("allows only the owner or an admin to change status", () => {
    expect(canSetCodenamesStatus(game, host, false)).toBe(true);
    expect(canSetCodenamesStatus(game, guesser, false)).toBe(false);
    expect(canSetCodenamesStatus(game, guesser, true)).toBe(true);
  });

  it("allows only a spymaster (or admin/owner) to post a clue", () => {
    expect(canSubmitCodenamesClue(game, "guesser", false, guesser)).toBe(false);
    expect(canSubmitCodenamesClue(game, "spymaster", false, guesser)).toBe(true);
    expect(canSubmitCodenamesClue(game, null, false, host)).toBe(true);
    expect(canSubmitCodenamesClue(game, null, true, guesser)).toBe(true);
  });
});

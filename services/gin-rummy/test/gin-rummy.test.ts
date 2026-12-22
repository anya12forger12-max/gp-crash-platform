import { describe, it, expect } from "vitest";
import {
  ginRummyGameView,
  determineGinRummyWinner,
  canEndGinRummyGame,
} from "../src/app.js";
import type { GinRummyGame } from "../src/db.js";

const player1 = "11111111-1111-4111-8111-111111111111";
const player2 = "22222222-2222-4222-8222-222222222222";
const stranger = "33333333-3333-4333-8333-333333333333";

const game: GinRummyGame = {
  id: "44444444-4444-4444-8444-444444444444",
  session_id: "55555555-5555-4555-8555-555555555555",
  player1_id: player1,
  player2_id: player2,
  player1_hand: [1, 2, 3],
  player2_hand: [40, 41, 9999, 43],
  discard_pile: [7],
  stock_pile: [8, 9, 10],
  status: "active",
  current_turn: player2,
  winner_id: null,
  created_at: "2026-01-01T00:00:00.000Z",
  ended_at: null,
};

describe("gin-rummy hidden state", () => {
  it("returns only the caller's hand and never the opponent's cards", () => {
    const first = ginRummyGameView(game, player1);
    expect(first?.hand).toEqual([1, 2, 3]);
    expect(first).not.toHaveProperty("player1_hand");
    expect(first).not.toHaveProperty("player2_hand");
    expect(first).not.toHaveProperty("stock_pile");
    expect(first?.opponent_hand_count).toBe(4);
    expect(JSON.stringify(first)).not.toContain("9999");

    const second = ginRummyGameView(game, player2);
    expect(second?.hand).toEqual([40, 41, 9999, 43]);
    expect(second?.opponent_hand_count).toBe(3);
    expect(second).not.toHaveProperty("player1_hand");
    expect(second).not.toHaveProperty("player2_hand");
  });

  it("refuses state to a non-player", () => {
    expect(ginRummyGameView(game, stranger)).toBeNull();
  });
});

describe("gin-rummy authoritative winner", () => {
  it("derives the winner from server state, not a client field", () => {
    expect(determineGinRummyWinner(game)).toBe(player2);
    expect(determineGinRummyWinner({ ...game, current_turn: player1 })).toBe(player1);
  });

  it("does not invent a winner before the second player seats or after an ended game", () => {
    expect(determineGinRummyWinner({ ...game, player2_id: null, current_turn: player1 })).toBeNull();
    expect(determineGinRummyWinner({ ...game, status: "ended", winner_id: player1 })).toBe(player1);
  });

  it("lets only the two players (or an admin) end a game", () => {
    expect(canEndGinRummyGame(game, player1, false)).toBe(true);
    expect(canEndGinRummyGame(game, player2, false)).toBe(true);
    expect(canEndGinRummyGame(game, stranger, false)).toBe(false);
    expect(canEndGinRummyGame(game, stranger, true)).toBe(true);
  });
});

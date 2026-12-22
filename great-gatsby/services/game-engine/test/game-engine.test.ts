import { describe, it, expect } from "vitest";
import { canEndSession, canReadSession, isAdminViewer } from "../src/app.js";
import type { GameSession, SessionPlayer } from "../src/db.js";

const host = "33333333-3333-4333-8333-333333333333";
const player = "44444444-4444-4444-8444-444444444444";

const session: GameSession = {
  id: "11111111-1111-4111-8111-111111111111",
  game_type: "pictionary",
  status: "waiting",
  host_id: host,
  created_at: "2026-01-01T00:00:00.000Z",
  ended_at: null,
};

const players: SessionPlayer[] = [
  { id: "55555555-5555-4555-8555-555555555555", session_id: session.id, user_id: host, joined_at: session.created_at },
];

describe("game session authority", () => {
  it("allows only the host or an admin to end a session", () => {
    expect(canEndSession(session, host, false)).toBe(true);
    expect(canEndSession(session, player, false)).toBe(false);
    expect(canEndSession(session, player, true)).toBe(true);
  });

  it("allows only a seated player or an admin to read session state", () => {
    expect(canReadSession(players, host, false)).toBe(true);
    expect(canReadSession(players, player, false)).toBe(false);
    expect(canReadSession(players, player, true)).toBe(true);
  });

  it("recognises only documented admin roles", () => {
    expect(isAdminViewer("superadmin")).toBe(true);
    expect(isAdminViewer("risk")).toBe(true);
    expect(isAdminViewer("player")).toBe(false);
    expect(isAdminViewer(undefined)).toBe(false);
  });
});

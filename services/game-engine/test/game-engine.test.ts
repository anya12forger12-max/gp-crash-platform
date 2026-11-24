import { describe, it, expect } from "vitest";
import { canEndSession, isAdminViewer } from "../src/app.js";
import type { GameSession } from "../src/db.js";

const host = "11111111-1111-4111-8111-111111111111";
const player = "22222222-2222-4222-8222-222222222222";

const session: GameSession = {
  id: "33333333-3333-4333-8333-333333333333",
  game_type: "codenames",
  status: "active",
  host_id: host,
  created_at: "2026-01-01T00:00:00.000Z",
  ended_at: null,
};

describe("game session ownership", () => {
  it("lets only the stored host end the session", () => {
    expect(canEndSession(session, host, false)).toBe(true);
    expect(canEndSession(session, player, false)).toBe(false);
  });

  it("lets an admin end a session they do not own", () => {
    expect(canEndSession(session, player, true)).toBe(true);
  });

  it("recognises admin roles only from verified role claims", () => {
    expect(isAdminViewer("superadmin")).toBe(true);
    expect(isAdminViewer("risk")).toBe(true);
    expect(isAdminViewer("player")).toBe(false);
    expect(isAdminViewer(undefined)).toBe(false);
  });
});

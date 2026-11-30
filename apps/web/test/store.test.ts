import { describe, it, expect } from "vitest";
import { configureStore } from "@reduxjs/toolkit";
import {
  rootReducer,
  sessionReducer,
  sessionEstablished,
  balanceUpdated,
  roundSnapshot,
  roundRestored,
  roundTick,
  roundCrashed,
  connectivityChanged,
  sessionCleared,
} from "../src/app/store.js";

const user = { id: "u1", username: "alice", role: "player" };

/** A fresh store slice, then a signed-in session on top. */
function authed() {
  const fresh = sessionReducer(undefined, { type: "@@init" });
  return sessionReducer(fresh, sessionEstablished({ user, accessToken: "t", refreshToken: "r" }));
}

describe("session slice", () => {
  it("starts idle (so the splash can run the OTA check) with a zero balance", () => {
    const s = sessionReducer(undefined, { type: "@@init" });
    // "idle" is deliberately not "anonymous": the router shows the splash and
    // only redirects to /login once a session check has actually resolved
    expect(s.status).toBe("idle");
    expect(s.balance).toBe("0");
    expect(s.accessToken).toBeNull();
  });

  it("stores the session and clears it on logout", () => {
    const inSession = authed();
    expect(inSession.status).toBe("authenticated");
    expect(inSession.user?.username).toBe("alice");
    expect(inSession.accessToken).toBe("t");

    const out = sessionReducer(inSession, sessionCleared());
    expect(out.status).toBe("anonymous");
    expect(out.user).toBeNull();
    expect(out.accessToken).toBeNull();
  });

  it("clears chat, feed and notifications at the root so a new user inherits nothing", () => {
    const store = configureStore({ reducer: rootReducer });
    store.dispatch(sessionEstablished({ user, accessToken: "t", refreshToken: "r" }));
    store.dispatch(balanceUpdated("999"));
    store.dispatch({ type: "feed/ownBet", payload: { betId: "b1", amount: "5", balance: "90", at: 1 } });
    store.dispatch({ type: "chat/message", payload: { id: "c1", username: "alice", text: "hi", at: 1 } });
    store.dispatch({ type: "notification/added", payload: {
      id: "n1", type: "system", title: "old", body: "old user", at: 1, read: false,
    } });

    store.dispatch(sessionCleared());

    const s = store.getState();
    expect(s.session.balance).toBe("0");
    expect(s.session.recentRounds).toEqual([]);
    expect(s.feed.mine).toEqual([]);
    expect(s.chat.messages).toEqual([]);
    expect(s.notification.items).toEqual([]);
    expect(s.notification.unreadCount).toBe(0);
  });

  it("keeps the balance as a decimal string, never a float", () => {
    const s = sessionReducer(authed(), balanceUpdated("100.50000000"));
    expect(s.balance).toBe("100.50000000");
    expect(typeof s.balance).toBe("string");
  });

  it("tracks connectivity for the offline banner", () => {
    const s = sessionReducer(authed(), connectivityChanged(false));
    expect(s.online).toBe(false);
  });
});

describe("crash round lifecycle", () => {
  it("accepts a snapshot and applies the multiplier on tick", () => {
    let s = sessionReducer(authed(), roundSnapshot({ roundId: "r1", status: "running", startedAt: 1000 }));
    expect(s.crash.status).toBe("running");

    s = sessionReducer(s, roundTick({ roundId: "r1", multiplier: 1.85, startedAt: 1000 }));
    expect(s.crash.multiplier).toBe(1.85);
    expect(s.crash.status).toBe("running");
  });

  it("IGNORES a tick from a round we are no longer showing", () => {
    // the socket can deliver a late tick after the round advanced; showing it
    // would make the curve jump backwards to a dead round
    let s = sessionReducer(authed(), roundSnapshot({ roundId: "r2", status: "running", startedAt: 2000 }));
    s = sessionReducer(s, roundTick({ roundId: "r1", multiplier: 9.99, startedAt: 1000 }));
    expect(s.crash.roundId).toBe("r2");
    expect(s.crash.multiplier).not.toBe(9.99);
  });

  it("ignores a crash event for a stale round", () => {
    let s = sessionReducer(authed(), roundSnapshot({ roundId: "r2", status: "running", startedAt: 2000 }));
    s = sessionReducer(s, roundCrashed({ roundId: "r1", crashPoint: 5 }));
    expect(s.crash.status).toBe("running");
    expect(s.crash.crashPoint).toBeUndefined();
  });

  it("freezes the displayed multiplier at the crash point", () => {
    let s = sessionReducer(authed(), roundSnapshot({ roundId: "r1", status: "running", startedAt: 1000, serverSeedHash: "published-hash" }));
    s = sessionReducer(s, roundCrashed({ roundId: "r1", crashPoint: 2.47 }));
    expect(s.crash.status).toBe("crashed");
    // the client must never render a value above the server's crash point
    expect(s.crash.multiplier).toBe(2.47);
    expect(s.recentCrashPoints[0]).toBe(2.47);
    // the chip must carry the commitment published *before* the reveal, or the
    // verifier would be checking a hash derived from the seed itself
    expect(s.recentRounds[0]).toMatchObject({ roundId: "r1", crashPoint: 2.47, serverSeedHash: "published-hash" });
  });

  it("replaces, rather than merges, everything held from the old socket", () => {
    let s = sessionReducer(authed(), roundSnapshot({ roundId: "stale", status: "crashed", crashPoint: 9.99 }));
    s = sessionReducer(s, roundRestored({
      roundId: "fresh",
      status: "settled",
      startedAt: "2026-11-27T10:00:00.000Z",
      crashPoint: 1.8,
      balance: "42.5",
      recentHistory: [
        { roundId: "r1", status: "settled", crashPoint: 1.8, serverSeedHash: "hash-1" },
        { roundId: "r2", status: "waiting", serverSeedHash: "hash-2" },
      ],
    }));
    expect(s.crash.roundId).toBe("fresh");
    expect(s.crash.status).toBe("crashed");
    expect(s.crash.startedAt).toBe(Date.parse("2026-11-27T10:00:00.000Z"));
    expect(s.balance).toBe("42.5");
    expect(s.recentRounds).toHaveLength(1);
    expect(s.recentRounds[0]).toMatchObject({ roundId: "r1", crashPoint: 1.8 });
    expect(s.recentCrashPoints).toEqual([1.8]);
  });

  it("keeps at most 20 recent crash points", () => {
    let s = authed();
    s = sessionReducer(s, roundSnapshot({ roundId: "r0", status: "running" }));
    for (let i = 1; i <= 25; i++) {
      s = sessionReducer(s, roundSnapshot({ roundId: `r${i}`, status: "running" }));
      s = sessionReducer(s, roundCrashed({ roundId: `r${i}`, crashPoint: 1 + i * 0.1 }));
    }
    expect(s.recentCrashPoints).toHaveLength(20);
    // newest first
    expect(s.recentCrashPoints[0]).toBeCloseTo(3.5, 5);
  });
});

describe("referral capture (deep link -> registration)", () => {
  // mirrors apps/web/src/features/referral/referral-capture.ts without needing a
  // DOM: the URL parsing rules are the part that can silently break
  const clean = (raw: string | null | undefined): string | null => {
    if (!raw) return null;
    const code = raw.trim().toUpperCase();
    return /^[A-Z0-9]{4,16}$/.test(code) ? code : null;
  };
  const fromUrl = (raw: string | null | undefined): string | null => {
    if (!raw) return null;
    const m = raw.match(/\/(?:r\/|referral\/)([A-Za-z0-9_-]{2,32})/);
    return m ? clean(m[1]) : null;
  };

  it("reads the code from every scheme the landing page can emit", () => {
    expect(fromUrl("app://r/AB3K9XYZ")).toBe("AB3K9XYZ");
    expect(fromUrl("gpcrash://referral/AB3K9XYZ")).toBe("AB3K9XYZ");
    expect(fromUrl("https://app.example.com/r/AB3K9XYZ")).toBe("AB3K9XYZ");
  });

  it("returns null for a url with no code", () => {
    expect(fromUrl("app://r/")).toBeNull();
    expect(fromUrl("https://app.example.com/")).toBeNull();
    expect(fromUrl(null)).toBeNull();
  });

  it("rejects codes outside the allowed alphabet/length", () => {
    expect(clean("AB3K9XYZ")).toBe("AB3K9XYZ");
    expect(clean("ab3k9xyz")).toBe("AB3K9XYZ");
    expect(clean("AB")).toBeNull();          // too short
    expect(clean("HAS SPACE")).toBeNull();
    expect(clean("X".repeat(17))).toBeNull(); // too long
  });
});

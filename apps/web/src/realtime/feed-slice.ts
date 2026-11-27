import { createSlice, type PayloadAction } from "@reduxjs/toolkit";

/**
 * Live bet feed for the crash screen's All Bets / Live Wins / My Bets tabs.
 *
 * Kept separate from the session slice: the feed is high-frequency and always
 * discarded on a new round, so mixing it into session state would re-render the
 * whole auth surface on every tick.
 */

export interface FeedEntry {
  username: string;
  amount: string;
  multiplier?: string;
  payout?: string;
  game: string;
  at: number;
}

export interface OwnBet {
  betId: string;
  amount: string;
  balance: string;
  at: number;
  roundId?: string;
  status?: string;
}

interface FeedState {
  status: "idle" | "connected" | "disconnected";
  /** newest first, capped so a long round cannot grow without bound */
  all: FeedEntry[];
  wins: FeedEntry[];
  mine: OwnBet[];
  lastRejection: string | null;
}

const MAX_ENTRIES = 200;

const initialState: FeedState = {
  status: "idle",
  all: [],
  wins: [],
  mine: [],
  lastRejection: null,
};

const cap = <T>(rows: T[]): T[] => (rows.length > MAX_ENTRIES ? rows.slice(0, MAX_ENTRIES) : rows);

const slice = createSlice({
  name: "feed",
  initialState,
  reducers: {
    connected(state) {
      state.status = "connected";
      // a fresh connection clears a stale rejection from the previous session
      state.lastRejection = null;
    },
    disconnected(state) {
      state.status = "disconnected";
    },
    /** full backfill sent on connect, newest first from the server */
    replaced(state, action: PayloadAction<FeedEntry[]>) {
      const rows = [...action.payload].sort((a, b) => b.at - a.at);
      state.all = cap(rows);
      // live wins are derived from the same backfill so the tab is not empty on
      // a join that lands mid-round
      state.wins = cap(rows.filter((r) => Number(r.payout ?? 0) > 0));
    },
    /** a new round starts: nothing from the previous one should linger */
    cleared(state) {
      state.all = [];
      state.wins = [];
      state.mine = [];
    },
    entry(state, action: PayloadAction<{ entry: FeedEntry; own?: boolean }>) {
      state.all = cap([action.payload.entry, ...state.all]);
    },
    win(state, action: PayloadAction<FeedEntry>) {
      state.wins = cap([action.payload, ...state.wins]);
    },
    ownBet(state, action: PayloadAction<{ betId: string; amount: string; balance: string }>) {
      state.mine = cap([
        { betId: action.payload.betId, amount: action.payload.amount, balance: action.payload.balance, at: Date.now() },
        ...state.mine,
      ]);
    },
    /** Authoritative full replacement after connect/reconnect. */
    mineReplaced(state, action: PayloadAction<OwnBet[]>) {
      state.mine = cap(action.payload);
    },
    cashedOut(state, action: PayloadAction<{ betId: string }>) {
      state.mine = state.mine.filter((b) => b.betId !== action.payload.betId);
    },
    rejected(state, action: PayloadAction<{ reason: string }>) {
      state.lastRejection = action.payload.reason;
    },
    rejectionCleared(state) {
      state.lastRejection = null;
    },
  },
});

export const {
  connected,
  disconnected,
  replaced,
  cleared,
  entry,
  win,
  ownBet,
  mineReplaced,
  cashedOut,
  rejected,
  rejectionCleared,
} = slice.actions;

export const feedReducer = slice.reducer;
export type { FeedState };

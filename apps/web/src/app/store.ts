import { combineReducers, configureStore, createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { feedReducer } from "../realtime/feed-slice.js";
import { chatReducer } from "../realtime/chat-slice.js";
import notificationSlice, {
  added as notificationAdded,
  read as notificationRead,
  readAll as notificationReadAll,
  cleared as notificationCleared,
  replaced as notificationReplaced,
  typeToggled as notificationTypeToggled,
  type AppNotification,
  type NotificationState,
  type NotificationType,
} from "../realtime/notification-slice.js";

/**
 * Session + wallet + connection state (06_FRONTEND.md Part 2). Tokens live in
 * memory here; the spec also wants them in Capacitor Preferences, which the
 * native bridge handles when running inside the APK.
 */
export interface User {
  id: string;
  username: string;
  email?: string;
  phone?: string;
  role: string;
  vipTier?: string;
  createdAt?: string;
}

export interface CrashRound {
  roundId: string;
  status: "waiting" | "running" | "crashed";
  /** epoch ms when the round went live, per the server */
  startedAt: number | null;
  /** seconds until the next round when waiting */
  nextRoundIn?: number;
  crashPoint?: number;
  serverSeedHash?: string;
  multiplier: number;
}

/** A settled round as shown in the recent-round strip. */
export interface RecentRound {
  roundId: string;
  crashPoint: number;
  /** the commitment published before betting closed, never derived from the seed */
  serverSeedHash?: string;
}

/** Normalised reconnect payload; the socket converts wire strings to numbers. */
export interface RoundRestorePayload {
  roundId: string | null;
  status: "idle" | "waiting" | "running" | "crashed" | "settled";
  serverSeedHash?: string;
  startsAt?: string;
  startedAt?: string;
  multiplier?: number;
  crashPoint?: number;
  balance?: string;
  recentHistory?: Array<{
    roundId: string;
    status: string;
    crashPoint?: number;
    serverSeedHash?: string;
    endedAt?: string;
  }>;
}

interface AuthState {
  status: "idle" | "loading" | "authenticated" | "anonymous";
  user: User | null;
  accessToken: string | null;
  refreshToken: string | null;
  balance: string;
  currency: string;
  vipTier: string;
  online: boolean;
  theme: "dark" | "light" | "system" | "aviator" | "cyberpunk";
  crash: CrashRound;
  recentCrashPoints: number[];
  /** Same rounds as recentCrashPoints, with the ids needed to open a detail sheet. */
  recentRounds: RecentRound[];
  lastError: string | null;
}

/** Theme key shared with the pre-paint bootstrap in index.html. */
const THEME_KEY = "gp.theme";

/**
 * Session key: the token pair survives a reload.
 *
 * 06_FRONTEND.md:77 keeps auth "tokens (in memory + Capacitor Preferences)",
 * and :125 has the splash "check stored token → Home or Login". The pair was
 * held only in the Redux store, which is memory: a refresh -- or opening the
 * app again -- dropped the session and bounced a signed-in player to /login,
 * so the splash's stored-token branch could never be taken on the web.
 *
 * `localStorage` is the web form of that storage (06_FRONTEND.md:227 maps the
 * Capacitor Preferences plugin to localStorage). Only the pair is written; the
 * user object is re-fetched through `/v1/auth/me`, so nothing but tokens --
 * the thing the server can re-validate -- outlives the page.
 */
const TOKENS_KEY = "gp.auth";

interface StoredTokens {
  accessToken: string;
  refreshToken: string | null;
}

function readStoredTokens(): StoredTokens | null {
  // guard: this module is also imported by node-env tests
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(TOKENS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredTokens>;
    // a token that is not a non-empty string is not a token; treat it as absent
    return typeof parsed.accessToken === "string" && parsed.accessToken.length > 0
      ? { accessToken: parsed.accessToken, refreshToken: typeof parsed.refreshToken === "string" ? parsed.refreshToken : null }
      : null;
  } catch {
    // corrupt or unreadable storage must not stop the app booting
    return null;
  }
}

function persistTokens(tokens: StoredTokens): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(TOKENS_KEY, JSON.stringify(tokens));
  } catch {
    // private-mode / quota: the in-memory value still works for this session
  }
}

function clearStoredTokens(): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(TOKENS_KEY);
  } catch {
    // nothing to recover from: the session is being dropped anyway
  }
}

type ThemeChoice = AuthState["theme"];

function readStoredTheme(): ThemeChoice {
  // Keep the store in step with index.html's pre-paint bootstrap: a fresh
  // install resolves to cyberpunk in both, so hydration never flashes dark.
  if (typeof localStorage === "undefined") return "cyberpunk";
  const raw = localStorage.getItem(THEME_KEY);
  return raw === "light" || raw === "system" || raw === "dark" || raw === "aviator" || raw === "cyberpunk" ? raw : "cyberpunk";
}

function persistTheme(theme: ThemeChoice): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // private-mode / quota: the in-memory value still works for this session
  }
}

/** Restored once at module load, so the splash's first render can already see it. */
const storedTokens = readStoredTokens();

const initialState: AuthState = {
  status: "idle",
  user: null,
  accessToken: storedTokens?.accessToken ?? null,
  refreshToken: storedTokens?.refreshToken ?? null,
  balance: "0",
  currency: "₹",
  vipTier: "Bronze",
  online: typeof navigator === "undefined" ? true : navigator.onLine,
  theme: readStoredTheme(),
  crash: { roundId: "", status: "waiting", startedAt: null, multiplier: 1 },
  recentCrashPoints: [],
  recentRounds: [],
  lastError: null,
};

const slice = createSlice({
  name: "session",
  initialState,
  reducers: {
    sessionLoading(state) {
      state.status = "loading";
    },
    sessionEstablished(
      state,
      action: PayloadAction<{ user: User; accessToken: string; refreshToken?: string }>,
    ) {
      state.status = "authenticated";
      state.user = action.payload.user;
      state.accessToken = action.payload.accessToken;
      state.refreshToken = action.payload.refreshToken ?? null;
      state.lastError = null;
      persistTokens({
        accessToken: action.payload.accessToken,
        refreshToken: action.payload.refreshToken ?? null,
      });
    },
    /**
     * The splash re-hydrated the stored token pair and only has to fill in the
     * user from `/v1/auth/me`. It must not re-dispatch sessionEstablished here:
     * a 401 on that `me()` call can silently refresh the pair inside the api
     * client, and replaying the old token from the splash's closure would put
     * the expired one back into the store (and into localStorage).
     */
    sessionRestored(state, action: PayloadAction<{ user: User }>) {
      state.status = "authenticated";
      state.user = action.payload.user;
      state.lastError = null;
    },
    /**
     * Silent refresh by the api client. Rotates both tokens and persists them;
     * the authenticated user and all other session state stay untouched.
     */
    tokensRefreshed(state, action: PayloadAction<{ accessToken: string; refreshToken: string | null }>) {
      state.accessToken = action.payload.accessToken;
      state.refreshToken = action.payload.refreshToken;
      persistTokens(action.payload);
    },
    sessionCleared(state) {
      state.status = "anonymous";
      state.user = null;
      state.accessToken = null;
      state.refreshToken = null;
      // A new user must not inherit the previous user's money, bets or history.
      // Theme and connectivity are device state, not session state, so they stay.
      state.balance = "0";
      state.vipTier = "Bronze";
      state.crash = { roundId: "", status: "waiting", startedAt: null, multiplier: 1 };
      state.recentCrashPoints = [];
      state.recentRounds = [];
      state.lastError = null;
      // including the stored copy: a 401 through onUnauthorized lands here too,
      // and a revoked token left on disk would be replayed on the next boot
      clearStoredTokens();
    },
    balanceUpdated(state, action: PayloadAction<string>) {
      state.balance = action.payload;
    },
    vipTierUpdated(state, action: PayloadAction<string>) {
      state.vipTier = action.payload;
    },
    connectivityChanged(state, action: PayloadAction<boolean>) {
      state.online = action.payload;
    },
    themeChanged(state, action: PayloadAction<AuthState["theme"]>) {
      state.theme = action.payload;
      // index.html reads this key before first paint to avoid a theme flash
      persistTheme(action.payload);
    },
    roundSnapshot(state, action: PayloadAction<Partial<CrashRound>>) {
      state.crash = { ...state.crash, ...action.payload };
    },
    /**
     * Full authoritative replace on connect/reconnect. Unlike roundSnapshot,
     * this must not merge with a round held from before the socket dropped: a
     * stale crash point or open bet would survive into the new round.
     */
    roundRestored(state, action: PayloadAction<RoundRestorePayload>) {
      const p = action.payload;
      if (!p.roundId || p.status === "idle") {
        state.crash = { roundId: "", status: "waiting", startedAt: null, multiplier: 1 };
      } else {
        state.crash = {
          roundId: p.roundId,
          // The renderer knows waiting/running/crashed; settled is a crashed
          // round whose bets have all been paid.
          status: p.status === "settled" ? "crashed" : p.status,
          startedAt: p.startedAt ? Date.parse(p.startedAt) : null,
          multiplier: p.multiplier ?? 1,
          crashPoint: p.crashPoint,
          serverSeedHash: p.serverSeedHash,
        };
      }
      if (typeof p.balance === "string") state.balance = p.balance;
      if (p.recentHistory) {
        const history: RecentRound[] = [];
        for (const r of p.recentHistory) {
          if (typeof r.crashPoint === "number") {
            history.push({ roundId: r.roundId, crashPoint: r.crashPoint, serverSeedHash: r.serverSeedHash });
          }
          if (history.length >= 20) break;
        }
        state.recentRounds = history;
        state.recentCrashPoints = history.map((r) => r.crashPoint);
      }
    },
    roundTick(
      state,
      // startedAt is optional because the wire format for a tick carries no start
      // time: `round:tick` is {roundId, multiplier, elapsedMs}. Spreading an
      // absent startedAt would otherwise clobber the authoritative start time
      // that `round:start` set, breaking the canvas elapsed-time calculation.
      action: PayloadAction<{ roundId: string; multiplier: number; startedAt?: number }>,
    ) {
      // ignore a tick from a round we are no longer showing
      if (state.crash.roundId && action.payload.roundId !== state.crash.roundId) return;
      const { roundId: _roundId, ...rest } = action.payload;
      state.crash = { ...state.crash, status: "running", ...rest };
    },
    roundCrashed(state, action: PayloadAction<{ roundId: string; crashPoint: number }>) {
      if (state.crash.roundId && action.payload.roundId !== state.crash.roundId) return;
      state.crash = {
        ...state.crash,
        status: "crashed",
        crashPoint: action.payload.crashPoint,
        multiplier: action.payload.crashPoint,
      };
      state.recentCrashPoints = [action.payload.crashPoint, ...state.recentCrashPoints].slice(0, 20);
      // Keep the published hash that was live during the betting window. It is the
      // only commitment a player can honestly check against the revealed seed.
      const entry: RecentRound = {
        roundId: action.payload.roundId,
        crashPoint: action.payload.crashPoint,
        serverSeedHash: state.crash.serverSeedHash,
      };
      state.recentRounds = [entry, ...state.recentRounds.filter((r) => r.roundId !== entry.roundId)].slice(0, 20);
    },
    errorRaised(state, action: PayloadAction<string | null>) {
      state.lastError = action.payload;
    },
  },
});

export const {
  sessionLoading,
  sessionEstablished,
  sessionRestored,
  tokensRefreshed,
  sessionCleared,
  balanceUpdated,
  vipTierUpdated,
  connectivityChanged,
  themeChanged,
  roundSnapshot,
  roundRestored,
  roundTick,
  roundCrashed,
  errorRaised,
} = slice.actions;

export const sessionReducer = slice.reducer;
export const notificationReducer = notificationSlice;
export type { AppNotification, NotificationState, NotificationType };
export {
  notificationAdded,
  notificationRead,
  notificationReadAll,
  notificationCleared,
  notificationReplaced,
  notificationTypeToggled,
};

const combinedReducer = combineReducers({
  session: sessionReducer,
  feed: feedReducer,
  chat: chatReducer,
  notification: notificationReducer,
});

/**
 * `sessionCleared` is a session-wide reset, not just an auth-slice action.
 *
 * Doing this at the root keeps every user-scoped slice in step without making
 * the high-frequency slices import the auth module (which would be circular).
 * The session slice handles the action first; the other slices are rebuilt from
 * their initial state so a second account cannot inherit chat, notifications,
 * live bets or a stale balance from the previous one.
 */
export function rootReducer(
  state: ReturnType<typeof combinedReducer> | undefined,
  action: Parameters<typeof combinedReducer>[1],
): ReturnType<typeof combinedReducer> {
  const next = combinedReducer(state, action);
  if (action.type !== sessionCleared.type) return next;
  return {
    ...next,
    feed: feedReducer(undefined, action),
    chat: chatReducer(undefined, action),
    notification: notificationReducer(undefined, action),
  };
}

/** Single store. Kept here (not in a component) so tests can import state freely. */
export const store = configureStore({ reducer: rootReducer });

export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;

export default slice.reducer;

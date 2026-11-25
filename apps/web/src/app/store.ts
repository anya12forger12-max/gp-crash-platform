import { configureStore, createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { isNative, storageGet, storageRemove, storageSet } from "../lib/native-bridge.js";
import { feedReducer } from "../realtime/feed-slice.js";
import { chatReducer } from "../realtime/chat-slice.js";
import notificationSlice, {
  added as notificationAdded,
  read as notificationRead,
  readAll as notificationReadAll,
  cleared as notificationCleared,
  replaced as notificationReplaced,
  type AppNotification,
  type NotificationState,
} from "../realtime/notification-slice.js";

/**
 * Session + wallet + connection state (06_FRONTEND.md Part 2). Tokens live in
 * memory here. In the APK they are additionally kept in Capacitor Preferences
 * through the native bridge; on the web they are memory-only by design.
 */
export interface User {
  id: string;
  /** Real name from onboarding; older accounts may not have one. */
  fullName?: string | null;
  /** Set only after a signed verification link is redeemed. */
  emailVerifiedAt?: string | null;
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

interface AuthState {
  status: "idle" | "loading" | "authenticated" | "anonymous";
  user: User | null;
  accessToken: string | null;
  refreshToken: string | null;
  balance: string;
  currency: string;
  vipTier: string;
  online: boolean;
  theme: "dark" | "light" | "system" | "aviator";
  crash: CrashRound;
  recentCrashPoints: number[];
  lastError: string | null;
}

/** Theme key shared with the pre-paint bootstrap in index.html. */
const THEME_KEY = "gp.theme";

/**
 * Native-only token key.
 *
 * The APK keeps the token pair in Capacitor Preferences (Keychain/Keystore-backed)
 * so a signed-in player survives a cold start (06_FRONTEND.md:77, :125). The
 * browser has no equivalent protected store: `localStorage` (and even
 * `sessionStorage`) is readable by any script on the origin, so persisting a
 * 15-minute access token — let alone the 30-day refresh token — there turns any
 * XSS into a durable account takeover. On the web both tokens now live only in
 * this module's Redux store and disappear on reload. The user must sign in
 * again; that is the intended trade-off.
 *
 * Existing `gp.auth` values written by older builds are deleted on boot and on
 * every session transition, so upgrading a browser does not leave a stale copy.
 */
const TOKENS_KEY = "gp.auth";

interface StoredTokens {
  accessToken: string;
  refreshToken: string | null;
}

/** Remove the legacy WebView/browser copy wherever an old build may have put it. */
function clearLegacyBrowserTokens(): void {
  for (const name of ["localStorage", "sessionStorage"] as const) {
    try {
      globalThis[name]?.removeItem(TOKENS_KEY);
    } catch {
      // storage may be unavailable (private mode / opaque origin); in-memory
      // state remains authoritative
    }
  }
}
clearLegacyBrowserTokens();

/**
 * "Remember this device" only controls the native Keychain/Keystore copy.
 * Browser tokens stay memory-only regardless of the checkbox: localStorage is
 * script-readable and persisting a 30-day refresh token there would turn any
 * XSS into a durable account takeover. Defaulting to `true` preserves the
 * existing APK behaviour for callers that never set the preference.
 */
let rememberNativeSession = true;

export function setRememberNativeSession(remember: boolean): void {
  rememberNativeSession = remember;
}

function persistTokens(tokens: StoredTokens): void {
  // Native only. Fire-and-forget: the in-memory value is authoritative; Preferences
  // is just there for the next launch. Web tokens are deliberately never written.
  if (!isNative()) return;
  if (!rememberNativeSession) {
    clearStoredTokens();
    return;
  }
  void storageSet(TOKENS_KEY, JSON.stringify(tokens)).catch(() => {
    // a failed Preferences write must not break the session that is in memory
  });
  clearLegacyBrowserTokens();
}

function clearStoredTokens(): void {
  if (isNative()) void storageRemove(TOKENS_KEY).catch(() => undefined);
  clearLegacyBrowserTokens();
}

/**
 * Async rehydration for native Preferences only. On the web there is nothing
 * safe to rehydrate from, so this always returns null and the splash sends an
 * anonymous visitor to login after the version check.
 */
export async function hydrateStoredTokens(): Promise<StoredTokens | null> {
  if (!isNative()) return null;
  const raw = await storageGet(TOKENS_KEY);
  clearLegacyBrowserTokens();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredTokens>;
    if (typeof parsed.accessToken !== "string" || parsed.accessToken.length === 0) return null;
    return {
      accessToken: parsed.accessToken,
      refreshToken: typeof parsed.refreshToken === "string" ? parsed.refreshToken : null,
    };
  } catch {
    return null;
  }
}

type ThemeChoice = AuthState["theme"];

function readStoredTheme(): ThemeChoice {
  // guard: this module is also imported by node-env tests
  if (typeof localStorage === "undefined") return "dark";
  const raw = localStorage.getItem(THEME_KEY);
  return raw === "light" || raw === "system" || raw === "dark" || raw === "aviator" ? raw : "dark";
}

function persistTheme(theme: ThemeChoice): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // private-mode / quota: the in-memory value still works for this session
  }
}

const initialState: AuthState = {
  status: "idle",
  user: null,
  accessToken: null,
  refreshToken: null,
  balance: "0",
  currency: "₹",
  vipTier: "Bronze",
  online: typeof navigator === "undefined" ? true : navigator.onLine,
  theme: readStoredTheme(),
  crash: { roundId: "", status: "waiting", startedAt: null, multiplier: 1 },
  recentCrashPoints: [],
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
     * the expired one back into the store (and, on native, into Preferences).
     */
    sessionRestored(state, action: PayloadAction<{ user: User }>) {
      state.status = "authenticated";
      state.user = action.payload.user;
      state.lastError = null;
    },
    /** Async native-storage hydration from the splash; no user is known yet. */
    tokensHydrated(state, action: PayloadAction<StoredTokens>) {
      state.accessToken = action.payload.accessToken;
      state.refreshToken = action.payload.refreshToken;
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
  tokensHydrated,
  tokensRefreshed,
  sessionCleared,
  balanceUpdated,
  vipTierUpdated,
  connectivityChanged,
  themeChanged,
  roundSnapshot,
  roundTick,
  roundCrashed,
  errorRaised,
} = slice.actions;

export const sessionReducer = slice.reducer;
export const notificationReducer = notificationSlice;
export type { AppNotification, NotificationState };
export {
  notificationAdded,
  notificationRead,
  notificationReadAll,
  notificationCleared,
  notificationReplaced,
};

/** Single store. Kept here (not in a component) so tests can import state freely. */
export const store = configureStore({
  reducer: {
    session: sessionReducer,
    feed: feedReducer,
    chat: chatReducer,
    notification: notificationReducer,
  },
});

export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;

export default slice.reducer;

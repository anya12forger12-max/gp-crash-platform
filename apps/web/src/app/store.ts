import { configureStore, createSlice, type Middleware, type PayloadAction } from "@reduxjs/toolkit";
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
import {
  preferencesReducer,
  preferencesHydrated,
  parseStoredPreferences,
  type PreferencesState,
} from "./preferences-slice.js";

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

interface AuthState {
  status: "idle" | "loading" | "authenticated" | "anonymous";
  user: User | null;
  accessToken: string | null;
  refreshToken: string | null;
  balance: string;
  currency: string;
  vipTier: string;
  /** The stored legal consent no longer covers the current documents. */
  consentRequired: boolean;
  online: boolean;
  theme: "dark" | "light" | "system" | "aviator";
  crash: CrashRound;
  recentCrashPoints: number[];
  lastError: string | null;
  /** Safe, allowlisted reason shown once on Login after a forced sign-out. */
  revocationReason: string | null;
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
 * On native the pair goes to Capacitor Preferences (Keychain/Keystore-backed)
 * through the bridge; `localStorage` is only the browser fallback. Reading
 * native storage is asynchronous, so the splash calls `hydrateStoredTokens()`
 * before its `/v1/auth/me` check. Only the pair is written; the user object is
 * re-fetched through `/v1/auth/me`, so nothing but tokens -- the thing the
 * server can re-validate -- outlives the page.
 */
const TOKENS_KEY = "gp.auth";

interface StoredTokens {
  accessToken: string;
  refreshToken: string | null;
}

function readStoredTokens(): StoredTokens | null {
  // In an APK, never seed the store from the old WebView localStorage copy: it
  // survives upgrades and would keep a token in a location the native storage
  // migration is meant to remove.
  if (isNative() || typeof localStorage === "undefined") return null;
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
  // Fire-and-forget: the in-memory value is already authoritative, and storage
  // is only there for the next launch. On native this writes to Preferences.
  void storageSet(TOKENS_KEY, JSON.stringify(tokens));
  if (isNative() && typeof localStorage !== "undefined") {
    try { localStorage.removeItem(TOKENS_KEY); } catch { /* no-op */ }
  }
}

function clearStoredTokens(): void {
  void storageRemove(TOKENS_KEY);
}

/** Async rehydration for native storage; the browser path is a no-op duplicate read. */
export async function hydrateStoredTokens(): Promise<StoredTokens | null> {
  const raw = await storageGet(TOKENS_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredTokens>;
    if (typeof parsed.accessToken !== "string" || parsed.accessToken.length === 0) return null;
    const tokens: StoredTokens = {
      accessToken: parsed.accessToken,
      refreshToken: typeof parsed.refreshToken === "string" ? parsed.refreshToken : null,
    };
    if (isNative() && typeof localStorage !== "undefined") {
      try { localStorage.removeItem(TOKENS_KEY); } catch { /* no-op */ }
    }
    return tokens;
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

/** Restored once at module load, so the splash's first render can already see it. */
const storedTokens = readStoredTokens();

const initialState: AuthState = {
  status: "idle",
  user: null,
  accessToken: storedTokens?.accessToken ?? null,
  refreshToken: storedTokens?.refreshToken ?? null,
  balance: "0",
  // Play-money product: balances are credits, never a fiat currency.
  currency: "credits",
  vipTier: "Bronze",
  consentRequired: false,
  online: typeof navigator === "undefined" ? true : navigator.onLine,
  theme: readStoredTheme(),
  crash: { roundId: "", status: "waiting", startedAt: null, multiplier: 1 },
  recentCrashPoints: [],
  lastError: null,
  revocationReason: null,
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
      state.revocationReason = null;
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
    consentRequiredChanged(state, action: PayloadAction<boolean>) {
      state.consentRequired = action.payload;
    },
    sessionCleared(state) {
      state.status = "anonymous";
      state.user = null;
      state.consentRequired = false;
      state.accessToken = null;
      state.refreshToken = null;
      state.revocationReason = null;
      // including the stored copy: a 401 through onUnauthorized lands here too,
      // and a revoked token left on disk would be replayed on the next boot
      clearStoredTokens();
    },
    /** Forced sign-out that must explain itself on the next Login render. */
    sessionRevoked(state, action: PayloadAction<string>) {
      state.status = "anonymous";
      state.user = null;
      state.accessToken = null;
      state.refreshToken = null;
      state.revocationReason = action.payload;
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
  consentRequiredChanged,
  sessionRestored,
  tokensHydrated,
  tokensRefreshed,
  sessionCleared,
  sessionRevoked,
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
export { feedReducer, chatReducer, preferencesReducer };
export type { AppNotification, NotificationState };
export {
  notificationAdded,
  notificationRead,
  notificationReadAll,
  notificationCleared,
  notificationReplaced,
};
export {
  favoriteToggled,
  categoryMuteToggled,
  commandUsed,
  favoriteCategoryToggled,
  recommendationsToggled,
  preferencesReset,
  preferencesHydrated,
  NOTIFICATION_CATEGORIES,
  DISCOVERY_CATEGORIES,
} from "./preferences-slice.js";
export type { PreferencesState, NotificationCategory, DiscoveryCategory } from "./preferences-slice.js";

/**
 * Local persistence for player-owned state only.
 *
 * The high-frequency feed/chat slices are deliberately excluded: writing to
 * native storage on every socket tick would be wasteful and could rehydrate a
 * stale snapshot over a live round. Only real user choices (favorites,
 * notification preferences, recent commands) and notifications actually
 * received by this client are written.
 */
const PREFERENCES_KEY = "gp.preferences";
const NOTIFICATIONS_KEY = "gp.notifications";

function readStoredJson(key: string): string | null {
  if (typeof localStorage === "undefined") return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function parseStoredNotifications(raw: string | null): AppNotification[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((item): item is AppNotification =>
      Boolean(item) &&
      typeof item === "object" &&
      typeof (item as AppNotification).id === "string" &&
      typeof (item as AppNotification).type === "string" &&
      typeof (item as AppNotification).title === "string" &&
      typeof (item as AppNotification).body === "string" &&
      typeof (item as AppNotification).at === "number" &&
      typeof (item as AppNotification).read === "boolean",
    ).slice(0, 200);
  } catch {
    return null;
  }
}

/** Rehydrate browser state synchronously so the first render is already correct. */
const storedPreferences = parseStoredPreferences(readStoredJson(PREFERENCES_KEY));
const storedNotifications = parseStoredNotifications(readStoredJson(NOTIFICATIONS_KEY));

/** Async rehydration for the APK, where Capacitor Preferences is authoritative. */
export async function hydrateClientState(): Promise<void> {
  const [prefsRaw, notesRaw] = await Promise.all([
    storageGet(PREFERENCES_KEY),
    storageGet(NOTIFICATIONS_KEY),
  ]);
  const prefs = parseStoredPreferences(prefsRaw);
  if (prefs) store.dispatch(preferencesHydrated(prefs));
  const notes = parseStoredNotifications(notesRaw);
  if (notes) store.dispatch(notificationReplaced(notes));
}

/** State shape the persistence middleware needs, declared before the store. */
interface PersistedSlices {
  preferences: PreferencesState;
  notification: NotificationState;
}

/** Persist only after the slices we own actually changed. */
const persistLocalState: Middleware = (api) => (next) => (action) => {
  const result = next(action);
  const type = typeof action === "object" && action !== null && "type" in action
    ? String((action as { type: unknown }).type)
    : "";
  const state = api.getState() as PersistedSlices;
  if (type.startsWith("preferences/")) {
    const prefs = state.preferences;
    void storageSet(PREFERENCES_KEY, JSON.stringify(prefs));
    if (typeof localStorage !== "undefined") {
      try { localStorage.setItem(PREFERENCES_KEY, JSON.stringify(prefs)); } catch { /* private mode */ }
    }
  }
  if (type.startsWith("notification/")) {
    const notes = state.notification.items;
    void storageSet(NOTIFICATIONS_KEY, JSON.stringify(notes));
    if (typeof localStorage !== "undefined") {
      try { localStorage.setItem(NOTIFICATIONS_KEY, JSON.stringify(notes)); } catch { /* private mode */ }
    }
  }
  return result;
};

/** Single store. Kept here (not in a component) so tests can import state freely. */
export const store = configureStore({
  reducer: {
    session: sessionReducer,
    feed: feedReducer,
    chat: chatReducer,
    notification: notificationReducer,
    preferences: preferencesReducer,
  },
  middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(persistLocalState),
});

export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;

// Browser hydration goes through the same validated actions as the native
// bridge, so persisted garbage can never enter the store unfiltered.
if (storedPreferences) store.dispatch(preferencesHydrated(storedPreferences));
if (storedNotifications) store.dispatch(notificationReplaced(storedNotifications));

export default slice.reducer;

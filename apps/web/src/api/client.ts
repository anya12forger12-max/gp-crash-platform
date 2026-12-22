import { sessionRevoked } from "../app/store.js";
import type { RootState, AppDispatch } from "../app/store.js";
import { getApiBase } from "./config.js";

/**
 * Thin fetch wrapper against the api-gateway (02_API.md). The gateway verifies
 * the player JWT and injects X-User-Id / X-Device-Id / X-User-Role downstream, so
 * this client only has to present the bearer token.
 *
 * The base is read per request from the runtime config, not frozen at module
 * load: an APK refreshes its gateway origin at boot and a saved override must
 * apply to REST and the socket together.
 */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type TokenReader = () => string | null;

interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

let readToken: TokenReader = () => null;
let readRefreshToken: TokenReader = () => null;
let onUnauthorized: () => void = () => {};
let onTokensRefreshed: (tokens: TokenPair) => void = () => {};

/** Wire the client to the store without importing it directly (avoids a cycle). */
export function bindApi(store: { getState: () => RootState; dispatch: AppDispatch }) {
  readToken = () => store.getState().session.accessToken;
  readRefreshToken = () => store.getState().session.refreshToken;
  onTokensRefreshed = (tokens) => {
    store.dispatch({ type: "session/tokensRefreshed", payload: tokens });
  };
  onUnauthorized = () => {
    if (store.getState().session.status === "authenticated") {
      store.dispatch(sessionRevoked("Your session expired. Please sign in again."));
    }
  };
}

/**
 * Revoke the server-side session before discarding local tokens. A logout that
 * only clears localStorage leaves a stolen refresh token valid for 30 days.
 * Always clear locally even when the call fails (offline, gateway down).
 */
export async function serverLogout(): Promise<void> {
  try {
    await api<{ ok: boolean }>("/v1/auth/logout", { method: "POST" });
  } catch {
    // local logout still has to happen; the token's own expiry is the backstop
  }
}

/**
 * Cryptographically strong identifier. `getRandomValues` is available even in
 * non-secure WebViews, unlike `randomUUID`; there is deliberately no
 * `Math.random` fallback because predictable device ids defeat abuse
 * clustering and make idempotency keys guessable.
 */
export function secureRandomId(bytes = 16): string {
  if (typeof crypto === "undefined" || typeof crypto.getRandomValues !== "function") {
    throw new Error("secure randomness is unavailable in this browser");
  }
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The REST contract requires `Idempotency-Key: <UUIDv4>` (REST prompt §1).
 * Derive the version/variant nibbles from CSPRNG bytes rather than adding a
 * second randomness source: the key stays unpredictable and schema-valid.
 */
export function uuidV4(): string {
  const h = secureRandomId(16);
  const variant = ((parseInt(h[16] ?? "0", 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20)}`;
}

/**
 * Best-effort browser fingerprint for risk clustering on the backend. It is
 * telemetry, not authentication: a stable digest of ambient device signals,
 * never a secret. Hashed so raw renderer/screen details do not leave the
 * device. Computation is cached because reading WebGL/canvas is expensive.
 */
let fingerprint: Promise<string> | null = null;
function deviceFingerprint(): Promise<string> {
  if (fingerprint) return fingerprint;
  fingerprint = (async () => {
    let renderer = "";
    if (typeof WebGLRenderingContext !== "undefined") {
      try {
        const gl = document.createElement("canvas").getContext("webgl");
        const ext = gl?.getExtension("WEBGL_debug_renderer_info");
        renderer = ext ? String(gl?.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : "";
      } catch {
        // headless/Privacy modes deny WebGL; the remaining signals still help
      }
    }
    const nav = globalThis.navigator;
    const signals = [
      renderer,
      `${globalThis.screen?.width ?? 0}x${globalThis.screen?.height ?? 0}x${globalThis.screen?.colorDepth ?? 0}`,
      nav?.language ?? "",
      Intl.DateTimeFormat().resolvedOptions().timeZone,
      String((nav as { hardwareConcurrency?: number } | undefined)?.hardwareConcurrency ?? 0),
      String((nav as { deviceMemory?: number } | undefined)?.deviceMemory ?? 0),
    ].join("|");
    if (globalThis.crypto?.subtle) {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(signals));
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    }
    // Deterministic fallback for WebViews without SubtleCrypto.
    let hash = 2166136261;
    for (let i = 0; i < signals.length; i++) hash = Math.imul(hash ^ signals.charCodeAt(i), 16777619);
    return (hash >>> 0).toString(16).padStart(8, "0");
  })();
  return fingerprint;
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  /** skip the bearer token (login/register) */
  anonymous?: boolean;
  signal?: AbortSignal;
  /** internal: the 401 retry after a silent refresh must not refresh again */
  noRefresh?: boolean;
}

/** Request timeout: 30s is longer than any server-side budget so the client
 * never gives up before the server has answered. */
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * A 401 with a stored refresh token is not a logout -- the access token is only
 * minted for 15 minutes, so an otherwise healthy player would be signed out on
 * the first request after that. The refresh endpoint rotates the pair, so
 * concurrent 401s must share one refresh: the loser would present a token that
 * was already rotated and get logged out by its own recovery attempt.
 */
let refreshInFlight: Promise<TokenPair> | null = null;

function rotateTokens(refreshToken: string): Promise<TokenPair> {
  if (!refreshInFlight) {
    refreshInFlight = api<{ tokens: TokenPair }>("/v1/auth/refresh", {
      method: "POST",
      body: { refreshToken },
      anonymous: true,
    })
      .then((answer) => answer.tokens)
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const token = opts.anonymous ? null : readToken();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  const hasBody = opts.body !== undefined;
  const bodyRecord = hasBody && typeof opts.body === "object" && opts.body !== null && !Array.isArray(opts.body)
    ? opts.body as Record<string, unknown>
    : undefined;
  const idempotencyKey = bodyRecord?.idempotencyKey;
  const res = await fetch(`${getApiBase()}${path}`, {
    method: opts.method ?? "GET",
    headers: {
      // Fastify rejects `content-type: application/json` with an empty body
      // (FST_ERR_CTP_EMPTY_JSON_BODY). Bodyless POSTs such as /v1/auth/logout
      // must not claim a JSON body; sending one made every logout answer 400.
      ...(hasBody ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      // Balance-changing endpoints already carry the key in the body for the
      // services that accept it there. Promote the same value to the contract
      // header so strict upstreams can dedupe without a second code path.
      ...(typeof idempotencyKey === "string" ? { "idempotency-key": idempotencyKey } : {}),
      "x-device-fingerprint": await deviceFingerprint(),
    },
    body: hasBody ? JSON.stringify(opts.body) : undefined,
    signal: opts.signal ?? controller.signal,
  });

  clearTimeout(timeoutId);

  let parsed: { success?: boolean; data?: T; error?: { code: string; message: string } } = {};
  const text = await res.text();
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      // non-JSON error body (e.g. a proxy HTML page) – report the status
      // rather than crashing the client with a SyntaxError.
      parsed = {};
    }
  }

  if (!res.ok) {
    const code = parsed.error?.code ?? "UNKNOWN";
    const message = parsed.error?.message ?? `Request failed (${res.status})`;
    if (res.status === 401 && !opts.anonymous) {
      const refresh = readRefreshToken();
      if (refresh && !opts.noRefresh) {
        try {
          const tokens = await rotateTokens(refresh);
          onTokensRefreshed(tokens);
          // the store now holds the new pair, so a plain retry presents it
          return await api<T>(path, { ...opts, noRefresh: true });
        } catch {
          // refresh failed (revoked, expired, or the API is down): the session
          // really is over now, and the original 401 is still thrown below.
          onUnauthorized();
        }
      } else {
        onUnauthorized();
      }
    }
    const retryAfter = res.headers.get("retry-after");
    throw new ApiError(res.status, code, message, retryAfter ? Number(retryAfter) : undefined);
  }

  /**
   * Every `/v1/*` route answers `{ request_id, success: true, data }`. A 2xx
   * that is not that envelope means the request never reached the API -- the
   * classic case is a Capacitor/WebView build whose `VITE_API_URL` was unset,
   * so `fetch("/v1/auth/login")` was answered with the SPA's own index.html
   * (200, HTML). Returning `{}` as if it were data moved the failure into the
   * caller ("Cannot read properties of undefined (reading 'email')", seen on
   * the emulator). Fail here, where the cause is knowable.
   */
  if (parsed.success !== true || !("data" in parsed)) {
    const where = `${getApiBase() || globalThis.location?.origin || "same-origin"}${path}`;
    throw new ApiError(
      res.status,
      "INVALID_RESPONSE",
      `Unexpected response from ${where} (status ${res.status}, ${res.headers.get("content-type") ?? "no content-type"}). Check the API base URL.`,
    );
  }
  return parsed.data as T;
}

/* ---------- typed endpoints (02_API.md) ---------- */

export interface WalletBalance {
  balance: string;
  /** the wallet service returns the spendable balance and its currency; the
   *  bonus/escrow splits are optional so a screen cannot render "undefined" */
  bonus?: string;
  escrow?: string;
  currency: string;
}

export interface WalletTransaction {
  id: string;
  type: string;
  amount: string;
  balanceAfter: string;
  createdAt: string;
  referenceType?: string;
  referenceId?: string;
}

/** Catalogue entry returned by GET /v1/promotions (services/promotions). */
export interface PromotionItem {
  id: string;
  code: string;
  type: "deposit_bonus" | "free_bet" | "cashback";
  title: string;
  description: string;
  /** 8-decimal string: never a JS float. */
  bonusAmount: string;
  wageringRequirement: number;
  maxClaims: number;
  claimsCount: number;
  startsAt: string;
  expiresAt: string;
  active: boolean;
  claimed?: boolean;
}

export interface PromotionClaim {
  id: string;
  promotionId: string;
  userId: string;
  claimedAt: string;
  bonusAmount: string;
  wageringProgress: string;
  wageringTarget: string;
  status: "active" | "completed" | "expired";
}

/** Mirrors services/rewards/src/eligibility.ts (no client-side eligibility logic). */
export interface RewardDefinition {
  code: string;
  name: string;
  description: string;
  kind: string;
  metric: string;
  target: string;
  amount?: string;
  repeatable: boolean;
  active: boolean;
}

export interface RewardProgressItem {
  reward: RewardDefinition;
  reached: boolean;
  status: "claimable" | "locked";
  reason: string | null;
}

export interface CrashRoundSnapshot {
  roundId: string;
  status: "waiting" | "running" | "crashed";
  startedAt: string | null;
  crashPoint?: number;
  serverSeedHash?: string;
  nextRoundIn?: number;
}

/**
 * The current crash round as the game service answers it.
 *
 * `GET /v1/games/crash/current` returns the round under `state` -- not as the
 * bare object the client used to expect -- and the crash point is a decimal
 * *string* ("2.03"), because money and multipliers travel as strings
 * everywhere else in this API. Typing it as a number made the client believe
 * it had a number when it had a string.
 */
export interface CrashRoundState {
  roundId: string;
  game: string;
  status: string;
  roundNumber?: number;
  serverSeedHash?: string;
  startsAt?: string | null;
  crashPoint?: string | null;
  /** Present only in a waiting snapshot; the client must never invent one. */
  nextRoundIn?: number;
}

/** The player record the auth service returns under `profile`. */
export interface UserProfile {
  id: string;
  username: string;
  email: string | null;
  phone: string | null;
  status: string;
  role: string;
  language: string;
  theme: string;
  avatarUrl: string | null;
  createdAt: string;
}

/**
 * A wager on a casino instant game. `kind` is what the engine evaluates; the
 * optional `number` is the picked cell for straight/dozen/column bets.
 */
export type RouletteBetKind =
  | "straight"
  | "dozen"
  | "column"
  | "red"
  | "black"
  | "odd"
  | "even"
  | "low"
  | "high";

export interface RouletteWager {
  kind: RouletteBetKind;
  number?: number;
}

export interface InstantBetRecord {
  id: string;
  userId: string;
  roundId: string;
  gameId: number;
  amount: string;
  autoCashout: string | null;
  cashoutMultiplier: string | null;
  payout: string;
  status: "placed" | "cashed_out" | "lost" | "cancelled";
  clientSeed: string;
  nonce: string;
  idempotencyKey: string;
  settledAt: string | null;
  createdAt: string;
  /** the round's multiplier, echoed from the settlement */
  multiplier?: string;
}

export interface InstantBetResult {
  bet: InstantBetRecord;
  outcome: {
    status: "won" | "lost";
    multiplier: string;
    payout: string;
    /** casino games: what was drawn, e.g. `{ outcome: 17 }` for roulette */
    detail?: { outcome?: number } & Record<string, unknown>;
  };
  balance: string | null;
  /**
   * false when the win's credit never reached the wallet. The bet then stays
   * `placed` and the payout reads zero -- the UI must not celebrate a payout
   * that did not move.
   */
  payoutDelivered: boolean;
  replay?: boolean;
}

/** A dealt card, or the dealer's still-hidden hole card. */
export type BlackjackCard = { rank: string; suit: string; value: number } | { hidden: true };

export function isHiddenCard(card: BlackjackCard): card is { hidden: true } {
  return "hidden" in card;
}

/**
 * The service's view of a blackjack hand.
 *
 * Blackjack is the first game with state between requests: a hand is dealt, the
 * player hits or stands, and only then does the dealer play. The client stores the
 * hand id and nothing else -- the cards, totals and hole-card visibility all come
 * from the service, so a client can never show a hand the server has not dealt.
 */
export interface BlackjackHand {
  id: string;
  betId: string;
  amount: string;
  status: "player_turn" | "settled";
  playerCards: BlackjackCard[];
  dealerCards: BlackjackCard[];
  playerTotal: number;
  playerSoft: boolean;
  dealerTotal: number;
  dealerSoft: boolean;
  result: "won" | "lost" | "push" | null;
  multiplier: string | null;
  payout: string;
  payoutDelivered: boolean;
  serverSeedHash: string;
  clientSeed: string;
  nonce: number;
  settledAt: string | null;
  createdAt: string;
}

export interface BlackjackOutcome {
  status: "won" | "lost" | "push" | null;
  multiplier: string;
  payout: string;
  detail: {
    playerTotal: number;
    dealerTotal: number;
    playerCards: Array<{ rank: string; suit: string; value: number }>;
    dealerCards: Array<{ rank: string; suit: string; value: number }>;
  };
}

export interface BlackjackDealResult {
  hand: BlackjackHand;
  outcome?: BlackjackOutcome;
  balance: string | null;
  payoutDelivered?: boolean;
  replay?: boolean;
}

export interface BlackjackActionResult {
  hand: BlackjackHand;
  /** absent while the hand is still live */
  outcome?: BlackjackOutcome;
  balance: string | null;
  payoutDelivered?: boolean;
  replay?: boolean;
}

/**
 * A seat at the shared poker table.
 *
 * `holeCards` is the viewer's own cards and `null` for everyone else's -- the
 * service sends this per recipient, so the client only ever renders what it is
 * allowed to see. At a showdown every seat's cards come back non-null.
 */
export interface PokerSeat {
  userId: string;
  folded: boolean;
  posts: number;
  holeCards: number[] | null;
}

/**
 * The table as one player may see it.
 *
 * Shared state, unlike a blackjack hand: the client never computes the round,
 * the pot, the turn or the winner. It renders this snapshot, sends a decision
 * when asked, and re-reads on any doubt.
 */
export interface PokerTableSnapshot {
  status: "waiting" | "playing" | "showdown" | "complete";
  round: number;
  roundName: "pre_flop" | "flop" | "turn" | "river" | null;
  handNo: number;
  potChips: number;
  community: number[];
  toAct: string | null;
  seats: PokerSeat[];
  result: Array<{ userId: string; chips: number }> | null;
}

export interface PokerTableData {
  tableId: string;
  /** the hand's fixed installment, 8dp money string */
  installment: string;
  potAmount: string;
  /** false while a finished hand still owes its payout; a read retries it */
  settled: boolean;
  view: PokerTableSnapshot;
  /** true when the request reached the state it asked for instead of changing it */
  replay?: boolean;
  /** the caller's balance after a post, null when no money moved */
  balance?: string | null;
}

export interface AppVersionAnswer {
  updateAvailable: boolean;
  version: string;
  bundleUrl: string;
  /** SHA-256 of the bundle, lower case. Empty when there is no update. */
  checksum: string;
  mandatory: boolean;
  minNativeVersion: string;
  /**
   * A published bundle can apply to this SPA but still require a newer APK
   * shell. The service returns this in the *no eligible bundle* answer; the old
   * three-field type discarded both it and the download URL.
   */
  nativeUpdateRequired: boolean;
  /** Direct HTTPS APK URL; empty when the operator has not configured one. */
  apkUrl: string;
}

/** A SHA-256 digest: 64 hex characters. Mirrors the OTA service's own `isSha256`. */
export function isSha256(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value.trim());
}

/**
 * Whether an update notice may be acted on.
 *
 * The whole point of the checksum is that a client can tell a genuine bundle from a
 * tampered one. An update that arrives with no well-formed digest cannot be
 * verified, so accepting it would mean trusting the transport alone -- and since
 * the notice can be `mandatory`, treating an unverifiable one as genuine would let
 * anyone who can answer this endpoint keep a real-money client running whatever
 * they liked.
 *
 * So the digest is a precondition, not a nicety: an update notice without one is
 * refused rather than shown.
 */
export function isVerifiableUpdate(answer: AppVersionAnswer): boolean {
  if (!answer.updateAvailable) return true; // nothing to verify
  return isSha256(answer.checksum) && answer.bundleUrl.trim().length > 0;
}

/**
 * APK links open in the system browser, so configuration must not be able to
 * smuggle a `javascript:` or `file:` URL into the native-update gate.
 */
export function isApkDownloadUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && url.hostname.length > 0;
  } catch {
    return false;
  }
}

/**
 * Support ticket + message shapes. These mirror the support service's
 * `TicketRow` / `MessageRow` (services/support/src/repo.ts) exactly, including the
 * field names the service serialises with explicit `AS` aliases (`userId`, `authorType`,
 * `assignedAdminId`, ...). Drift between the DB row and these types is a bug the type
 * system should catch, not a thing to paper over here.
 */
export interface SupportTicketSummary {
  id: string;
  userId: string;
  subject: string;
  category: string;
  priority: string;
  status: string;
  assignedAdminId: string | null;
  resolutionNote: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

export interface SupportMessage {
  id: string;
  ticketId: string;
  authorType: string;
  authorId: string;
  body: string;
  createdAt: string;
}

export interface SupportTicketDetail {
  ticket: SupportTicketSummary;
  messages: SupportMessage[];
}

/** Player-facing responsible-gaming shapes, typed from the service's answers. */
export interface PlayerLimits {
  depositLimit?: string;
  lossLimit?: string;
  sessionLimitMinutes?: number;
}

export interface PlayerLimitsResponse {
  limits: PlayerLimits | null;
  defaults: PlayerLimits;
  netLoss: string;
}

export type AttestationStatus = "unverified" | "pending" | "verified" | "rejected";

export interface AttestationView {
  verified: boolean;
  ageStatus: AttestationStatus | null;
  kycStatus: AttestationStatus | null;
  ageBand: string | null;
  kycReference: string | null;
  updatedAt: string | null;
}

export interface AttestationResponse {
  attestation: Omit<AttestationView, "verified"> | null;
}

/**
 * Personalization wire types mirror `services/personalization/src/schema.ts`.
 * The client deliberately cannot send a target user id, free text or an amount:
 * ownership comes from the gateway's X-User-Id, and the service rejects unknown
 * fields before persistence.
 */
export type PersonalizationCategory = "Crash" | "Table" | "Slots" | "Classic" | "Other";
export type PersonalizationNotificationType = "bets" | "wallet" | "vip" | "safety" | "system";

export interface PersonalizationPreferences {
  theme: "dark" | "light" | "system";
  language: "en" | "hi" | "te";
  region: string | null;
  themeIntensity: "subtle" | "standard" | "immersive";
  animationIntensity: "system" | "reduced" | "full";
  dashboardDensity: "compact" | "standard" | "spacious";
  accent: "cyan" | "purple" | "pink" | "gold";
  favoriteGames: string[];
  favoriteCategories: PersonalizationCategory[];
  mutedCategories: PersonalizationNotificationType[];
  notificationTypes: PersonalizationNotificationType[];
  accessibility: { reducedMotion: boolean; highContrast: boolean; fontSize: "small" | "medium" | "large" };
  personalizationEnabled: boolean;
  recommendationsEnabled: boolean;
  dashboardLayout: Array<{
    id: "balance" | "recent-games" | "favorites" | "achievements" | "tournaments" | "notifications" | "quick-actions";
    visible: boolean;
    order: number;
  }>;
}

export type PersonalizationPatch = Partial<Omit<PersonalizationPreferences, "region" | "accessibility">> & {
  region?: string;
  accessibility?: Partial<PersonalizationPreferences["accessibility"]>;
};

/** `search` carries a result count, never the text the player typed. */
export type PersonalizationActivityEvent =
  | { type: "page_view" | "preference_update"; path?: string }
  | { type: "game_view" | "favorite_change" | "feature_engagement"; gameCode?: string; category?: PersonalizationCategory; featureId?: string }
  | { type: "dashboard_change"; featureId?: string }
  | { type: "search"; resultCount: number };

/**
 * What auth actually answers for register/login: the user and the token pair
 * nested under `tokens` (`services/auth/src/app.ts`). It used to be typed flat
 * -- `{ user, accessToken, refreshToken }` -- so the screens read
 * `res.accessToken`, got `undefined`, and dispatched a session with no token:
 * every later request went out unauthenticated. Typed from the service, not
 * from the guess.
 */
interface AuthSessionPayload {
  user: { id: string; username: string; email?: string | null; role: string };
  tokens: { accessToken: string; refreshToken: string };
  /** Whether the stored legal consent still covers the current documents. */
  consent?: ConsentStatus;
}

export interface ConsentStatus {
  termsVersion: string | null;
  privacyPolicyVersion: string | null;
  required: boolean;
}

export interface ConsentBody {
  accepted: true;
  termsVersion: string;
  privacyPolicyVersion: string;
}

export const endpoints = {
  // `appVersion` is required by `loginBodySchema`/`registerBodySchema` and by
  // the spec (02_API.md:37-38). Omitting it made both routes answer 400
  // VALIDATION_ERROR, so the web sign-in/sign-up forms could never succeed --
  // found driving the real screen in a browser.
  login: (body: { login: string; password: string; deviceId: string; appVersion: string; code?: string }) =>
    api<AuthSessionPayload>("/v1/auth/login", { method: "POST", body, anonymous: true }),
  register: (body: {
    username: string;
    email?: string;
    password: string;
    deviceId: string;
    appVersion: string;
    referralCode?: string;
    ageConfirmed?: boolean;
    consent: ConsentBody;
  }) => api<AuthSessionPayload>("/v1/auth/register", { method: "POST", body, anonymous: true }),
  // the service answers `{ user }` (app.ts:287), not a bare user object
  me: () => api<{ user: { id: string; username: string; email?: string | null; role: string }; consent?: ConsentStatus }>("/v1/auth/me"),
  /** Close the account: identity erased, sessions revoked, peers notified. */
  closeAccount: () => api<{ closed: boolean }>("/v1/auth/account", { method: "DELETE" }),
  /** Record a fresh acceptance after a document version change. */
  acceptConsent: (consent: ConsentBody) =>
    api<{ consent: ConsentStatus }>("/v1/auth/consent", { method: "POST", body: consent }),
  forgotPassword: (login: string) =>
    api<{ ok: boolean }>("/v1/auth/password/forgot", { method: "POST", body: { login }, anonymous: true }),
  resetPassword: (body: { login: string; otp: string; newPassword: string }) =>
    api<{ ok: boolean }>("/v1/auth/password/reset", { method: "POST", body, anonymous: true }),
  profile: () => api<{ profile: UserProfile }>("/v1/user/profile"),
  referralCode: () => api<{ code: string; link: string; deepLink: string }>("/v1/referral/code"),
  balance: () => api<WalletBalance>("/v1/wallet/balance"),
  transactions: (cursor?: string, limit = 20) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (cursor) q.set("cursor", cursor);
    return api<{ items: WalletTransaction[]; nextCursor: string | null }>(`/v1/wallet/transactions?${q}`);
  },
  updateProfile: (body: { username?: string; name?: string; phone?: string; address?: string; avatarUrl?: string }) =>
    api<{ profile: UserProfile | null }>("/v1/user/profile", { method: "PATCH", body }),
  historyBets: (params: { game?: string; status?: string; from?: string; to?: string; limit?: number; offset?: number } = {}) => {
    const q = new URLSearchParams();
    if (params.game) q.set("game", params.game);
    if (params.status) q.set("status", params.status);
    if (params.from) q.set("from", params.from);
    if (params.to) q.set("to", params.to);
    q.set("limit", String(params.limit ?? 20));
    q.set("offset", String(params.offset ?? 0));
    return api<{
      items: Array<{
        betId: string; roundId: string; game: string; amount: string;
        multiplier?: string | null; payout: string; status: string;
        placedAt: string; settledAt?: string | null;
      }>;
      total: number; limit: number; offset: number;
      // the history service names the payout total `totalPayout`; the client
      // asked for `totalWon`, so the "Won" figure on the history screen was
      // undefined
      summary: { totalWagered: string; totalPayout: string; net: string };
    }>(`/v1/history/bets?${q}`);
  },
  historyBet: (id: string) =>
    api<{
      betId: string; roundId: string; game: string; amount: string;
      multiplier?: string | null; payout: string; status: string;
      placedAt: string; settledAt?: string | null;
      serverSeedHash?: string; clientSeed?: string; nonce?: number;
      verifyPath?: string;
    }>(`/v1/history/bets/${id}`),
  leaderboard: (period: "daily" | "weekly" = "daily") =>
    api<{
      period: string;
      entries: Array<{ rank: number; userId: string; username: string; totalPayout: string; bestMultiplier: string }>;
    }>(`/v1/leaderboard?period=${period}`),
  rewardsCatalogue: () =>
    api<{ monetaryEnabled: boolean; items: Array<{ code: string; name: string; description: string; kind: string; metric: string; target: string; repeatable: boolean; active: boolean; amount?: string }> }>(
      "/v1/rewards",
    ),
  rewardsProgress: () =>
    api<{ items: Array<{ reward: { code: string; name: string; description: string; kind: string; metric: string; target: string; repeatable: boolean; active: boolean; amount?: string }; reached: boolean; status: string; reason: string | null }> }>(
      "/v1/rewards/progress",
    ),
  rewardsClaims: () =>
    api<{ items: Array<{ id: string; rewardCode: string; kind: string; amount: string; createdAt: string }> }>("/v1/rewards/claims"),
  claimReward: (rewardCode: string) =>
    api<{ claimed: boolean; reward: { code: string; name: string } }>("/v1/rewards/claim", { method: "POST", body: { rewardCode } }),
  /**
   * Legacy Aviator Top tab: individual settled wins over a rolling day/month/
   * year. Distinct from `leaderboard`, which ranks players by total payout.
   */
  topWins: (period: "day" | "month" | "year" = "day") =>
    api<{
      period: string;
      from: string;
      to: string;
      entries: Array<{ username: string; amount: string; multiplier: string; win: string; settledAt: string }>;
    }>(`/v1/leaderboard/top-wins?period=${period}`),
  vipStatus: () =>
    api<{
      tier: { id: number; name: string; level: number; rakebackPercent?: string };
      nextTier: { id: number; name: string; level: number } | null;
      totalWagered: string; percentToNext: number; wageredToNext: string;
      rakebackAccrued: string; loyaltyCoins: string;
    }>("/v1/vip/status"),
  vipTiers: () =>
    api<{ items: Array<{ id: number; name: string; level: number; minWager: string; rakebackPercent: string; loyaltyCoinRate: string }> }>("/v1/vip/tiers"),
  claimRakeback: () => api<{ claimed: string; loyaltyCoins: string }>("/v1/vip/rakeback/claim", { method: "POST" }),
  depositCrypto: (body: { coin: string; network: string; idempotencyKey?: string }) =>
    api<{ paymentId: string; address: string; qrData: string; requiredConfirmations: number; expiresInSeconds: number }>(
      "/v1/payments/deposit/crypto",
      { method: "POST", body: { ...body, idempotencyKey: body.idempotencyKey ?? uuidV4() } },
    ),
  depositFiat: (body: { amount: string; currency?: string; provider?: string; idempotencyKey?: string }) =>
    api<{ paymentId: string; redirectUrl: string }>("/v1/payments/deposit/fiat", {
      method: "POST",
      body: { ...body, idempotencyKey: body.idempotencyKey ?? uuidV4() },
    }),
  createWithdrawal: (body: { method?: string; amount: string; currency?: string; destination: Record<string, unknown>; idempotencyKey?: string }) =>
    api<{ paymentId: string; status: string; requiresApproval: boolean }>("/v1/payments/withdraw", {
      method: "POST",
      body: { ...body, idempotencyKey: body.idempotencyKey ?? uuidV4() },
    }),
  paymentStatus: (id: string) =>
    api<{
      id: string; direction: string; method: string; currency: string; amount: string;
      status: string; provider: string; cryptoAddress?: string; txHash?: string;
      confirmations: number; createdAt: string; updatedAt: string;
    }>(`/v1/payments/${id}`),
  paymentsList: (limit = 20, offset = 0) =>
    api<{ items: Array<{ id: string; direction: string; method: string; amount: string; status: string; createdAt: string }> }>(
      `/v1/payments?limit=${limit}&offset=${offset}`,
    ),
  games: () => api<{ items: Array<{ code: string; name: string; enabled: boolean }> }>("/v1/games"),
  promotions: () => api<{ items: PromotionItem[] }>("/v1/promotions"),
  promotionClaims: () => api<{ items: PromotionClaim[] }>("/v1/promotions/claims"),
  rewards: () => api<{ monetaryEnabled: boolean; items: RewardDefinition[] }>("/v1/rewards"),
  rewardProgress: () => api<{ items: RewardProgressItem[] }>("/v1/rewards/progress"),
  crashCurrent: () => api<{ state: CrashRoundState }>("/v1/games/crash/current"),
  crashRounds: (limit = 20) =>
    api<{
      items: Array<{
        roundId: string;
        roundNumber?: number;
        crashPoint?: string | null;
        status?: string;
        startedAt?: string | null;
        endedAt?: string | null;
      }>;
    }>(`/v1/games/crash/rounds?limit=${limit}`),
  /**
   * Place and settle a casino instant-game wager (roulette, slot).
   *
   * The game service debits the stake, decides the outcome from the fairness
   * commitment and credits a win in the same request, so this call is the whole
   * round. `userId` must equal the caller the gateway authenticated; the service
   * refuses a mismatch rather than debiting another player.
   */
  placeInstantBet: (code: string, body: { userId: string; amount: string; idempotencyKey: string; bet?: RouletteWager }) =>
    api<InstantBetResult>(`/v1/games/instant/${encodeURIComponent(code)}/bets`, { method: "POST", body }),
  /**
   * Blackjack is not an instant game: the deal only starts a hand. The stake is
   * debited here, then the player acts through `blackjackHit` / `blackjackStand`
   * until the service settles. `userId` must equal the authenticated caller, as
   * on the instant-bet route, because the deal debits by the body's id.
   */
  dealBlackjack: (body: { userId: string; amount: string; idempotencyKey: string }) =>
    api<BlackjackDealResult>("/v1/games/blackjack/hands", { method: "POST", body }),
  blackjackHit: (id: string) =>
    api<BlackjackActionResult>(`/v1/games/blackjack/hands/${encodeURIComponent(id)}/hit`, {
      method: "POST",
      body: {},
    }),
  blackjackStand: (id: string) =>
    api<BlackjackActionResult>(`/v1/games/blackjack/hands/${encodeURIComponent(id)}/stand`, {
      method: "POST",
      body: {},
    }),
  blackjackHand: (id: string) =>
    api<{ hand: BlackjackHand }>(`/v1/games/blackjack/hands/${encodeURIComponent(id)}`),
  /**
   * Multiplayer poker: one shared table row, five routes. The read doubles as
   * the settlement retry -- a hand whose payout failed comes back `settled:
   * false` and the next read finishes it, so the screen never has to invent a
   * "retry payout" action of its own.
   *
   * Every mutation names the caller in the body as well as the auth header and
   * the service refuses a mismatch, exactly like the instant-bet route: these
   * requests move money for the id they carry.
   */
  pokerTable: () => api<PokerTableData>("/v1/games/poker/table"),
  pokerJoin: (userId: string) =>
    api<PokerTableData>("/v1/games/poker/table/join", { method: "POST", body: { userId } }),
  pokerLeave: (userId: string) =>
    api<PokerTableData>("/v1/games/poker/table/leave", { method: "POST", body: { userId } }),
  pokerDeal: () =>
    api<PokerTableData>("/v1/games/poker/table/hands", { method: "POST", body: {} }),
  pokerAct: (userId: string, action: "fold" | "post") =>
    api<PokerTableData>("/v1/games/poker/table/acts", { method: "POST", body: { userId, action } }),
  /**
   * Responsible-gambling state. These four endpoints existed and were never called:
   * the settings screen told players to "set deposit limits" and "take breaks" while
   * the client could do neither. Wired here rather than invented, so the client and
   * the service cannot disagree about what the controls are.
   */
  playerLimits: () => api<PlayerLimitsResponse>("/v1/player/limits"),
  setPlayerLimits: (body: PlayerLimits) => api<unknown>("/v1/player/limits", { method: "PUT", body }),
  playerExclusions: () =>
    api<{
      items: Array<{ id?: string; type: string; reason?: string | null; startsAt?: string; endsAt?: string | null }>;
    }>("/v1/player/exclusions").then((r) => r.items),
  /**
   * A timed break is `cooling_off` and honours `days`; a permanent exclusion is
   * `self_exclusion` and deliberately has no end date. Sending `days` with
   * `self_exclusion` produced a permanent exclusion while the player was told it
   * would lapse, which is the wrong promise to make about the strongest control.
   */
  createSelfExclusion: (days?: number | null, reason?: string) =>
    api<unknown>("/v1/player/exclusions", {
      method: "POST",
      body: days == null
        ? { type: "self_exclusion", ...(reason ? { reason } : {}) }
        : { type: "cooling_off", days, ...(reason ? { reason } : {}) },
    }),
  startAgeVerification: (dateOfBirth: string) =>
    api<{ attestation: AttestationResponse["attestation"] }>("/v1/player/age-verification", {
      method: "POST",
      body: { dateOfBirth },
    }),
  playerAttestation: () =>
    api<AttestationResponse>("/v1/player/attestation").then(({ attestation }) => ({
      verified: attestation?.ageStatus === "verified" && attestation.kycStatus === "verified",
      ageStatus: attestation?.ageStatus ?? null,
      kycStatus: attestation?.kycStatus ?? null,
      ageBand: attestation?.ageBand ?? null,
      kycReference: attestation?.kycReference ?? null,
      updatedAt: attestation?.updatedAt ?? null,
    })),

  fairnessSeeds: () =>
    api<{ clientSeed: string; serverSeedHash: string; nonce: number }>("/v1/games/fairness/seeds"),
  setClientSeed: (clientSeed: string) => api<{ ok: boolean }>("/v1/games/fairness/client-seed", { method: "POST", body: { clientSeed } }),
  rotateSeed: () => api<{ revealed: string | null }>("/v1/games/fairness/rotate", { method: "POST" }),
  /**
   * The OTA answer, with the integrity fields it actually returns.
   *
   * The declared type previously listed only `{ updateAvailable, version, mandatory }`,
   * so the server's `checksum` and `bundleUrl` were discarded at the type boundary
   * and nothing downstream could verify anything. Typing a response down to the
   * three fields you happen to read is how a checksum becomes decorative.
   */
  appVersion: (current: string, native: string) =>
    api<AppVersionAnswer>(
      `/v1/app/version?current=${encodeURIComponent(current)}&native=${encodeURIComponent(native)}`,
      { anonymous: true },
    ),
  /**
   * Player-owned personalization. These are the real contracts from
   * `services/personalization`; a screen must not claim these values are synced
   * until `personalizationPreferences()` has succeeded. A failure means the
   * local-only UI stays labelled local-only -- never sample data.
   */
  personalizationPreferences: () =>
    api<{ preferences: PersonalizationPreferences }>("/v1/personalization/preferences"),
  updatePersonalizationPreferences: (patch: PersonalizationPatch) =>
    api<{ preferences: PersonalizationPreferences }>("/v1/personalization/preferences", {
      method: "PATCH",
      body: patch,
    }),
  resetPersonalizationPreferences: () =>
    api<{ reset: true }>("/v1/personalization/preferences", { method: "DELETE" }),
  recordPersonalizationEvent: (event: PersonalizationActivityEvent) =>
    api<{ recorded: true }>("/v1/personalization/events", { method: "POST", body: event }),
  deletePersonalizationData: () =>
    api<{ deleted: true }>("/v1/personalization/data", { method: "DELETE" }),
};

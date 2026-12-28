// Push notifications for the web (VAPID/web-push) and the Android app
// (Capacitor PushNotifications + Firebase Cloud Messaging).
//
// Native push is restricted to two fixed categories, mirroring the backend:
//   - app_updates      (new app versions)
//   - account_security (security / account status alerts)
// There are no promotional or "come back and play" messages.

import { Capacitor } from "@capacitor/core";
import { PushNotifications } from "@capacitor/push-notifications";
import { apiUrl } from "./api";
import { getFirebaseIdToken } from "./firebase";

export type PushResult = "enabled" | "denied" | "unsupported" | "unconfigured" | "error";

export interface PushPreferences {
  appUpdates: boolean;
  accountSecurity: boolean;
}

export interface PushMeta {
  category: "app_updates" | "account_security";
  template: string;
  route: "app_update" | "account_security";
  notificationId: string;
}

export interface PushEventHandlers {
  onReceive?: (meta: PushMeta) => void;
  onTap?: (meta: PushMeta) => void;
}

/* Channel ids must match the backend (backend/src/push.ts). */
export const PUSH_CHANNEL_IDS = {
  app_updates: "app_updates",
  account_security: "account_security",
} as const;

export const DEFAULT_PUSH_PREFERENCES: PushPreferences = {
  appUpdates: true,
  accountSecurity: true,
};

/* ---------- fixed, PII-free template copies (frontend mirror) ---------- */

export const PUSH_COPY: Record<string, { title: string; body: string }> = {
  app_update_available: { title: "App update available", body: "A new version of the app is available." },
  security_account_blocked: { title: "Account blocked", body: "Your account was blocked by the operator." },
  security_account_unblocked: { title: "Account unblocked", body: "Your account is active again." },
  security_self_excluded: { title: "Self-exclusion active", body: "Self-exclusion is active on your account. Betting is disabled." },
  security_limits_changed: { title: "Account settings updated", body: "Your responsible-gaming limits were updated." },
  security_new_signin: { title: "New sign-in", body: "A new sign-in to your account was detected." },
};

export function getPushCopy(template: string): { title: string; body: string } {
  return PUSH_COPY[template] ?? { title: "Notification", body: "" };
}

/* ---------- preferences (two category switches) ---------- */

const PREFS_KEY = "aviator_push_prefs";
const TOKEN_KEY = "aviator_push_token";
const PRIMER_KEY = "aviator_push_primer_seen";
const DECLINED_KEY = "aviator_push_primer_declined";

export function getPushPrefs(): PushPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PushPreferences>;
      return {
        appUpdates:
          parsed.appUpdates !== undefined ? parsed.appUpdates : DEFAULT_PUSH_PREFERENCES.appUpdates,
        accountSecurity:
          parsed.accountSecurity !== undefined
            ? parsed.accountSecurity
            : DEFAULT_PUSH_PREFERENCES.accountSecurity,
      };
    }
  } catch {
    /* fall through to defaults */
  }
  return { ...DEFAULT_PUSH_PREFERENCES };
}

export function setPushPrefs(prefs: PushPreferences): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore */
  }
}

export function getPushToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setPushToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

export function hasSeenPushPrimer(): boolean {
  try {
    return localStorage.getItem(PRIMER_KEY) === "yes";
  } catch {
    // If localStorage is unavailable, treat as not seen (show primer again)
    return false;
  }
}

export function markPushPrimerSeen(): void {
  try {
    localStorage.setItem(PRIMER_KEY, "yes");
  } catch {
    /* ignore */
  }
}

export function hasDeclinedPushPrimer(): boolean {
  try {
    return localStorage.getItem(DECLINED_KEY) === "yes";
  } catch {
    // If localStorage is unavailable, treat as not declined (show primer again)
    return false;
  }
}

/* ---------- platform detection ---------- */

export function isNativePlatform(): boolean {
  return typeof Capacitor !== "undefined" && Capacitor.isNativePlatform();
}

export function isNativePushAvailable(): boolean {
  if (!isNativePlatform()) return false;
  try {
    return Capacitor.isPluginAvailable("PushNotifications");
  } catch {
    return false;
  }
}

export function webPushSupported(): boolean {
  if (typeof window === "undefined") return false;
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

/* ---------- auth-aware fetch ---------- */

async function authFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = await getFirebaseIdToken();
  const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  return fetch(apiUrl(path), { ...init, headers });
}

async function postJson(path: string, body: unknown): Promise<any> {
  const res = await authFetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.success !== true) {
    throw new Error(data?.error?.message ?? `request failed (${res.status})`);
  }
  return data;
}

/* ---------- push data parsing (fixed templates only) ---------- */

export function parsePushMeta(data: unknown): PushMeta | null {
  if (!data || typeof data !== "object") return null;
  const raw = data as Record<string, unknown>;
  const category = raw.category;
  if (category !== "app_updates" && category !== "account_security") return null;
  const template = typeof raw.template === "string" ? raw.template : "";
  // Only allow templates that exist in PUSH_COPY keys, or empty for backend-generated payloads
  const validTemplateKeys = Object.keys(PUSH_COPY);
  if (template && !validTemplateKeys.includes(template)) return null;
  const notificationId =
    typeof raw.notificationId === "string" && raw.notificationId
      ? raw.notificationId
      : `${category}:${template}`;
  return {
    category,
    template,
    route: category === "app_updates" ? "app_update" : "account_security",
    notificationId: notificationId.slice(0, 128),
  };
}

/* ---------- Android permission + channels ---------- */

export async function requestAndroidPermission(): Promise<"granted" | "denied" | "unsupported"> {
  if (!isNativePlatform()) return "unsupported";

  const prefKey = "push_permission_shown";
  let shownBefore = false;
  try {
    shownBefore = localStorage.getItem(prefKey) === "yes";
  } catch {}

  // Show one-time rationale screen before the native Android permission prompt
  if (!shownBefore) {
    let permissionRequested = true;
    try {
      permissionRequested = window.confirm(
        "Allow notifications for account security alerts and app update information. " +
        "The app will never show promotions or 'come back and play' messages. " +
        "No personal data or passwords are included in notifications."
      );
    } catch {
      permissionRequested = true;
    }

    if (!permissionRequested) {
      return "denied";
    }

    try {
      localStorage.setItem(prefKey, "yes");
    } catch {}
  }

  const status = await PushNotifications.checkPermissions();
  if (status.receive === "granted") return "granted";
  if (status.receive === "denied") return "denied";

  // Native prompt only shown if rationale was already dismissed or skipped
  try {
    const result = await PushNotifications.requestPermissions();
    return result.receive === "granted" ? "granted" : "denied";
  } catch {
    return "unsupported";
  }
}

export async function configureNotificationChannels(): Promise<void> {
  if (!isNativePlatform()) return;
  await PushNotifications.createChannel({
    id: PUSH_CHANNEL_IDS.app_updates,
    name: "App updates",
    description: "Announcements about new app versions.",
    importance: 1,  // LOW
    visibility: 0,
  });
  await PushNotifications.createChannel({
    id: PUSH_CHANNEL_IDS.account_security,
    name: "Account security alerts",
    description: "Account security and status alerts.",
    importance: 2,  // HIGH
    visibility: 0,
  });
}

/* ---------- native registration ---------- */

interface NativeSetupOptions {
  playerId: string;
  prefs?: PushPreferences;
}

let pushEventHandlers: PushEventHandlers = {};
const seenReceive = new Set<string>();
const seenTap = new Set<string>();
let nativePushInitialized = false;
let nativePushTokenRegistered = false;
let activePushIdentity: { playerId: string; prefs: PushPreferences } | null = null;

function setActivePushIdentity(playerId: string, prefs?: PushPreferences): void {
  activePushIdentity = {
    playerId,
    prefs: prefs ?? activePushIdentity?.prefs ?? getPushPrefs(),
  };
}

export function setPushHandlers(handlers: PushEventHandlers): void {
  pushEventHandlers = handlers;
}

function wasSeen(scope: "receive" | "tap", id: string): boolean {
  const seen = scope === "receive" ? seenReceive : seenTap;
  if (seen.has(id)) return true;
  seen.add(id);
  return false;
}

async function registerPushToken(playerId: string, token: string, prefs: PushPreferences): Promise<void> {
  try {
    await postJson("/v1/push/device", {
      playerId,
      token,
      platform: "android",
      appUpdates: prefs.appUpdates,
      accountSecurity: prefs.accountSecurity,
    });
    setPushToken(token);
    nativePushTokenRegistered = true;
  } catch (err) {
    // Registration is best-effort; retry on the next app start.
    console.warn("Failed to register push token with the server", err instanceof Error ? err.message : undefined);
  }
}

async function ensureNativePush(options: NativeSetupOptions): Promise<void> {
  setActivePushIdentity(options.playerId, options.prefs);
  if (nativePushInitialized) return;
  nativePushInitialized = true;
  await configureNotificationChannels();

  // Foreground/tap listeners. Cold-start taps are retained by the native
  // bridge and delivered once these listeners are attached.
  void PushNotifications.addListener("pushNotificationReceived", (notification: any) => {
    const meta = parsePushMeta(notification?.data);
    if (meta && !wasSeen("receive", meta.notificationId)) {
      pushEventHandlers.onReceive?.(meta);
    }
  });
  void PushNotifications.addListener("pushNotificationActionPerformed", (event: any) => {
    const meta = parsePushMeta(event?.notification?.data);
    if (meta && !wasSeen("tap", meta.notificationId)) {
      pushEventHandlers.onTap?.(meta);
    }
  });

  // Register for a token (if permission was already granted). A
  // `registration` event fires for the first token and for any later token
  // refresh; each token is registered with the backend (idempotent).
  try {
    const perm = await requestAndroidPermission();
    if (perm !== "granted") return;
    void PushNotifications.addListener("registration", (token: { value: string }) => {
      const identity = activePushIdentity ?? { playerId: options.playerId, prefs: getPushPrefs() };
      void registerPushToken(identity.playerId, token.value, identity.prefs);
    });
    await PushNotifications.register();
  } catch {
    // Permission denied or registration failed: the app stays usable.
  }
}

/** Set up native push: channels, listeners, token registration. */
export async function initializeNativePush(options: NativeSetupOptions): Promise<void> {
  if (!isNativePushAvailable()) return;
  try {
    await ensureNativePush(options);
  } catch {
    // Native setup is best-effort; the app stays usable.
  }
}

/** Enable native push for the current player (used by NotificationCenter). */
export async function enableNativePush(playerId: string): Promise<PushResult> {
  if (!isNativePushAvailable()) return "unsupported";
  setActivePushIdentity(playerId);
  const perm = await requestAndroidPermission();
  if (perm !== "granted") return "denied";
  await initializeNativePush({ playerId });
  return "enabled";
}

/**
 * Re-bind an existing push registration (web subscription or FCM token) to
 * the given player id after an identity change (sign-in / sign-out).
 * Idempotent: safe to call on every identity transition.
 */
export async function syncPushIdentity(playerId: string): Promise<void> {
  setActivePushIdentity(playerId);
  if (isNativePushAvailable()) {
    const token = getPushToken();
    if (token) {
      await registerPushToken(playerId, token, getPushPrefs());
      return;
    }
    // A token was registered before but is now absent (e.g. logout): ask the
    // plugin to (re)register under the new id, if it ever did.
    if (nativePushTokenRegistered && nativePushInitialized) {
      try {
        await PushNotifications.register();
      } catch {
        /* permission denied or unavailable */
      }
    }
    return;
  }
  // Web: re-subscribe the existing service-worker subscription to the new player.
  if (webPushSupported()) {
    try {
      const reg = await navigator.serviceWorker.getRegistration("/sw.js");
      const sub = await reg?.pushManager.getSubscription();
      const json = sub?.toJSON();
      if (json?.keys?.p256dh && json.keys?.auth) {
        await postJson("/v1/push/subscribe", {
          playerId,
          endpoint: sub!.endpoint,
          keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
        });
      }
    } catch {
      /* best-effort rebinding */
    }
  }
}

/** Update the two category switches for a registered device. */
export async function updatePushPreferences(playerId: string, prefs: PushPreferences): Promise<void> {
  const token = getPushToken();
  if (!token) return;
  await postJson("/v1/push/device/preferences", {
    playerId,
    token,
    appUpdates: prefs.appUpdates,
    accountSecurity: prefs.accountSecurity,
  }).catch(() => undefined);
}

/** Remove the stored device token (logout / account deletion). */
export async function unregisterPushToken(playerId: string): Promise<void> {
  const token = getPushToken();
  if (token) {
    await postJson("/v1/push/device/unregister", { playerId, token }).catch(() => undefined);
  }
  setPushToken(null);
  nativePushTokenRegistered = false;
}

/* ---------- web push ---------- */

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob(base64 + padding);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

async function enableWebPushImpl(playerId: string): Promise<PushResult> {
  if (!webPushSupported()) return "unsupported";
  const configRes = await authFetch("/v1/push/config");
  const config = await configRes.json().catch(() => null);
  if (!config || config.data?.vapidPublicKey == null) return "unconfigured";
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return "denied";
  const registration = await navigator.serviceWorker.register("/sw.js");
  await (registration as any).ready;
  const pushManager = registration.pushManager;
  const subscription = await pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(config.data.vapidPublicKey) as unknown as BufferSource,
  });
  const json = subscription.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!p256dh || !auth) return "error";
  await postJson("/v1/push/subscribe", {
    playerId,
    endpoint: subscription.endpoint,
    keys: { p256dh, auth },
  });
  return "enabled";
}

export async function enableWebPush(playerId: string): Promise<PushResult> {
  try {
    return await enableWebPushImpl(playerId);
  } catch {
    return "error";
  }
}

export async function syncReadState(playerId: string): Promise<void> {
  try {
    await postJson("/v1/notifications/read", { playerId, ids: [] });
  } catch {
    /* best-effort */
  }
}

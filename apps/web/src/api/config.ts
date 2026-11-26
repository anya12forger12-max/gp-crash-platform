import { storageGet, storageSet } from "../lib/native-bridge.js";

/**
 * Runtime gateway origin.
 *
 * `VITE_API_URL` is frozen into the bundle at build time, which means a phone
 * on a different LAN (or a DHCP change) used to require a whole new APK. The
 * stored value wins over the build-time default; both REST and the realtime
 * socket read it from here so one setting configures the whole client.
 */
export const API_BASE_KEY = "gp.api.baseUrl";

const buildTimeBase = (import.meta.env.VITE_API_URL as string | undefined) ?? "";

/** Local emulator/host addresses are the explicit debug exception for HTTP. */
const DEBUG_HTTP_HOSTS = ["localhost", "127.0.0.1", "10.0.2.2"];

function normalise(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return url.origin;
  } catch {
    return "";
  }
}

/**
 * Pure URL policy. `allowHttp` is passed in explicitly so a release build and a
 * debug build can be tested without depending on Vite's compile-time env.
 */
export function isGatewayOriginAllowed(value: string, allowHttp: boolean): boolean {
  try {
    const url = new URL(value.trim());
    if (url.protocol === "https:") return url.hostname.length > 0;
    if (url.protocol !== "http:") return false;
    // In a dev build (or with the explicit opt-in) any LAN gateway is allowed.
    // In a release build the only HTTP exception is the local emulator/host
    // addresses; a remote http:// origin would send tokens and wallets in clear.
    return allowHttp || DEBUG_HTTP_HOSTS.includes(url.hostname);
  } catch {
    return false;
  }
}

/** `true` only for dev builds or a build with the explicit opt-in. */
export function httpGatewayAllowed(): boolean {
  return import.meta.env.DEV || import.meta.env.VITE_ALLOW_HTTP_GATEWAY === "true";
}

/** Validate a candidate origin. An invalid value never reaches memory or storage. */
export function validateApiBase(value: string): string | null {
  const next = normalise(value);
  if (!next) return null;
  // Plain HTTP is allowed only in a dev build, behind the explicit env
  // exception, or to the known local-emulator addresses used by `apk:debug`.
  // A signed release build pointing at a remote http:// gateway is rejected.
  if (!isGatewayOriginAllowed(next, httpGatewayAllowed())) return null;
  return next;
}

let apiBase = normalise(buildTimeBase);

/** Current gateway origin (empty string means same-origin). */
export function getApiBase(): string {
  return apiBase;
}

/** Update the origin for REST and realtime at once. */
export function setApiBase(value: string): boolean {
  const next = validateApiBase(value);
  if (!next) return false;
  apiBase = next;
  return true;
}

/** Load a previously saved origin. Call once at boot before any API/socket use. */
export async function loadApiBase(): Promise<string> {
  try {
    const saved = await storageGet(API_BASE_KEY);
    if (saved) setApiBase(saved);
  } catch {
    // Preferences unavailable (e.g. a locked-down WebView): keep the default.
  }
  return apiBase;
}

/**
 * Persist a new origin so it survives an app restart.
 *
 * Storage is written FIRST. The old code mutated `apiBase` before awaiting
 * Preferences, so a rejected write (locked-down WebView, full storage) left
 * REST and the socket pointed at a gateway that had not been saved -- a
 * restart silently reverted to the old server.
 */
export async function saveApiBase(value: string): Promise<boolean> {
  const next = validateApiBase(value);
  if (!next) return false;
  await storageSet(API_BASE_KEY, next);
  apiBase = next;
  return true;
}

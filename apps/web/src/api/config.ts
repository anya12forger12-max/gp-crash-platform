import { storageGet, storageSet } from "../lib/native-bridge.js";

/**
 * Runtime gateway origin.
 *
 * `VITE_API_URL` is frozen into the bundle at build time, which means a phone
 * on a different LAN (or a DHCP change) used to require a whole new APK. The
 * stored value wins over the build-time default; both REST and the realtime
 * socket read it from here so one setting configures the whole client.
 *
 * The web build normally has no build-time base at all: it is served by the
 * gateway itself, so an empty value means same-origin and the published
 * pointer is never consulted (see `bootstrapApiBase`).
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
 * Stable pointer to the *current* gateway origin.
 *
 * A Quick Tunnel URL changes whenever the tunnel or machine restarts. Baking it
 * into the APK meant a restart made every installed app stale until the user
 * found the new URL in Settings. This file lives on a permanent public branch,
 * so the app can refresh its in-memory origin at boot without a new APK.
 * A value the player saved in Settings is an explicit override and always wins.
 */
export const GATEWAY_INDEX_URL =
  (import.meta.env.VITE_GATEWAY_INDEX_URL as string | undefined) ||
  "https://raw.githubusercontent.com/anya12forger12-max/aviator-crash/apk-release/gateway-url.json";

/**
 * The pointer is signed with an RSA key (RSASSA-PKCS1-v1_5, SHA-256); this is
 * the public half.
 *
 * An unsigned pointer made the API origin depend on whoever controls the
 * hosting repo or the CDN in front of it: a compromise there would silently
 * redirect every installed app's bearer tokens to another origin. The app now
 * applies a pointer only when its signature verifies against this key, so
 * publishing a different URL is not enough -- the signing key, which lives
 * outside the repositories, is required too.
 */
export const GATEWAY_POINTER_PUBLIC_KEY =
  (import.meta.env.VITE_GATEWAY_POINTER_PUBLIC_KEY as string | undefined) ||
  "MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAwmopJ/EhIG1OYtx0xkkKepghVd/HHL9FILrYKJtMfFnSUe6prngFmg8wnWhGmU2iNNOkyCB4mDz9zG+kGuWPL3JbVPgN4NXl8uSX8zWabQuIFa1tnALKRvKuRk/51T2TZafFme1AVVH7OgFWM8hIa9U5UQcfvzWQWFljGTA1hN3EU7TX3ndTydbLKhSccxvy2zVF5puIKc+e1eNCwzMAMl1KU8htDK0ZjBAc6DhZXgGUS2Nll8Nhjo/tLthiGqmkypChwUFXwIEf385MnjysDhEyLv2gqB6mQkJErOZDjZZfTp6oE6bVv63o/HViaXe2GbR7RCfitr/GLdoCKosSy1Jgd3zDRePkWB21iUXFsLxMgi+vRHR2mQzeKVZ/iywPnZsAj95FLKdjfVa89sWlCRHrEQMj+U3eO/APRmb34Wwv8VIVifeU+DryU2MZ8ZCWAuYRx+/vj6iP/KWkktCZh4bPHaSjLi/NSyXpeidKflh/oSV94TnujEpnKnJX7tSzAgMBAAE=";

const GATEWAY_INDEX_TIMEOUT_MS = 3000;
const GATEWAY_INDEX_MAX_BYTES = 4096;

function base64Bytes(value: string): Uint8Array {
  const binary = atob(value.trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Verify a signed pointer and return its URL, or null.
 *
 * The signed message is the exact URL string, so extra whitespace or a second
 * URL in the payload cannot ride along. Any parse, import or verify failure is
 * a refusal: an unverifiable pointer leaves the current origin untouched.
 */
export async function verifyGatewayPointer(
  text: string,
  publicKeyB64: string = GATEWAY_POINTER_PUBLIC_KEY,
  subtle: SubtleCrypto | undefined = globalThis.crypto?.subtle,
): Promise<string | null> {
  try {
    const parsed = JSON.parse(text) as { url?: unknown; sig?: unknown };
    if (typeof parsed.url !== "string" || typeof parsed.sig !== "string") return null;
    if (!parsed.url || /\s/.test(parsed.url)) return null;
    if (!subtle) return null;
    const key = await subtle.importKey(
      "spki",
      base64Bytes(publicKeyB64),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const ok = await subtle.verify(
      { name: "RSASSA-PKCS1-v1_5" },
      key,
      base64Bytes(parsed.sig),
      new TextEncoder().encode(parsed.url),
    );
    return ok ? parsed.url : null;
  } catch {
    return null;
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function isLocalDebugOrigin(value: string): boolean {
  try {
    return DEBUG_HTTP_HOSTS.includes(new URL(value).hostname);
  } catch {
    return false;
  }
}

/**
 * Refresh the gateway from the published pointer unless the player has set one.
 *
 * The value is deliberately *not* persisted: saving it would turn the pointer
 * into a permanent override and defeat future updates. REST and realtime both
 * read `getApiBase()`, so changing this one value keeps them in step. Any
 * network/parse failure leaves the build-time default untouched and boot never
 * waits longer than the abort timeout.
 */
export async function bootstrapApiBase(
  fetchImpl: FetchLike = globalThis.fetch,
  indexUrl: string = GATEWAY_INDEX_URL,
  publicKeyB64: string = GATEWAY_POINTER_PUBLIC_KEY,
): Promise<string> {
  // A local emulator/debug APK must keep talking to its local gateway instead
  // of silently switching to the public one. A web build has no build-time
  // origin at all (same-origin), so it never consults the pointer: a page
  // served by the platform edge must not be redirectable by remote content.
  const current = getApiBase();
  if (!current || isLocalDebugOrigin(current)) return current;

  try {
    const saved = await storageGet(API_BASE_KEY);
    if (saved && validateApiBase(saved)) return getApiBase();
  } catch {
    // Preferences unavailable: fall through to the published pointer.
  }

  if (typeof fetchImpl !== "function") return current;

  /**
   * `cache: "no-store"` bypasses the browser cache, not a CDN. The pointer host
   * may cache the file for minutes, so a boot right after a tunnel rotation can
   * read the previous (now dead) origin and stay stranded until the next boot.
   * A timestamp makes each boot a distinct cache key; a host that ignores the
   * query serves exactly the same file as before.
   */
  let requestUrl = indexUrl;
  try {
    const url = new URL(indexUrl);
    url.searchParams.set("ts", String(Date.now()));
    requestUrl = url.toString();
  } catch {
    // keep the pointer as given
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GATEWAY_INDEX_TIMEOUT_MS);
  try {
    const res = await fetchImpl(requestUrl, {
      cache: "no-store",
      credentials: "omit",
      signal: controller.signal,
    });
    if (!res.ok) return getApiBase();
    const text = await res.text();
    if (text.length > GATEWAY_INDEX_MAX_BYTES) return getApiBase();
    // Only a pointer signed by the platform key may move the API origin. An
    // HTML error page, a concatenated value or a well-formed but unsigned URL
    // all fail here and leave the current origin untouched.
    const candidate = await verifyGatewayPointer(text, publicKeyB64);
    if (!candidate) return getApiBase();
    setApiBase(candidate);
    return getApiBase();
  } catch {
    return getApiBase();
  } finally {
    clearTimeout(timer);
  }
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

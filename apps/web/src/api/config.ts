import { storageGet, storageSet } from "../lib/native-bridge.js";

/**
 * Runtime gateway origin.
 *
 * `VITE_API_URL` is frozen into the bundle at build time, which means a phone
 * on a different LAN (or a DHCP change) used to require a whole new APK. Two
 * runtime sources can now replace it without a rebuild:
 *
 * 1. a saved value from Settings (highest priority, never overwritten), and
 * 2. a signed-off HTTPS endpoint manifest (`VITE_GATEWAY_MANIFEST_URL`) that
 *    the free demo tunnel updates whenever its hostname rotates.
 *
 * Both REST and the realtime socket read the origin from here, so one setting
 * configures the whole client.
 */
export const API_BASE_KEY = "gp.api.baseUrl";

const buildTimeBase = (import.meta.env.VITE_API_URL as string | undefined) ?? "";
const manifestUrl = (import.meta.env.VITE_GATEWAY_MANIFEST_URL as string | undefined) ?? "";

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

/** A manifest may only point at a bare HTTPS origin, never a path or credentials. */
export function parseGatewayManifest(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const manifest = value as Record<string, unknown>;
  if (manifest.version !== 1 || typeof manifest.apiBase !== "string") return null;
  let url: URL;
  try {
    url = new URL(manifest.apiBase.trim());
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    return null;
  }
  return url.origin;
}

function withTimeout<T>(work: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return work(controller.signal).finally(() => clearTimeout(timer));
}

/** Read and validate the endpoint manifest. Failures are non-fatal. */
export async function fetchGatewayManifest(
  url: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  if (!url) return null;
  try {
    // Gist raw responses are CDN-cached; a cache-buster makes a republished
    // rotation visible immediately instead of up to the CDN TTL later.
    const cacheBusted = `${url}${url.includes("?") ? "&" : "?"}t=${Date.now()}`;
    const response = await withTimeout(() => fetchImpl(cacheBusted), 2000);
    if (!response.ok) return null;
    return parseGatewayManifest(await response.json());
  } catch {
    return null;
  }
}

/** Never adopt a discovered origin until it actually answers the health gate. */
export async function gatewayIsHealthy(
  base: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const response = await withTimeout(() => fetchImpl(`${base}/v1/health`), 2000);
    return response.ok;
  } catch {
    return false;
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

/**
 * Load the origin at boot. A value saved in Settings always wins; otherwise a
 * healthy manifest endpoint replaces the build-time default. Discovered values
 * are deliberately not persisted, so the next launch re-reads the manifest
 * instead of freezing a hostname that may have rotated again.
 */
export async function loadApiBase(manifestOverride?: string): Promise<string> {
  let saved: string | null = null;
  try {
    saved = await storageGet(API_BASE_KEY);
  } catch {
    // Preferences unavailable (e.g. a locked-down WebView): keep the default.
  }
  if (saved && setApiBase(saved)) return apiBase;

  const discovered = await fetchGatewayManifest(manifestOverride ?? manifestUrl);
  if (
    discovered &&
    isGatewayOriginAllowed(discovered, httpGatewayAllowed()) &&
    (await gatewayIsHealthy(discovered))
  ) {
    apiBase = discovered;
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
  (import.meta.env.VITE_GATEWAY_INDEX_URL as string | undefined) ??
  "https://raw.githubusercontent.com/anya12forger12-max/aviator-crash/apk-release/gateway-url.txt";

const GATEWAY_INDEX_TIMEOUT_MS = 3000;
const GATEWAY_INDEX_MAX_BYTES = 4096;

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
): Promise<string> {
  // A local emulator/debug APK must keep talking to its local gateway instead
  // of silently switching to the public one.
  const current = getApiBase();
  if (!current || isLocalDebugOrigin(current)) return current;

  try {
    const saved = await storageGet(API_BASE_KEY);
    if (saved && validateApiBase(saved)) return getApiBase();
  } catch {
    // Preferences unavailable: fall through to the published pointer.
  }

  if (typeof fetchImpl !== "function") return current;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GATEWAY_INDEX_TIMEOUT_MS);
  try {
    const res = await fetchImpl(indexUrl, {
      cache: "no-store",
      credentials: "omit",
      signal: controller.signal,
    });
    if (!res.ok) return getApiBase();
    const text = await res.text();
    if (text.length > GATEWAY_INDEX_MAX_BYTES) return getApiBase();
    const candidate = text.trim();
    // One URL per line only: a HTML error page or concatenated values must not
    // become a gateway origin, even if `new URL` would tolerate them.
    if (!candidate || /\s/.test(candidate)) return getApiBase();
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

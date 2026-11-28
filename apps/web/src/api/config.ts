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

let apiBase = normalise(buildTimeBase);

/** Current gateway origin (empty string means same-origin). */
export function getApiBase(): string {
  return apiBase;
}

/** Update the origin for REST and realtime at once. */
export function setApiBase(value: string): boolean {
  const next = normalise(value);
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
  if (discovered && (await gatewayIsHealthy(discovered))) apiBase = discovered;
  return apiBase;
}

/** Persist a new origin so it survives an app restart. */
export async function saveApiBase(value: string): Promise<boolean> {
  if (!setApiBase(value)) return false;
  await storageSet(API_BASE_KEY, apiBase);
  return true;
}

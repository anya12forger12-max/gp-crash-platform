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

/** Persist a new origin so it survives an app restart. */
export async function saveApiBase(value: string): Promise<boolean> {
  if (!setApiBase(value)) return false;
  await storageSet(API_BASE_KEY, apiBase);
  return true;
}

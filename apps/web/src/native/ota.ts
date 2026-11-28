/**
 * Self-hosted OTA client (07_ANDROID_APK.md §OTA Hot-Code Updates).
 *
 * The old splash screen showed a mandatory-update notice and then logged the
 * player in anyway: nothing fetched `bundleUrl`, nothing compared the digest
 * with the bytes, and nothing installed a bundle. This module is the missing
 * client half of the contract:
 *
 *   1. GET /v1/app/version?current=<bundle>&native=<APK>  (caller supplies answer)
 *   2. fetch the ZIP and hash the *downloaded bytes* with Web Crypto
 *   3. compare against the SHA-256 from the manifest — a well-formed checksum
 *      string alone is not verification
 *   4. hand the verified URL + digest to @capgo/capacitor-updater in manual
 *      mode, `set()` for mandatory and `next()` for optional
 *   5. `notifyAppReady()` on boot; `reset()` is the explicit rollback path
 *
 * The native plugin is bundled in both apps (web import, Android sync) and the
 * APK config sets `autoUpdate: "off"`, so only this explicit, verified path can
 * install a bundle. If a plugin is nevertheless unavailable, the module says so
 * instead of reloading and pretending the update was applied. The bytes are
 * always hashed before any installer is called.
 */

import { CapacitorUpdater } from "@capgo/capacitor-updater";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { endpoints, isSha256, isVerifiableUpdate, type AppVersionAnswer } from "../api/client.js";
import { getAppInfo, isNative, onAppResume, showToast, storageGet, storageRemove, storageSet } from "../lib/native-bridge.js";

export const OTA_BUNDLE_VERSION_KEY = "gp.ota.bundleVersion";
export const OTA_PENDING_BUNDLE_VERSION_KEY = "gp.ota.pendingBundleVersion";
const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;

export interface VerifiedBundle {
  url: string;
  version: string;
  checksum: string;
  /** the bytes that were actually hashed, kept for tests and future installers */
  bytes: ArrayBuffer;
}

export interface OtaInstaller {
  download(options: { url: string; version: string; checksum?: string }): Promise<{
    id?: string;
    version?: string;
  }>;
  /** Terminal: the JS context is destroyed and this promise may never resolve. */
  set(options: { id: string }): Promise<unknown>;
  next(options: { id: string }): Promise<unknown>;
  /** Terminal: reloads immediately and may never resolve. */
  reset(): Promise<unknown>;
  notifyAppReady(): Promise<unknown>;
  /** read-only probes used to detect a live native plugin and its active bundle */
  list?(): Promise<unknown>;
  getDeviceId?(): Promise<string>;
  current?(): Promise<{ id?: string; version?: string }>;
}

export type OtaStatus =
  | "up-to-date"
  | "installed"
  | "scheduled"
  | "unavailable"
  | "verification-failed"
  | "error";

export interface OtaResult {
  status: OtaStatus;
  message: string;
  answer?: AppVersionAnswer;
}

export class OtaError extends Error {
  constructor(
    readonly status: OtaStatus,
    message: string,
  ) {
    super(message);
    this.name = "OtaError";
  }
}

/** SHA-256 over bytes, lowercase hex. Web Crypto is available in the WebView. */
export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new OtaError("error", "Web Crypto SHA-256 is not available in this WebView");
  const digest = await subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Compare the digest of the downloaded bytes with the manifest, never the manifest with itself. */
export async function verifyBundleBytes(bytes: ArrayBuffer, expectedChecksum: string): Promise<boolean> {
  if (!isSha256(expectedChecksum)) return false;
  const actual = await sha256Hex(bytes);
  return actual === expectedChecksum.trim().toLowerCase();
}

/**
 * Only HTTPS may serve executable OTA code. A debug LAN gateway exception is
 * deliberate and narrow: `apk:debug` uses 10.0.2.2 over plain HTTP, and a
 * release build (no DEV flag, no explicit exception) must never accept it.
 */
export function isBundleUrlAllowed(value: string, allowHttp = import.meta.env.DEV || import.meta.env.VITE_ALLOW_HTTP_OTA === "true"): boolean {
  try {
    const url = new URL(value.trim());
    if (url.protocol === "https:") return url.hostname.length > 0;
    if (url.protocol !== "http:" || !allowHttp) return false;
    return ["localhost", "127.0.0.1", "10.0.2.2"].includes(url.hostname);
  } catch {
    return false;
  }
}

/** Download the ZIP and verify its bytes before anything can install it. */
export async function downloadVerifiedBundle(
  answer: AppVersionAnswer,
  fetcher: typeof fetch = fetch,
): Promise<VerifiedBundle> {
  if (!isVerifiableUpdate(answer)) {
    throw new OtaError("verification-failed", `Update ${answer.version} has no usable SHA-256 checksum or bundle URL.`);
  }
  if (!isBundleUrlAllowed(answer.bundleUrl)) {
    throw new OtaError("verification-failed", "The bundle URL must use HTTPS (debug builds may use a loopback gateway over HTTP).");
  }
  const res = await fetcher(answer.bundleUrl, { cache: "no-store" });
  if (!res.ok) throw new OtaError("error", `Bundle download failed (HTTP ${res.status}).`);
  const declared = Number(res.headers?.get?.("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > MAX_BUNDLE_BYTES) {
    throw new OtaError("error", "The OTA bundle exceeds the 64 MB size limit.");
  }
  const bytes = await res.arrayBuffer();
  if (bytes.byteLength > MAX_BUNDLE_BYTES) {
    throw new OtaError("error", "The OTA bundle exceeds the 64 MB size limit.");
  }
  if (!(await verifyBundleBytes(bytes, answer.checksum))) {
    // Never activate bytes that do not match the manifest digest, however
    // trustworthy the transport or the response looked.
    throw new OtaError("verification-failed", `SHA-256 mismatch for bundle ${answer.version}; refusing to install.`);
  }
  return { url: answer.bundleUrl, version: answer.version, checksum: answer.checksum.trim().toLowerCase(), bytes };
}

/**
 * Find a real native installer. The JS package is preferred when bundled; a
 * Capacitor-registered `CapacitorUpdater` plugin is the fallback for builds
 * where only the native class is present. A probe call distinguishes a live
 * native plugin from Capacitor's proxy for an unimplemented plugin.
 */
export async function loadOtaInstaller(): Promise<OtaInstaller | null> {
  if (!isNative()) return null;
  // A statically imported adapter is deterministic in the production bundle.
  // The native plugin is registered as `CapacitorUpdater`; its `getDeviceId`
  // probe confirms the class exists rather than trusting Capacitor's proxy.
  const bundled: OtaInstaller = {
    download: (options) => CapacitorUpdater.download(options),
    set: (options) => CapacitorUpdater.set(options),
    next: (options) => CapacitorUpdater.next(options),
    reset: () => CapacitorUpdater.reset(),
    notifyAppReady: () => CapacitorUpdater.notifyAppReady(),
    list: () => CapacitorUpdater.list(),
    getDeviceId: async () => (await CapacitorUpdater.getDeviceId()).deviceId,
    current: async () => (await CapacitorUpdater.current()).bundle,
  };
  try {
    if (await bundled.getDeviceId?.()) return bundled;
  } catch {
    // native class absent in this WebView; fall through to registry probes
  }
  try {
    const registered = (Capacitor as unknown as { Plugins?: Record<string, unknown> }).Plugins
      ?.CapacitorUpdater;
    if (registered && typeof (registered as OtaInstaller).download === "function") {
      return registered as OtaInstaller;
    }
  } catch {
    // no plugin registry entry
  }
  try {
    const direct = registerPlugin<OtaInstaller>("CapacitorUpdater");
    const probe = direct.getDeviceId ?? direct.list;
    if (probe) {
      await probe.call(direct);
      return direct;
    }
  } catch {
    // no native implementation
  }
  return null;
}

/**
 * `set()` and `reset()` destroy the JS context: their promises may never
 * resolve, so awaiting them would hang the caller and any write after them is
 * dead code. Persist before the call, then fire and forget.
 */
function callTerminal(action: () => Promise<unknown>): void {
  try {
    void Promise.resolve(action()).catch(() => {
      // The page is usually gone before this runs; swallow it so the rejected
      // promise does not surface as an unhandled error in the next bundle.
    });
  } catch {
    // A native throw is reconciled by current() on the next boot.
  }
}

/** Activate a bundle whose bytes have already been verified. */
export async function installVerifiedBundle(
  bundle: VerifiedBundle,
  mandatory: boolean,
  installer?: OtaInstaller | null,
): Promise<OtaStatus> {
  const active = installer === undefined ? await loadOtaInstaller() : installer;
  if (!active) {
    throw new OtaError(
      "unavailable",
      "Bundle SHA-256 verified, but the native OTA installer is unavailable: @capgo/capacitor-updater " +
        "did not respond in this WebView. Install an APK with the updater plugin to apply this update.",
    );
  }
  const downloaded = await active.download({
    url: bundle.url,
    version: bundle.version,
    // The native plugin must check the same digest; the Web Crypto check above
    // covers the bytes we fetched here, this covers the plugin's own fetch.
    checksum: bundle.checksum,
  });
  const id = downloaded?.id ?? downloaded?.version ?? bundle.version;
  if (mandatory) {
    // Write before set(): the JS context is destroyed by the native reload.
    await storageSet(OTA_BUNDLE_VERSION_KEY, bundle.version);
    await storageRemove(OTA_PENDING_BUNDLE_VERSION_KEY);
    callTerminal(() => active.set({ id }));
    return "installed";
  }
  await active.next({ id });
  // The old bundle is still running. A pending marker is promoted only after
  // the next bundle calls notifyAppReady(), so the same version is not offered
  // again on every resume check.
  await storageSet(OTA_PENDING_BUNDLE_VERSION_KEY, bundle.version);
  return "scheduled";
}

/** Version of the bundle that is actually running (set after an OTA swap). */
export async function getInstalledBundleVersion(installer?: OtaInstaller | null): Promise<string> {
  const active = installer === undefined ? await loadOtaInstaller() : installer;
  if (active?.current) {
    try {
      const current = await active.current();
      if (current?.version && current.version !== "builtin") return current.version;
      if (current?.id === "builtin") return import.meta.env.VITE_APP_VERSION || "0.1.0";
    } catch {
      // fall back to the persisted value when the plugin is unavailable
    }
  }
  const stored = await storageGet(OTA_BUNDLE_VERSION_KEY);
  return stored || import.meta.env.VITE_APP_VERSION || "0.1.0";
}

/** Promote an optional bundle only after its first successful boot. */
export async function promotePendingOtaVersion(installer?: OtaInstaller | null): Promise<void> {
  const pending = await storageGet(OTA_PENDING_BUNDLE_VERSION_KEY);
  if (!pending) return;
  const active = installer === undefined ? await loadOtaInstaller() : installer;
  if (!active?.current) return;
  try {
    const current = await active.current();
    if (current?.version === pending) {
      await storageSet(OTA_BUNDLE_VERSION_KEY, pending);
      await storageRemove(OTA_PENDING_BUNDLE_VERSION_KEY);
    }
  } catch {
    // Keep the pending marker; the next successful boot can promote it.
  }
}

/** SPA boot: tells Capgo the new bundle survived its first 10 seconds. */
export async function notifyOtaReady(installer?: OtaInstaller | null): Promise<void> {
  if (!isNative()) return;
  try {
    const active = installer === undefined ? await loadOtaInstaller() : installer;
    if (!active) {
      console.warn("OTA: updater plugin unavailable; notifyAppReady() was not called.");
      return;
    }
    await active.notifyAppReady();
    await promotePendingOtaVersion(active);
  } catch (e) {
    console.warn("OTA: notifyAppReady() failed", e);
  }
}

/** Explicit rollback, separate from Capgo's automatic failed-boot rollback. */
export async function rollbackOta(installer?: OtaInstaller | null): Promise<boolean> {
  if (!isNative()) return false;
  try {
    const active = installer === undefined ? await loadOtaInstaller() : installer;
    if (!active) return false;
    // Persist first; reset() reloads and may never resolve.
    await storageSet(OTA_BUNDLE_VERSION_KEY, import.meta.env.VITE_APP_VERSION ?? "0.1.0");
    await storageRemove(OTA_PENDING_BUNDLE_VERSION_KEY);
    callTerminal(() => active.reset());
    return true;
  } catch {
    return false;
  }
}

export interface CheckOtaOptions {
  answer: AppVersionAnswer;
  installer?: OtaInstaller | null;
  fetcher?: typeof fetch;
}

/**
 * Verify then install one version answer. Never called with a bare checksum:
 * the bytes are downloaded and hashed first, and only a match reaches `set()`.
 */
export async function checkOtaUpdate(opts: CheckOtaOptions): Promise<OtaResult> {
  const { answer } = opts;
  if (!answer.updateAvailable) {
    return { status: "up-to-date", message: "Already up to date.", answer };
  }
  // No installer can ever apply a bundle to a plain browser. Do not fetch a
  // 64 MB ZIP just to fail; tests inject an installer explicitly and still
  // exercise the full download/verify path on jsdom.
  const installer = opts.installer === undefined ? await loadOtaInstaller() : opts.installer;
  if (!installer && !isNative()) {
    return {
      status: "unavailable",
      message: "OTA updates apply only to the native APK; no installer is available here.",
      answer,
    };
  }
  try {
    const bundle = await downloadVerifiedBundle(answer, opts.fetcher ?? fetch);
    const status = await installVerifiedBundle(bundle, answer.mandatory, installer);
    return {
      status,
      message: status === "installed"
        ? `Bundle ${answer.version} installed.`
        : `Bundle ${answer.version} verified and scheduled for next launch.`,
      answer,
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : "OTA update failed.";
    return {
      status: e instanceof OtaError ? e.status : "error",
      message,
      answer,
    };
  }
}

/**
 * Resume check from 07_ANDROID_APK.md:29. Returns an unsubscribe function so
 * the listener cannot outlive the app shell.
 */
export function startOtaResumeCheck(
  onEvent: (event: { level: "info" | "error"; message: string }) => void,
  installer?: OtaInstaller | null,
): () => void {
  let running = false;
  return onAppResume(() => {
    if (running) return;
    running = true;
    void (async () => {
      try {
        const [current, native] = await Promise.all([
          getInstalledBundleVersion(),
          getAppInfo().then((i) => i.version),
        ]);
        const answer = await endpoints.appVersion(current, native);
        if (!answer.updateAvailable || answer.nativeUpdateRequired) return;
        const result = await checkOtaUpdate({ answer, installer });
        if (result.status === "installed" || result.status === "scheduled") {
          onEvent({ level: "info", message: result.message });
        } else {
          onEvent({ level: "error", message: result.message });
        }
      } catch (e) {
        onEvent({ level: "error", message: e instanceof Error ? e.message : "OTA resume check failed." });
      } finally {
        running = false;
      }
    })();
  });
}

/** Surface a native toast as well as the Redux error on a resume failure. */
export function otaEventReporter(dispatch: (action: unknown) => void): (event: { level: "info" | "error"; message: string }) => void {
  return (event) => {
    if (event.level === "error") dispatch({ type: "session/errorRaised", payload: event.message });
    void showToast(event.message, "long");
  };
}

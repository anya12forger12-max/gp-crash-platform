import { Capacitor } from "@capacitor/core";
import { App as CapApp } from "@capacitor/app";
import { Clipboard } from "@capacitor/clipboard";

/**
 * Referral capture for the installed app (APK prompt Phase 7/9).
 *
 * The landing page hands the code over two ways, and we try both because
 * neither is reliable alone on Android:
 *  1. `app://r/CODE` deep link — the reliable path, delivered by the
 *     `singleTask` activity's onNewIntent.
 *  2. the clipboard — best effort; Android only lets a *focused* app read it,
 *     which is fine because the user just tapped "Open Aviator".
 *
 * The code is stashed so registration can pick it up even if the deep link
 * arrived before the SPA was ready.
 */

const KEY = "gp.pendingRef";
const CODE_RE = /^[A-Z0-9]{4,16}$/;

/**
 * Build the only deep link this app recognises. The API also returns a
 * `deepLink` string, but a screen must not navigate to an API-provided URL:
 * reconstruct it from the validated code so scheme, host/path and alphabet
 * cannot be swapped for something hostile.
 */
export function referralDeepLink(code: string | null | undefined): string | null {
  const valid = clean(code);
  return valid ? `app://r/${valid}` : null;
}

export function isExpectedReferralDeepLink(url: string | null | undefined, code: string | null | undefined): boolean {
  return typeof url === "string" && referralDeepLink(code) === url;
}

function clean(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const code = raw.trim().toUpperCase();
  return CODE_RE.test(code) ? code : null;
}

export function stashReferral(code: string | null): void {
  const valid = clean(code);
  try {
    if (valid) localStorage.setItem(KEY, valid);
    else localStorage.removeItem(KEY);
  } catch {
    // private mode: the in-memory value below still applies for this launch
  }
  if (valid) console.info(`[referral] captured code ${valid}`);
}

export function pendingReferral(): string | null {
  try {
    return clean(localStorage.getItem(KEY));
  } catch {
    return null;
  }
}

export function consumeReferral(): string | null {
  const code = pendingReferral();
  if (code) {
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* ignore */
    }
  }
  return code;
}

/** Pull a code out of an `app://r/CODE` or `gpcrash://referral/CODE` url. */
export function referralFromUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  // app://r/ALICE  |  gpcrash://referral/ALICE  |  https://host/r/ALICE
  const match = rawUrl.match(/\/(?:r\/|referral\/)([A-Za-z0-9_-]{2,32})/);
  return match ? clean(match[1]) : null;
}

/**
 * Wire the listeners. Safe to call on the web too — Capacitor plugins no-op
 * outside the native shell, and the query-string path covers a browser.
 */
export async function initReferralCapture(): Promise<void> {
  // 1) code present in the URL (browser, or a webview that kept the query)
  const fromQuery = clean(new URLSearchParams(window.location.search).get("ref"));
  if (fromQuery) stashReferral(fromQuery);

  if (!Capacitor.isNativePlatform()) return;

  // 2) app was already open and the link arrived
  try {
    CapApp.addListener("appUrlOpen", ({ url }) => {
      const code = referralFromUrl(url);
      if (code) {
        stashReferral(code);
        // let the register form pick it up immediately
        window.dispatchEvent(new CustomEvent("gp:referral", { detail: { code } }));
      }
    });

    // 3) cold start: the launch url is the initial value
    const initial = await CapApp.getLaunchUrl();
    const code = referralFromUrl(initial?.url);
    if (code) stashReferral(code);
  } catch (err) {
    console.warn("[referral] native deep-link capture unavailable", err);
  }

  // 4) clipboard fallback — only readable while the app is focused, so it is
  //    strictly a backup for the deep link
  try {
    const { value } = await Clipboard.read();
    const code = clean(value);
    if (code && !pendingReferral()) stashReferral(code);
  } catch {
    // not permitted / unavailable: the deep link above already covers this
  }
}

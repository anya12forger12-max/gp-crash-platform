/**
 * Native bridge — 12 wrapped Capacitor functions with web fallbacks.
 *
 * 06_FRONTEND.md §Native bridge: every native capability is wrapped here so the
 * rest of the app never imports @capacitor/* directly. On the web (or in tests)
 * each function degrades to a sensible fallback instead of throwing.
 */

import { Capacitor } from "@capacitor/core";

export const isNative = (): boolean => Capacitor.isNativePlatform();

async function safe<T>(native: () => Promise<T>, fallback: () => T | Promise<T>): Promise<T> {
  if (!isNative()) return fallback();
  try {
    return await native();
  } catch {
    return fallback();
  }
}

// 1. Device ID / info
export async function getDeviceId(): Promise<string> {
  return safe(
    async () => {
      const { Device } = await import("@capacitor/device");
      const info = await Device.getId();
      return info.identifier;
    },
    () => `web-${navigator.userAgent.slice(0, 40)}`,
  );
}

export async function getDeviceInfo(): Promise<{ platform: string; model: string; osVersion: string }> {
  return safe(
    async () => {
      const { Device } = await import("@capacitor/device");
      const info = await Device.getInfo();
      return { platform: info.platform, model: info.model, osVersion: info.osVersion };
    },
    () => ({ platform: "web", model: navigator.userAgent, osVersion: navigator.userAgent }),
  );
}

// 2. Network status
export async function getNetworkStatus(): Promise<{ connected: boolean; connectionType: string }> {
  return safe(
    async () => {
      const { Network } = await import("@capacitor/network");
      const status = await Network.getStatus();
      return { connected: status.connected, connectionType: status.connectionType };
    },
    () => ({ connected: navigator.onLine, connectionType: navigator.onLine ? "wifi" : "none" }),
  );
}

export function onNetworkChange(cb: (status: { connected: boolean }) => void): () => void {
  // The native listener is added asynchronously. Without a disposed flag a
  // cleanup that runs before the dynamic import resolves removes nothing, and
  // the listener is then attached to a component that no longer exists.
  let disposed = false;
  // The event is the authoritative signal on the web: navigator.onLine is not
  // changed by a synthetic `offline`/`online` event, and browsers can fire the
  // event before their internal state settles. Native listeners below carry the
  // device's own status instead.
  const handler = (event: Event) => {
    if (!disposed) cb({ connected: event.type === "online" });
  };
  if (!isNative()) {
    window.addEventListener("online", handler);
    window.addEventListener("offline", handler);
    return () => {
      disposed = true;
      window.removeEventListener("online", handler);
      window.removeEventListener("offline", handler);
    };
  }
  let remove: (() => void) | null = null;
  void (async () => {
    try {
      const { Network } = await import("@capacitor/network");
      const handle = await Network.addListener("networkStatusChange", (s) => {
        if (!disposed) cb({ connected: s.connected });
      });
      if (disposed) {
        handle.remove();
        return;
      }
      remove = () => handle.remove();
    } catch {
      // no listener was registered, so there is nothing to clean up
    }
  })();
  return () => {
    disposed = true;
    remove?.();
    remove = null;
  };
}

// 3. Clipboard
export async function readClipboard(): Promise<string> {
  return safe(
    async () => {
      const { Clipboard } = await import("@capacitor/clipboard");
      const { value } = await Clipboard.read();
      return value ?? "";
    },
    async () => (navigator.clipboard ? await navigator.clipboard.readText() : ""),
  );
}

export async function writeClipboard(text: string): Promise<void> {
  return safe(
    async () => {
      const { Clipboard } = await import("@capacitor/clipboard");
      await Clipboard.write({ string: text });
    },
    async () => {
      if (navigator.clipboard) await navigator.clipboard.writeText(text);
    },
  );
}

// 4. Haptics
export async function hapticImpact(style: "light" | "medium" | "heavy" = "medium"): Promise<void> {
  if (!isNative()) return;
  try {
    const { Haptics, ImpactStyle } = await import("@capacitor/haptics");
    const styleMap = { light: ImpactStyle.Light, medium: ImpactStyle.Medium, heavy: ImpactStyle.Heavy };
    await Haptics.impact({ style: styleMap[style] });
  } catch {
    // no-op on web
  }
}

export async function hapticNotification(type: "success" | "warning" | "error" = "success"): Promise<void> {
  if (!isNative()) return;
  try {
    const { Haptics, NotificationType } = await import("@capacitor/haptics");
    const typeMap = { success: NotificationType.Success, warning: NotificationType.Warning, error: NotificationType.Error };
    await Haptics.notification({ type: typeMap[type] });
  } catch {
    // no-op on web
  }
}

// 5. Keyboard
export async function showKeyboard(): Promise<void> {
  if (!isNative()) return;
  try {
    const { Keyboard } = await import("@capacitor/keyboard");
    await Keyboard.show();
  } catch {
    // no-op
  }
}

export async function hideKeyboard(): Promise<void> {
  if (!isNative()) return;
  try {
    const { Keyboard } = await import("@capacitor/keyboard");
    await Keyboard.hide();
  } catch {
    // no-op
  }
}

// 6. Storage (Preferences)
export async function storageGet(key: string): Promise<string | null> {
  return safe(
    async () => {
      const { Preferences } = await import("@capacitor/preferences");
      const { value } = await Preferences.get({ key });
      return value;
    },
    () => localStorage.getItem(key),
  );
}

export async function storageSet(key: string, value: string): Promise<void> {
  return safe(
    async () => {
      const { Preferences } = await import("@capacitor/preferences");
      await Preferences.set({ key, value });
    },
    () => {
      localStorage.setItem(key, value);
    },
  );
}

export async function storageRemove(key: string): Promise<void> {
  return safe(
    async () => {
      const { Preferences } = await import("@capacitor/preferences");
      await Preferences.remove({ key });
    },
    () => {
      localStorage.removeItem(key);
    },
  );
}

// 7. App info
export async function getAppInfo(): Promise<{ name: string; version: string; build: string }> {
  return safe(
    async () => {
      const { App } = await import("@capacitor/app");
      const info = await App.getInfo();
      return { name: info.name, version: info.version, build: info.build };
    },
    () => ({ name: "Aviator", version: import.meta.env.VITE_APP_VERSION ?? "0.1.0", build: "web" }),
  );
}

// 8. Browser open. The APK must not offer an in-app browser for arbitrary
// links: a phishing page there shares the WebView's session storage. Only
// absolute HTTPS URLs are accepted, and native opens them in the system browser.
export function safeExternalUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || !url.hostname) return null;
    return url.toString();
  } catch {
    return null;
  }
}

export async function openBrowser(url: string): Promise<void> {
  const safeUrl = safeExternalUrl(url);
  if (!safeUrl) throw new Error("Only absolute HTTPS links may be opened");
  return safe(
    async () => {
      // Capacitor maps `_system` to the OS browser, outside the app WebView.
      window.open(safeUrl, "_system");
    },
    () => {
      window.open(safeUrl, "_blank", "noopener,noreferrer");
    },
  );
}

// 9. Status bar. `style` names the icon tone, not the page background:
// light icons belong on a dark page, dark icons on a light page.
export async function setStatusBarStyle(style: "light" | "dark"): Promise<void> {
  if (!isNative()) return;
  try {
    const { StatusBar, Style } = await import("@capacitor/status-bar");
    await StatusBar.setStyle({ style: style === "light" ? Style.Light : Style.Dark });
  } catch {
    // no-op
  }
}

/**
 * Advisory device signals available with the Capacitor plugins already in the
 * APK. These are *not* root/hooking detection and must never be presented as a
 * security control; see apps/mobile/HARDENING.md for the explicit limits.
 */
export interface NativeIntegritySignal {
  available: boolean;
  emulator: boolean;
  debuggableBuild: boolean;
}

export async function nativeIntegritySignal(): Promise<NativeIntegritySignal> {
  const unavailable: NativeIntegritySignal = { available: false, emulator: false, debuggableBuild: false };
  if (!isNative()) return unavailable;
  try {
    const [{ Device }, { App }] = await Promise.all([
      import("@capacitor/device"),
      import("@capacitor/app"),
    ]);
    const [device, app] = await Promise.all([Device.getInfo(), App.getInfo()]);
    return {
      available: true,
      emulator: device.isVirtual === true,
      debuggableBuild: /debug/i.test(app.build ?? ""),
    };
  } catch {
    return unavailable;
  }
}

// 10. Toast
export async function showToast(message: string, duration: "short" | "long" = "short"): Promise<void> {
  if (isNative()) {
    try {
      const { Toast } = await import("@capacitor/toast");
      await Toast.show({ text: message, duration: duration === "short" ? "short" : "long" });
      return;
    } catch {
      // fall through to web
    }
  }
  // web fallback: use a simple alert or custom toast
  console.info("[toast]", message);
}

// 11. Share
export async function shareContent(title: string, text: string, url?: string): Promise<void> {
  if (isNative()) {
    try {
      const { Share } = await import("@capacitor/share");
      await Share.share({ title, text, url });
      return;
    } catch {
      // fall through
    }
  }
  if (navigator.share) {
    await navigator.share({ title, text, url });
  }
}

// 12. App lifecycle
export function onAppResume(cb: () => void): () => void {
  // One named listener on both branches. The old web branch added an anonymous
  // function and then tried to remove a different one, so every mount leaked a
  // visibilitychange listener (and called cb after unmount).
  let disposed = false;
  const handler = () => {
    if (!disposed) cb();
  };
  if (!isNative()) {
    const visible = () => {
      if (document.visibilityState === "visible") handler();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", visible);
    };
  }
  let remove: (() => void) | null = null;
  void (async () => {
    try {
      const { App } = await import("@capacitor/app");
      const handle = await App.addListener("resume", handler);
      if (disposed) {
        handle.remove();
        return;
      }
      remove = () => handle.remove();
    } catch {
      // no listener was registered
    }
  })();
  return () => {
    disposed = true;
    remove?.();
    remove = null;
  };
}

/**
 * Android hardware back button. On the web Escape is the closest equivalent;
 * in the APK the Capacitor App plugin supplies the event. The same disposed
 * flag as `onAppResume` prevents a late listener from calling unmounted UI.
 */
export function onBackButton(cb: () => void): () => void {
  let disposed = false;
  if (!isNative()) {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !disposed) cb();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      disposed = true;
      window.removeEventListener("keydown", onKey);
    };
  }
  let remove: (() => void) | null = null;
  void (async () => {
    try {
      const { App } = await import("@capacitor/app");
      const handle = await App.addListener("backButton", () => {
        if (!disposed) cb();
      });
      if (disposed) {
        handle.remove();
        return;
      }
      remove = () => handle.remove();
    } catch {
      // no listener was registered
    }
  })();
  return () => {
    disposed = true;
    remove?.();
    remove = null;
  };
}

export async function exitApp(): Promise<void> {
  if (!isNative()) return;
  try {
    const { App } = await import("@capacitor/app");
    await App.exitApp();
  } catch {
    // a locked-down WebView may refuse; the app is already at its home screen
  }
}

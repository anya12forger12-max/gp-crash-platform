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
  const handler = () => {
    if (!disposed) cb({ connected: navigator.onLine });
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

// 8. Browser open
export async function openBrowser(url: string): Promise<void> {
  return safe(
    async () => {
      const { Browser } = await import("@capacitor/browser");
      await Browser.open({ url });
    },
    () => {
      window.open(url, "_blank");
    },
  );
}

// 9. Status bar
export async function setStatusBarStyle(style: "light" | "dark"): Promise<void> {
  if (!isNative()) return;
  try {
    const { StatusBar, Style } = await import("@capacitor/status-bar");
    await StatusBar.setStyle({ style: style === "light" ? Style.Light : Style.Dark });
  } catch {
    // no-op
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

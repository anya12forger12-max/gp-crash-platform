const KEY = "gp.customCursor";
export const CURSOR_SETTING_EVENT = "gp:cursor-setting";

/** Default on for fine pointers; coarse pointers and reduced motion opt out at render. */
export function getCursorEnabled(): boolean {
  try {
    return window.localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

export function setCursorEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(KEY, enabled ? "on" : "off");
  } catch {
    // Storage can be unavailable in private mode; the in-memory state still applies.
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CURSOR_SETTING_EVENT));
}

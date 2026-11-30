/**
 * Hardware-back policy for the APK (06_FRONTEND.md:96).
 *
 * The rule lives outside React so the ordering -- dialog, overlay, navigation,
 * double-press-to-exit -- can be tested without a WebView.
 */

export interface NativeBackInput {
  pathname: string;
  hasDialog: boolean;
  drawerOpen: boolean;
  notificationsOpen: boolean;
  rulesOpen: boolean;
  lastBackAt: number;
  now: number;
}

export type NativeBackAction =
  | { kind: "closeDialog" }
  | { kind: "closeOverlay" }
  | { kind: "navigateBack" }
  | { kind: "warn" }
  | { kind: "exit" };

export const DOUBLE_BACK_WINDOW_MS = 2_000;

export function decideNativeBack(input: NativeBackInput): NativeBackAction {
  if (input.hasDialog) return { kind: "closeDialog" };
  if (input.drawerOpen || input.notificationsOpen || input.rulesOpen) return { kind: "closeOverlay" };
  if (input.pathname !== "/lobby") return { kind: "navigateBack" };
  if (input.now - input.lastBackAt <= DOUBLE_BACK_WINDOW_MS) return { kind: "exit" };
  return { kind: "warn" };
}

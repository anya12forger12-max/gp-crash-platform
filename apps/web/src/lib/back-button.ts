/**
 * Android hardware-back priority: close the topmost transient surface first,
 * then navigate back, then ask once before leaving the app from Home.
 *
 * Kept pure so the ordering can be tested without a WebView or Capacitor.
 */
export const DOUBLE_BACK_WINDOW_MS = 2500;

export interface BackState {
  commandOpen: boolean;
  notificationsOpen: boolean;
  drawerOpen: boolean;
  path: string;
  /** React Router keeps a history index; 0 means there is nowhere to go back to. */
  historyIndex: number;
}

export type BackAction =
  | "close-command"
  | "close-notifications"
  | "close-drawer"
  | "back"
  | "home"
  | "exit-confirm"
  | "exit";

export function resolveBackAction(
  state: BackState,
  now: number,
  lastHomePressAt: number,
): { action: BackAction; lastHomePressAt: number } {
  if (state.commandOpen) return { action: "close-command", lastHomePressAt };
  if (state.notificationsOpen) return { action: "close-notifications", lastHomePressAt };
  if (state.drawerOpen) return { action: "close-drawer", lastHomePressAt };
  if (state.historyIndex > 0) return { action: "back", lastHomePressAt };
  if (state.path !== "/") return { action: "home", lastHomePressAt };
  if (now - lastHomePressAt < DOUBLE_BACK_WINDOW_MS) return { action: "exit", lastHomePressAt: 0 };
  return { action: "exit-confirm", lastHomePressAt: now };
}

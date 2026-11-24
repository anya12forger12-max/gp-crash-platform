import type { AppDispatch } from "../app/store.js";
import { sessionCleared } from "../app/store.js";
import { endpoints } from "../api/client.js";

/**
 * Logout must revoke the session on the server, not just forget the token on
 * this device. A stolen refresh token would otherwise keep working after the
 * player thought they were signed out.
 *
 * The local state is cleared in `finally`: an offline or already-expired token
 * must never trap the player on a screen they can no longer use.
 */
export async function logoutSession(dispatch: AppDispatch): Promise<void> {
  try {
    await endpoints.logout();
  } catch {
    // Best effort on the wire, authoritative on the device.
  } finally {
    dispatch(sessionCleared());
  }
}

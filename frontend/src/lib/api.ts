/**
 * Base URL of the backend when the app is not served from the same origin.
 *
 * The web build is served by the backend's nginx edge, so it runs
 * same-origin. The Android/Capacitor build runs on https://localhost and has
 * no local backend, so it must be built with VITE_API_BASE pointing at the
 * deployed server (e.g. https://aviator.example.com).
 */
export const API_BASE: string = (import.meta.env.VITE_API_BASE ?? "").replace(/\/+$/, "");

export function apiUrl(path: string): string {
  return API_BASE ? `${API_BASE}${path}` : path;
}

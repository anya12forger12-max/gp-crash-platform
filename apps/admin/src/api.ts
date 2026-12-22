import type { AdminRootState, AdminRole } from "./admin-store.js";

const BASE = import.meta.env.VITE_API_URL ?? "";

let token: string | null = null;
export function setAdminToken(t: string | null) { token = t; }

let onUnauthorized: (() => void) | null = null;
export function setAdminUnauthorized(fn: () => void) { onUnauthorized = fn; }
let unauthorizedNotice = false;
/** True once per login screen mount after a privileged request expired. */
export function consumeAdminUnauthorizedNotice(): boolean {
  const notice = unauthorizedNotice;
  unauthorizedNotice = false;
  return notice;
}

export async function adminApi<T>(path: string, opts: { method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE"; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method: opts.method ?? "GET",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...opts.headers,
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  const parsed = text ? (JSON.parse(text) as { data?: T; error?: { code: string; message: string } }) : {};
  if (!res.ok) {
    if (res.status === 401 && token) {
      // A 15-minute admin token can expire while the console is open. Clear
      // the local authority so Gate stops rendering privileged pages; the
      // login screen then explains why the operator was signed out.
      unauthorizedNotice = true;
      onUnauthorized?.();
    }
    throw new Error(parsed.error?.message ?? `Request failed (${res.status})`);
  }
  return (parsed.data ?? (parsed as unknown)) as T;
}

/**
 * Re-enter the authenticator code immediately before a privileged action.
 * The login TOTP proves who signed in 15 minutes ago; it cannot authorise a
 * withdrawal, config change or bundle activation on its own.
 */
export async function stepUpTotp(): Promise<string> {
  const code = window.prompt("Enter your current 6-digit TOTP code to confirm this action")?.trim() ?? "";
  if (!/^\d{6}$/.test(code)) throw new Error("A valid 6-digit TOTP code is required");
  return code;
}

/** Role matrix from 02_API.md / 06_FRONTEND.md Part 5. */
export function can(roles: AdminRole[], role: AdminRole | null): boolean {
  return role !== null && roles.includes(role);
}

export const ADMIN_PAGES = [
  { path: "/", label: "Overview", roles: ["superadmin", "finance", "risk", "support"] as AdminRole[] },
  { path: "/exposure", label: "Live Exposure", roles: ["risk", "superadmin"] as AdminRole[] },
  { path: "/withdrawals", label: "Withdrawals", roles: ["finance", "superadmin"] as AdminRole[] },
  { path: "/risk", label: "Risk Flags", roles: ["risk", "superadmin"] as AdminRole[] },
  { path: "/users", label: "Users", roles: ["support", "risk", "finance", "superadmin"] as AdminRole[] },
  { path: "/support", label: "Support", roles: ["support", "risk", "superadmin"] as AdminRole[] },
  { path: "/config", label: "Config", roles: ["superadmin"] as AdminRole[] },
  { path: "/bundles", label: "OTA Bundles", roles: ["superadmin"] as AdminRole[] },
  { path: "/audit", label: "Audit Log", roles: ["superadmin"] as AdminRole[] },
  { path: "/personalization-analytics", label: "Personalization Analytics", roles: ["superadmin"] as AdminRole[] },
] as const;

export type { AdminRootState };

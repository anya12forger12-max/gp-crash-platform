import type { AdminRootState, AdminRole } from "./admin-store.js";

const BASE = import.meta.env.VITE_API_URL ?? "";

let token: string | null = null;
export function setAdminToken(t: string | null) { token = t; }

export async function adminApi<T>(path: string, opts: { method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE"; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method: opts.method ?? "GET",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  const parsed = text ? (JSON.parse(text) as { data?: T; error?: { code: string; message: string } }) : {};
  if (!res.ok) {
    throw new Error(parsed.error?.message ?? `Request failed (${res.status})`);
  }
  return (parsed.data ?? (parsed as unknown)) as T;
}

/** Role matrix from 02_API.md / 06_FRONTEND.md Part 5. */
export function can(roles: readonly AdminRole[], role: AdminRole | null): boolean {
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
] as const;

export type { AdminRootState };

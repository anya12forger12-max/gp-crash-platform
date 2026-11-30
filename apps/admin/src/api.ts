import type { AdminLoginPayload, AdminRootState, AdminRole } from "./admin-store.js";

const BASE = import.meta.env.VITE_API_URL ?? "";

/** Server envelope for login: identity is nested under `admin`, not flattened. */
export type AdminLoginResponse = AdminLoginPayload & {
  tokenType?: string;
};

let token: string | null = null;
export function setAdminToken(t: string | null) { token = t; }

/** Typed error so callers can show a status without parsing an HTML error page. */
export class AdminApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AdminApiError";
  }
}

/** Server-supplied text can contain markup from a proxy; never render it raw. */
function sanitizeMessage(message: unknown, status: number): string {
  if (typeof message !== "string" || !message.trim()) return `Request failed (${status})`;
  const cleaned = message
    .replace(/<[^>]*>/g, " ")
    // strip control characters without a regex literal (no-control-regex)
    .split("")
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
  return cleaned || `Request failed (${status})`;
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
  const contentType = res.headers.get("content-type") ?? "";
  const isJson = /application\/(?:[\w.+-]+\+)?json/i.test(contentType);
  const text = await res.text();

  let parsed: { data?: T; error?: { code: string; message: string } } = {};
  if (isJson && text) {
    try {
      parsed = JSON.parse(text) as typeof parsed;
    } catch {
      // A malformed JSON body is not an exception to crash the dashboard with.
      parsed = {};
    }
  }

  if (!res.ok) {
    // The old code called JSON.parse unconditionally: an HTML 502 from nginx
    // threw SyntaxError, which no action handler caught, so the dashboard
    // appeared to do nothing. Errors are now typed and always have a message.
    throw new AdminApiError(
      res.status,
      parsed.error?.code ?? "REQUEST_FAILED",
      sanitizeMessage(parsed.error?.message, res.status),
    );
  }
  if (!isJson || !text) {
    throw new AdminApiError(res.status, "INVALID_RESPONSE", `Expected a JSON answer from ${path} (status ${res.status}).`);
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

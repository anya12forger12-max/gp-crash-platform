/**
 * Admin & Risk shared contract (02_API.md L119-133, L165-169;
 * OPENCODE_ADMIN_FINANCIAL_SECURITY_PROMPT.md §2 RBAC matrix).
 *
 * The api-gateway verifies admin tokens with `ADMIN_JWT_SECRET` and the
 * admin-risk service issues + enforces them, so the role list, the token
 * `type` discriminator and the claim shape live here to keep both ends in sync.
 */

/** `type` claim that distinguishes an admin token from a player access token. */
export const ADMIN_TOKEN_TYPE = "admin_access";

/** Issuer claim on every admin token (player tokens use no issuer). */
export const ADMIN_TOKEN_ISSUER = "gp-admin";

/**
 * Admin roles, ordered by privilege. Per-endpoint requirements are in
 * 02_API.md; `superadmin` is always allowed alongside the listed role.
 */
export const ADMIN_ROLES = ["superadmin", "finance", "risk", "support"] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

/** Which roles may call a given admin endpoint (02_API.md column "role"). */
export const ADMIN_ENDPOINT_ROLES = {
  dashboard: ["superadmin", "finance", "risk", "support"],
  exposure: ["superadmin", "risk"],
  withdrawals: ["superadmin", "finance"],
  riskFlags: ["superadmin", "risk"],
  users: ["superadmin", "support", "risk", "finance"],
  userStatus: ["superadmin", "risk"],
  config: ["superadmin"],
  bundles: ["superadmin"],
  auditLog: ["superadmin"],
} as const satisfies Record<string, readonly AdminRole[]>;

/** Claims carried by an admin access token (HS256, signed with ADMIN_JWT_SECRET). */
export interface AdminTokenClaims {
  /** Admin UUID — `sub` in the JWT. */
  sub: string;
  /** Discriminates admin tokens from player tokens. */
  type: typeof ADMIN_TOKEN_TYPE;
  role: AdminRole;
  /**
   * SHA-256 of `"<ip>\0<user-agent>"` captured at login, so a stolen token is
   * only replayable from the same client. Re-verified by admin-risk.
   */
  fp: string;
  /** Issued-at / expiry (seconds) and the `gp-admin` issuer. */
  iat: number;
  exp: number;
  iss: typeof ADMIN_TOKEN_ISSUER;
}

export function isAdminRole(value: unknown): value is AdminRole {
  return typeof value === "string" && (ADMIN_ROLES as readonly string[]).includes(value);
}

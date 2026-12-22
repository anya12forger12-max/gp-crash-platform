import { z } from "zod";
import { DEFAULT_TRUSTED_PROXIES, operatorEnvFields, operatorEnvGuards } from "@gp/config";

/**
 * Admin & Risk service env: base (DB, Redis, SERVICE_TOKEN) plus the admin
 * JWT secret (15-min expiry, IP + User-Agent binding) and peer service URLs
 * the admin dashboard aggregates from (auth, wallet, game, payment, ota).
 * `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` / `SEED_ADMIN_TOTP_SECRET` seed the
 * initial superadmin row; the TOTP secret must be operator-supplied so it can be
 * enrolled in an authenticator before first login.
 *
 * Network isolation of the admin surface (VPN ranges / IP allowlist) is a
 * reverse-proxy concern, not an app flag — see OPENCODE_ADMIN_FINANCIAL_SECURITY
 * _PROMPT.md §2.2 ("strict Nginx IP allowlists: allow 10.0.0.0/8; deny all").
 */
export const adminRiskEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production", "staging"]).default("development"),
  // 3011: 3010 belongs to the realtime gateway. Both defaulted to 3010, so the two
  // could not run on one host.
  PORT: z.coerce.number().int().positive().default(3011),
  DATABASE_URL: z.string().min(1).url(),
  REDIS_URL: z.string().min(1).url(),
  SERVICE_TOKEN: z.string().min(16),
  ADMIN_JWT_SECRET: z.string().min(16),
  ADMIN_JWT_TTL_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),
  SEED_ADMIN_EMAIL: z.string().email().optional(),
  SEED_ADMIN_PASSWORD: z.string().min(8).optional(),
  // Login requires a TOTP code. A server-generated secret was written to the DB
  // but never exposed, so the seeded superadmin could not authenticate. Require
  // the operator to supply the base32 secret (at least 32 chars = 20 bytes).
  SEED_ADMIN_TOTP_SECRET: z.string().min(32).optional(),
  AUTH_URL: z.string().url().optional(),
  WALLET_URL: z.string().url().optional(),
  GAME_URL: z.string().url().optional(),
  PAYMENT_URL: z.string().url().optional(),
  OTA_URL: z.string().url().optional(),
  SUPPORT_URL: z.string().url().optional(),
  /** Personalization service, for aggregate admin analytics only. */
  PERSONALIZATION_URL: z.string().url().optional(),
  /**
   * Responsible-gaming service. The admin console uses its internal
   * attestation routes to show and record the outcome of an age/KYC check; the
   * service token authenticates the hop, and admin-risk enforces the RBAC and
   * step-up rules before calling it.
   */
  RESPONSIBLE_GAMING_URL: z.string().url().optional(),
  /** Peers allowed to set X-Forwarded-*; the gateway is one of them. */
  TRUSTED_PROXY_IPS: z.string().default(DEFAULT_TRUSTED_PROXIES),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  // Opt-in operator settlement bridge (17_OPERATOR_INTEGRATION.md). Defaults
  // keep every existing deployment fail-closed; a partial config is rejected
  // by the shared refinement below.
  ...operatorEnvFields.shape,
}).superRefine(operatorEnvGuards);

export type AdminRiskEnv = z.output<typeof adminRiskEnvSchema>;
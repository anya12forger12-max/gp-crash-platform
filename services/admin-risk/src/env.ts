import { z } from "zod";

/**
 * Admin & Risk service env: base (DB, Redis, SERVICE_TOKEN) plus the admin
 * JWT secret (15-min expiry, IP + User-Agent binding) and peer service URLs
 * the admin dashboard aggregates from (auth, wallet, game, payment, ota).
 * `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` seed the initial superadmin row.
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
  /**
   * Peers allowed to supply X-Real-IP / X-Forwarded-For. Admin tokens bind to
   * the client address and every action is hashed into the audit trail with it;
   * trusting those headers from any caller made both controls spoofable.
   */
  // Loopback for local tooling, plus the Docker bridge CIDR nginx connects
  // from. Only the immediate peer is CIDR-matched, never a forwarding header.
  TRUSTED_PROXY_IPS: z.string().default("127.0.0.1,::1,::ffff:127.0.0.1,172.16.0.0/12"),
  SEED_ADMIN_EMAIL: z.string().email().optional(),
  SEED_ADMIN_PASSWORD: z.string().min(8).optional(),
  AUTH_URL: z.string().url().optional(),
  WALLET_URL: z.string().url().optional(),
  GAME_URL: z.string().url().optional(),
  PAYMENT_URL: z.string().url().optional(),
  OTA_URL: z.string().url().optional(),
  SUPPORT_URL: z.string().url().optional(),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export type AdminRiskEnv = z.output<typeof adminRiskEnvSchema>;
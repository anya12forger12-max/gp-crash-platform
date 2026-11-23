import { z } from "zod";

/**
 * OTA bundle registry env. Bundles themselves live in object storage; this
 * service only stores metadata and checksums, and decides which bundle a given
 * wrapper version should be offered.
 */
export const otaEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production", "staging"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3009),
  DATABASE_URL: z.string().min(1).url(),
  REDIS_URL: z.string().min(1).url(),
  SERVICE_TOKEN: z.string().min(16),
  CDN_BASE_URL: z.string().url(),
  /**
   * Direct APK download URL returned when the wrapper is too old to run any
   * published bundle. Empty disables the signal (e.g. in tests); a real
   * deployment must set it, otherwise the client has nowhere to send users
   * whose native shell needs upgrading.
   */
  APK_DOWNLOAD_URL: z.union([z.string().url(), z.literal("")]).default(""),
  /** Refuse to register a bundle whose checksum is not 64 hex chars. */
  REQUIRE_BUNDLE_CHECKSUM: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  RATELIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(120),
  RATELIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export type OtaEnv = z.output<typeof otaEnvSchema>;

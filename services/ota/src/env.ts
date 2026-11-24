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
<<<<<<< HEAD
   * Direct APK download URL returned to clients whose native shell is too old
   * to run a published bundle. Empty disables the download link in tests; a
   * real deployment must set an HTTPS URL or blocked players have no upgrade
   * path. The client independently rejects non-HTTPS links.
   */
  APK_DOWNLOAD_URL: z
    .union([z.string().url(), z.literal("")])
    .default("")
    .refine((value) => {
      if (!value) return true;
      try {
        return new URL(value).protocol === "https:";
      } catch {
        return false;
      }
    }, "APK_DOWNLOAD_URL must use HTTPS"),
=======
   * PEM-encoded EC P-256 private key used to sign the public version notice.
   * The matching SPKI public key is pinned into the web/native asset at build
   * time (VITE_OTA_PUBLIC_KEY). There is no default: a service without a key
   * cannot start, and a client without the pinned key refuses every update.
   */
  OTA_SIGNING_PRIVATE_KEY: z.string().min(1),
>>>>>>> 7ad1caa (chore: consolidate security and platform fixes across services and extensions)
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

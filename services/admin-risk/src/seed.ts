import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";

import type { AdminRiskEnv } from "./env.js";
import type { AdminRiskRepository } from "./repo.js";
import { fromBase32 } from "./totp.js";

type SeedEnv = Pick<AdminRiskEnv, "SEED_ADMIN_EMAIL" | "SEED_ADMIN_PASSWORD" | "SEED_ADMIN_TOTP_SECRET">;
type SeedLog = { info: (obj: Record<string, unknown>, message: string) => void };
type SeedDeps = {
  newId?: () => string;
  hashPassword?: (password: string) => Promise<string>;
};

/** Validate and canonicalise the operator-supplied TOTP shared secret. */
export function normalizeSeedTotpSecret(value: string | undefined): string | null {
  if (!value) return null;
  const secret = value.trim().toUpperCase();
  // fromBase32 rejects invalid characters; length is the other half of RFC 4226's
  // "at least 20 bytes" recommendation. The existing test helper's generated
  // secrets are 32 chars, so this does not narrow the supported format.
  if (fromBase32(secret).length < 20) {
    throw new Error("SEED_ADMIN_TOTP_SECRET must decode to at least 20 bytes (32 base32 characters)");
  }
  return secret;
}

/**
 * Seed the first superadmin from environment values. The TOTP secret is supplied
 * by the operator so it can be entered into an authenticator before the service
 * starts; generating it here produced an admin nobody could log in as.
 */
export async function seedSuperAdmin(
  repo: AdminRiskRepository,
  env: SeedEnv,
  log: SeedLog,
  deps: SeedDeps = {},
): Promise<void> {
  if (!env.SEED_ADMIN_EMAIL || !env.SEED_ADMIN_PASSWORD) return;

  const secret = normalizeSeedTotpSecret(env.SEED_ADMIN_TOTP_SECRET);
  if (!secret) {
    throw new Error("SEED_ADMIN_TOTP_SECRET is required when SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD are set");
  }

  const email = env.SEED_ADMIN_EMAIL.toLowerCase().trim();
  const existing = await repo.findByEmail(email);
  if (existing) return;

  const newId = deps.newId ?? randomUUID;
  const hashPassword = deps.hashPassword ?? ((password: string) => bcrypt.hash(password, 10));
  await repo.createAdmin({
    id: newId(),
    email,
    passwordHash: await hashPassword(env.SEED_ADMIN_PASSWORD),
    role: "superadmin",
    totpSecret: secret,
  });
  // Never log the secret or a current code; the operator already has both.
  log.info({ event: "admin_seeded", email }, "superadmin seeded from environment");
}

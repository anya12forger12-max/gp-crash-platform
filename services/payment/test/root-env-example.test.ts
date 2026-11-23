import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { paymentEnvSchema } from "../src/env.js";
import { authEnvSchema } from "../../auth/src/env.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** Minimal .env reader: enough for the template, which has no interpolation. */
function rootTemplate(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(join(ROOT, ".env.example"), "utf8").split("\n")) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (match?.[1]) out[match[1]] = match[2]!.replace(/^["']|["']$/g, "");
  }
  return out;
}

/**
 * The root template is the documented `cp .env.example .env` path. If a required
 * key is missing or named differently from the schema, every static gate passes
 * and the deployed service crash-loops on startup.
 */
describe("root environment template", () => {
  const env = rootTemplate();

  it("names payment's webhook, confirmation and payout settings as the schema does", () => {
    expect(env).toMatchObject({
      CRYPTO_WEBHOOK_SECRET: expect.any(String),
      FIAT_WEBHOOK_SECRET: expect.any(String),
      CRYPTO_CONFIRMATIONS: expect.any(String),
      PAYOUT_API_URL: expect.any(String),
      PAYOUT_API_TOKEN: expect.any(String),
    });
    for (const legacy of ["CRYPTO_PROVIDER_WEBHOOK_SECRET", "FIAT_PROVIDER_WEBHOOK_SECRET", "DEPOSIT_CONFIRMATIONS"]) {
      expect(env).not.toHaveProperty(legacy);
    }
    expect(paymentEnvSchema.safeParse(env).success).toBe(true);
  });

  it("contains the auth service's mandatory reset-OTP key", () => {
    expect(authEnvSchema.safeParse(env).success).toBe(true);
  });
});

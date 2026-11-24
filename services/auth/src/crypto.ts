import bcrypt from "bcryptjs";
import { createHmac, randomInt, randomUUID } from "node:crypto";

const BCRYPT_ROUNDS = 10;

/** Hash a plaintext password (bcrypt, per 05_SERVICE_LOGIC.md). */
export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

/**
 * Deterministic HMAC of a 6-digit OTP so raw codes are never stored
 * (03_DATABASE.md password_resets.otp_hash). The key comes from configuration:
 * a built-in constant would turn a database leak into an offline brute force
 * of every outstanding reset code.
 */
export function hashOtp(code: string, key = process.env.OTP_HMAC_SECRET): string {
  if (!key && process.env.NODE_ENV === "production") {
    throw new Error("OTP_HMAC_SECRET is required in production");
  }
  return createHmac("sha256", key ?? "gp:otp").update(code).digest("hex");
}

export function generateOtp(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function newUuid(): string {
  return randomUUID();
}
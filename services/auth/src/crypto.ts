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

const OTP_KEY = "gp:otp";

/** Deterministic HMAC of a 6-digit OTP so raw codes are never stored (03_DATABASE.md password_resets.otp_hash). */
export function hashOtp(code: string): string {
  return createHmac("sha256", OTP_KEY).update(code).digest("hex");
}

export function generateOtp(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function newUuid(): string {
  return randomUUID();
}
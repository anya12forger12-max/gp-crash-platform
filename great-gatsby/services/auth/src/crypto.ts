import { createHash, randomBytes } from "node:crypto";
import argon2 from "argon2";

export const HASH_ROUNDS = 12;

/** Hash a plaintext password with argon2id. */
export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 2 ** 16, // 64 MiB
    timeCost: 3,
    parallelism: 1,
    hashLength: 32,
  } as Parameters<typeof argon2.hash>[1]);
}

/** Verify a plaintext password against an argon2 hash. */
export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

/** Generate a secure random refresh token. */
export function generateRefreshToken(): string {
  return randomBytes(32).toString("hex");
}

/** Hash a refresh token before storing it (we never store plaintext tokens). */
export async function hashRefreshToken(token: string): Promise<string> {
  return createHash("sha256").update(token).digest("hex");
}

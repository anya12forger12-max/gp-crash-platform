import { createHmac } from "node:crypto";

/**
 * Time-based One-Time Password (TOTP) per RFC 6238.
 * Generates 6-digit codes valid for 30-second windows.
 */
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;
export const TOTP_STEP_MS = TOTP_PERIOD_SECONDS * 1000;

/**
 * Generate a random Base32-encoded TOTP secret (160 bits = 32 chars Base32).
 */
export function generateTOTPSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return base32Encode(bytes);
}

/**
 * Compute the TOTP code for a given secret and time step.
 */
export function computeTOTP(secret: string, now: number = Date.now()): string {
  const key = base32Decode(secret);
  const counter = BigInt(Math.floor(now / 1000 / TOTP_PERIOD_SECONDS));
  const counterBuf = counterToBuffer(counter);
  const hmac = createHmac("sha1", key).update(counterBuf).digest();
  return truncateHMAC(hmac);
}

/**
 * Verify a TOTP code against a secret, allowing a small clock drift window.
 *
 * Returns the matched 30-second step (not just a boolean) so callers can claim
 * that step exactly once: without the step, a valid code can be replayed for
 * the whole ±1-step window (~90 seconds).
 */
export function verifyTOTPStep(secret: string, code: string, now: number = Date.now()): number | null {
  const currentStep = Math.floor(now / TOTP_STEP_MS);
  for (let offset = -1; offset <= 1; offset++) {
    const step = currentStep + offset;
    if (timingSafeEqual(computeTOTP(secret, step * TOTP_STEP_MS), code)) return step;
  }
  return null;
}

/** Boolean form retained for callers that do not need replay protection. */
export function verifyTOTP(secret: string, code: string, now: number = Date.now()): boolean {
  return verifyTOTPStep(secret, code, now) !== null;
}

/** Generate a Google Authenticator-compatible otpauth:// URL. */
export function totpURL(secret: string, username: string, issuer = "Gaming Platform"): string {
  const encodedIssuer = encodeURIComponent(issuer);
  const encodedUser = encodeURIComponent(username);
  return `otpauth://totp/${encodedIssuer}:${encodedUser}?secret=${secret}&issuer=${encodedIssuer}`;
}

// ---------- Base32 (RFC 4648) ----------

const BASE32_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Encode(bytes: Uint8Array): string {
  let result = "";
  let bits = 0;
  let value = 0;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]!;
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      result += BASE32_CHARS[(value >> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    result += BASE32_CHARS[(value << (5 - bits)) & 31];
  }
  return result;
}

function base32Decode(secret: string): Uint8Array {
  const clean = secret.toUpperCase().replace(/=+$/, "");
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of clean) {
    const idx = BASE32_CHARS.indexOf(char);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(bytes);
}

function counterToBuffer(counter: bigint): Buffer {
  const buf = Buffer.alloc(8);
  for (let i = 7; i >= 0; i--) {
    buf[i] = Number(counter & 0xffn);
    counter >>= 8n;
  }
  return buf;
}

function truncateHMAC(hmac: Buffer): string {
  const offset = hmac[19]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  const otp = binary % 10 ** TOTP_DIGITS;
  return otp.toString().padStart(TOTP_DIGITS, "0");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

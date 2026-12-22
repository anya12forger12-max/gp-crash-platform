import { createHmac, randomBytes } from "node:crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** RFC 4648 base32 (no padding). Used for TOTP shared secrets. */
export function toBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** RFC 4648 base32 decode; throws on any character outside the alphabet. */
export function fromBase32(input: string): Uint8Array {
  const clean = input.toUpperCase().replace(/=+$/, "").replace(/\s/g, "");
  const bytes = new Uint8Array(Math.floor((clean.length * 5) / 8));
  let bits = 0;
  let value = 0;
  let pos = 0;
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error(`TOTP secret contains invalid base32 char: ${ch}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes[pos++] = (value >>> (bits - 8)) & 0xff;
      bits -= 8;
    }
  }
  return bytes;
}

/** Generate a cryptographically-random 20-byte TOTP secret (RFC 4226 recommends ≥ 20 bytes). */
export function generateTotpSecret(): string {
  return toBase32(randomBytes(20));
}

const TOTP_TIME_STEP_MS = 30_000;
const TOTP_DIGITS = 6;

function hmacSha1(key: Uint8Array, message: Uint8Array): Uint8Array {
  return new Uint8Array(createHmac("sha1", key).update(message).digest());
}

/** RFC 6238 counter-mode HOTP value for a given 64-bit counter. */
function hotp(secretBytes: Uint8Array, counter: bigint): string {
  const counterBuf = new Uint8Array(8);
  for (let i = 7; i >= 0; i--) {
    counterBuf[i] = Number(counter & 0xffn);
    counter >>= 8n;
  }
  const hmac = hmacSha1(secretBytes, counterBuf);
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) | ((hmac[offset + 1]! & 0xff) << 16) | ((hmac[offset + 2]! & 0xff) << 8) | (hmac[offset + 3]! & 0xff);
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

/** TOTP code for the current (or a shifted) time step. Now in ms. */
export function totp(secret: string, nowMs = Date.now(), stepOffset = 0): string {
  const counter = BigInt(Math.floor(nowMs / TOTP_TIME_STEP_MS) + stepOffset);
  return hotp(fromBase32(secret), counter);
}

export interface TotpVerifyOptions {
  /** Number of steps on each side of the current one to accept (default 1). */
  window?: number;
  nowMs?: number;
}

/** Timing-safe windowed TOTP verification against the current time step. */
export function verifyTotp(secret: string, code: string, options: TotpVerifyOptions = {}): boolean {
  const { window = 1, nowMs = Date.now() } = options;
  if (!/^\d{6}$/.test(code)) return false;
  const actualKey = fromBase32(secret);
  for (let offset = -window; offset <= window; offset++) {
    const candidate = hotp(actualKey, BigInt(Math.floor(nowMs / TOTP_TIME_STEP_MS) + offset));
    if (candidate.length === code.length) {
      const a = createHmac("sha256", candidate).digest();
      const b = createHmac("sha256", code).digest();
      if (a.equals(b)) return true;
    }
  }
  return false;
}
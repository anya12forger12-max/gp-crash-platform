import { describe, it, expect } from "vitest";
import { toBase32, fromBase32, generateTotpSecret, totp, verifyTotp } from "../src/totp.js";

describe("base32", () => {
  it("round-trips bytes", () => {
    const bytes = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04, 0xff]);
    const enc = toBase32(bytes);
    const dec = fromBase32(enc);
    expect(Buffer.from(dec)).toEqual(Buffer.from(bytes));
  });

  it("rejects invalid characters", () => {
    expect(() => fromBase32("A1!")).toThrow();
  });

  it("generates 32-char (160-bit) secrets", () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
  });
});

describe("totp", () => {
  it("is deterministic for a fixed time step", () => {
    const secret = generateTotpSecret();
    const now = Date.now();
    expect(totp(secret, now)).toBe(totp(secret, now));
  });

  it("accepts the previous, current and next step in the verification window", () => {
    const secret = generateTotpSecret();
    const now = Date.now();
    const at = (offset: number) => totp(secret, now, offset);
    expect(verifyTotp(secret, at(0), { nowMs: now })).toBe(true);
    expect(verifyTotp(secret, at(-1), { nowMs: now })).toBe(true);
    expect(verifyTotp(secret, at(1), { nowMs: now })).toBe(true);
  });

  it("rejects a code outside the window and a stale code", () => {
    const secret = generateTotpSecret();
    const now = Date.now();
    expect(verifyTotp(secret, totp(secret, now, 3), { nowMs: now })).toBe(false);
    expect(verifyTotp(secret, "123456", { nowMs: now })).toBe(false);
    expect(verifyTotp(secret, "abcxyz", { nowMs: now })).toBe(false);
  });
});
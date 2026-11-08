import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { hashPassword, verifyPassword, generateRefreshToken, hashRefreshToken } from "../src/crypto.js";

describe("crypto", () => {
  it("hashPassword and verifyPassword round-trip", async () => {
    const hash = await hashPassword("s3cr3t-pa$$w0rd");
    expect(typeof hash).toBe("string");
    expect(hash.length).toBeGreaterThan(0);

    const valid = await verifyPassword("s3cr3t-pa$$w0rd", hash);
    expect(valid).toBe(true);

    const invalid = await verifyPassword("wrong-password", hash);
    expect(invalid).toBe(false);
  });

  it("generateRefreshToken produces a hex string", () => {
    const token = generateRefreshToken();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
  });

  it("hashRefreshToken produces a sha256 hex digest", async () => {
    const token = generateRefreshToken();
    const hash = await hashRefreshToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toBe(token);
  });

  it("different passwords produce different hashes", async () => {
    const hash1 = await hashPassword("password-one");
    const hash2 = await hashPassword("password-two");
    expect(hash1).not.toBe(hash2);
  });

  it("same password produces different hashes (salted)", async () => {
    const hash1 = await hashPassword("same-password");
    const hash2 = await hashPassword("same-password");
    expect(hash1).not.toBe(hash2);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash, generateKeyPairSync, sign, webcrypto } from "node:crypto";

import {
  canonicalSignedPayload,
  isSha256,
  OtaVerificationError,
  verifyOtaUpdate,
  type OtaUpdateNotice,
} from "../src/api/ota-integrity.js";

/**
 * The point of the signature is that a notice from a compromised/public version
 * endpoint cannot choose its own bundle. These tests exercise the whole client
 * path: pinned public key -> signature -> HTTPS fetch -> SHA-256 of the bytes.
 */

const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const publicKeySpkiBase64 = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const subtle = webcrypto.subtle as unknown as Crypto["subtle"];

const bundleBytes = new TextEncoder().encode("this is the signed bundle");
const bundle = Uint8Array.from(bundleBytes).buffer as ArrayBuffer;
const checksum = createHash("sha256").update(bundleBytes).digest("hex");

function signedNotice(over: Partial<OtaUpdateNotice> = {}): OtaUpdateNotice {
  const notice: OtaUpdateNotice = {
    updateAvailable: true,
    version: "1.2.3",
    bundleUrl: "https://cdn.example.test/1.2.3.zip",
    checksum,
    ...over,
  };
  const signature = sign("sha256", Buffer.from(canonicalSignedPayload(notice), "utf8"), {
    key: keys.privateKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return { ...notice, signature };
}

const verify = (notice: OtaUpdateNotice, fetchBundle = async () => bundle) =>
  verifyOtaUpdate(notice, { publicKeySpkiBase64, subtle, fetchBundle });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("OTA bundle verification", () => {
  it("accepts a genuine bundle with a valid signature and digest", async () => {
    const result = await verify(signedNotice());
    expect(result.version).toBe("1.2.3");
    expect(result.checksum).toBe(checksum);
    expect(new Uint8Array(result.bundle)).toEqual(new Uint8Array(bundle));
    expect(isSha256(result.checksum)).toBe(true);
  });

  it("rejects a tampered bundle whose bytes no longer match the signed digest", async () => {
    const tampered = Uint8Array.from(new TextEncoder().encode("attacker controlled code")).buffer as ArrayBuffer;
    await expect(verify(signedNotice(), async () => tampered)).rejects.toThrow(/checksum does not match/);
  });

  it("rejects a missing, malformed or invalid signature", async () => {
    const base = signedNotice();
    const { signature: _signature, ...withoutSignature } = base;
    await expect(verify(withoutSignature)).rejects.toThrow(/no signature/);
    await expect(verify({ ...base, signature: "deadbeef" })).rejects.toThrow(/wrong length/);
    await expect(verify({ ...base, signature: Buffer.alloc(64).toString("base64url") })).rejects.toThrow(
      /signature is invalid/,
    );
  });

  it("rejects metadata rewritten by an attacker, even with a matching bundle digest", async () => {
    const base = signedNotice();
    await expect(
      verify({ ...base, bundleUrl: "https://evil.example/1.2.3.zip" }),
    ).rejects.toThrow(/signature is invalid/);
    await expect(verify({ ...base, version: "9.9.9" })).rejects.toThrow(/signature is invalid/);
    await expect(verify({ ...base, checksum: "a".repeat(64) })).rejects.toThrow(/signature is invalid/);
  });

  it("fails closed when the bundle fetch fails or returns a non-HTTPS URL", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    await expect(
      verifyOtaUpdate(signedNotice(), { publicKeySpkiBase64, subtle }),
    ).rejects.toThrow(OtaVerificationError);

    await expect(
      verify(
        signedNotice({ bundleUrl: "http://cdn.example.test/1.2.3.zip" }),
      ),
    ).rejects.toThrow(/must be https/);
  });

  it("fails closed when the pinned key or WebCrypto is unavailable", async () => {
    const notice = signedNotice();
    await expect(
      verifyOtaUpdate(notice, { publicKeySpkiBase64: "", subtle, fetchBundle: async () => bundle }),
    ).rejects.toThrow(/public key is not configured/);
    await expect(
      verifyOtaUpdate(notice, {
        publicKeySpkiBase64,
        subtle: null,
        fetchBundle: async () => bundle,
      }),
    ).rejects.toThrow();
  });

  it("does not pretend a no-update notice is verified", async () => {
    await expect(verify(signedNotice({ updateAvailable: false }))).rejects.toThrow(/no update/);
  });
});

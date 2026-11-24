import { createPrivateKey, sign, type KeyObject } from "node:crypto";

/**
 * Signing for the public OTA manifest.
 *
 * The checksum in `GET /v1/app/version` is only useful if the notice carrying it
 * is authentic: the endpoint is public and answers before login, so anyone who
 * can spoof or intercept that one response could otherwise point a real-money
 * client at their own bundle and supply a matching digest. We sign exactly the
 * three fields that decide what the client installs.
 *
 * ECDSA P-256 / SHA-256 is used because WebCrypto in the WebView supports it
 * without a polyfill. The signature is IEEE P1363 (`r || s`, 64 bytes) in
 * base64url, which is what `crypto.subtle.verify` expects. `services/ota` and
 * `apps/web` must keep `canonicalSignedPayload` byte-for-byte identical.
 */
export interface SignedMetadata {
  version: string;
  bundleUrl: string;
  checksum: string;
}

export function canonicalSignedPayload(metadata: SignedMetadata): string {
  const { version, bundleUrl, checksum } = metadata;
  // Newlines would make the concatenation ambiguous; none of these fields may
  // contain one (version/filename are validated at registration).
  if ([version, bundleUrl, checksum].some((value) => value.includes("\n") || value.includes("\r"))) {
    throw new Error("signed metadata contains a newline");
  }
  return `gp-ota-v1\n${version}\n${bundleUrl}\n${checksum}`;
}

export type MetadataSigner = (metadata: SignedMetadata) => string;

/** Parse and validate the private key once at service startup. */
export function createMetadataSigner(privateKeyPem: string): MetadataSigner {
  const key: KeyObject = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== "ec") {
    throw new Error("OTA_SIGNING_PRIVATE_KEY must be an EC P-256 key");
  }
  return (metadata) =>
    sign("sha256", Buffer.from(canonicalSignedPayload(metadata), "utf8"), {
      key,
      dsaEncoding: "ieee-p1363",
    }).toString("base64url");
}

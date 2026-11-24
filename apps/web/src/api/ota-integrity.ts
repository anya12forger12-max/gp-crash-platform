import { OTA_PUBLIC_KEY_SPKI_BASE64 } from "../config/ota-public-key.js";

/**
 * Client-side verification for OTA update notices.
 *
 * The version endpoint is public and answered before login, so the notice is
 * only as trustworthy as its signature. Every update must pass all three
 * checks, in this order:
 *
 *   1. the pinned ECDSA P-256 signature covers version, bundleUrl and checksum;
 *   2. the bundle is fetched over HTTPS and its SHA-256 matches the signed digest;
 *   3. only then may a caller act on the notice (stage the bundle, or let a
 *      mandatory update take the user to the gate).
 *
 * There is deliberately no "continue anyway" escape hatch: if WebCrypto, the
 * pinned key, the signature or the network is unavailable, verification throws
 * and the caller must fail closed.
 */

export interface OtaUpdateNotice {
  updateAvailable: boolean;
  version: string;
  bundleUrl: string;
  checksum: string;
  signature?: string;
}

export interface VerifiedOtaUpdate {
  /** The verified bytes, for the native updater to stage/apply. */
  bundle: ArrayBuffer;
  version: string;
  checksum: string;
}

export interface OtaVerifyOptions {
  /** Override the pinned build-time key (used by tests). */
  publicKeySpkiBase64?: string;
  /** Override the bundle download (used by tests). */
  fetchBundle?: (url: string) => Promise<ArrayBuffer>;
  /** Override WebCrypto; pass `null` to simulate a runtime without it. */
  subtle?: Crypto["subtle"] | null;
}

export class OtaVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OtaVerificationError";
  }
}

/** A SHA-256 digest: 64 lowercase hex characters, as normalised by the OTA service. */
export function isSha256(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value.trim());
}

/** Must stay byte-for-byte identical to services/ota/src/signature.ts. */
export function canonicalSignedPayload(notice: OtaUpdateNotice): string {
  const { version, bundleUrl, checksum } = notice;
  if ([version, bundleUrl, checksum].some((v) => v.includes("\n") || v.includes("\r"))) {
    throw new OtaVerificationError("signed metadata contains a newline");
  }
  return `gp-ota-v1\n${version}\n${bundleUrl}\n${checksum}`;
}

function decodeBase64(value: string, what: string): Uint8Array {
  const cleaned = value.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  if (!cleaned) throw new OtaVerificationError(`${what} is empty`);
  const base64 = cleaned.replace(/-/g, "+").replace(/_/g, "/");
  let text: string;
  try {
    text = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  } catch {
    throw new OtaVerificationError(`${what} is not valid base64`);
  }
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function downloadBundle(url: string): Promise<ArrayBuffer> {
  if (typeof fetch !== "function") throw new OtaVerificationError("bundle fetch is unavailable");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new OtaVerificationError("bundle URL is invalid");
  }
  // The signature pins the URL, but the transport itself must also be TLS:
  // an http:// bundle would be modifiable in flight by any on-path device.
  if (parsed.protocol !== "https:") throw new OtaVerificationError("bundle URL must be https");

  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
    });
  } catch {
    throw new OtaVerificationError("bundle fetch failed");
  }
  if (!response.ok) throw new OtaVerificationError(`bundle fetch failed (${response.status})`);
  try {
    return await response.arrayBuffer();
  } catch {
    throw new OtaVerificationError("bundle could not be read");
  }
}

/**
 * Fetch and fully verify a bundle. Throws on every failure path; a resolved
 * promise means the bytes are the ones the OTA service signed.
 */
export async function verifyOtaUpdate(
  notice: OtaUpdateNotice,
  options: OtaVerifyOptions = {},
): Promise<VerifiedOtaUpdate> {
  if (!notice.updateAvailable) throw new OtaVerificationError("there is no update to verify");
  if (!isSha256(notice.checksum)) throw new OtaVerificationError("update has no valid SHA-256 checksum");
  if (!notice.version || !notice.bundleUrl.trim()) throw new OtaVerificationError("update metadata is incomplete");
  if (!notice.signature) throw new OtaVerificationError("update has no signature");
  // Enforced here as well as in the default downloader so a custom fetcher
  // cannot quietly accept a plaintext bundle URL.
  try {
    if (new URL(notice.bundleUrl).protocol !== "https:") throw new Error();
  } catch {
    throw new OtaVerificationError("bundle URL must be https");
  }

  const keySource = options.publicKeySpkiBase64 ?? OTA_PUBLIC_KEY_SPKI_BASE64;
  if (!keySource) throw new OtaVerificationError("OTA public key is not configured");
  const signature = decodeBase64(notice.signature, "signature");
  if (signature.length !== 64) throw new OtaVerificationError("signature has the wrong length");

  const subtle = options.subtle === undefined ? globalThis.crypto?.subtle : options.subtle;
  if (!subtle) throw new OtaVerificationError("WebCrypto is unavailable");

  let key: CryptoKey;
  try {
    key = await subtle.importKey(
      "spki",
      decodeBase64(keySource, "public key"),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
  } catch (e) {
    throw new OtaVerificationError(`OTA public key is unusable: ${e instanceof Error ? e.message : "invalid"}`);
  }

  let signatureValid = false;
  try {
    signatureValid = await subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      signature,
      new TextEncoder().encode(canonicalSignedPayload(notice)),
    );
  } catch {
    signatureValid = false;
  }
  // Check the signature BEFORE spending bandwidth on the bundle: a forged
  // notice must not make clients download arbitrary hosts.
  if (!signatureValid) throw new OtaVerificationError("update signature is invalid");

  const bundle = await (options.fetchBundle?.(notice.bundleUrl) ?? downloadBundle(notice.bundleUrl));
  let digest: ArrayBuffer;
  try {
    digest = await subtle.digest("SHA-256", bundle);
  } catch {
    throw new OtaVerificationError("SHA-256 is unavailable");
  }
  if (hex(digest) !== notice.checksum) {
    throw new OtaVerificationError("bundle checksum does not match the signed metadata");
  }

  return { bundle, version: notice.version, checksum: notice.checksum };
}

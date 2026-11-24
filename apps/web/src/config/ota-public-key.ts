/**
 * Pinned OTA verification key.
 *
 * This is the DER-encoded SPKI public key (base64) matching the OTA service's
 * `OTA_SIGNING_PRIVATE_KEY`. It is baked into the SPA at build time and shipped
 * inside the APK's local assets, so it never comes from the same CDN as the
 * bundle it verifies. A missing key is not a warning: the client refuses every
 * update rather than trusting the version endpoint on its own.
 *
 * Generate the pair in the OTA service and put the public half in the web build
 * environment (see apps/web/.env.example); never put a private key here.
 */
export const OTA_PUBLIC_KEY_SPKI_BASE64: string = (import.meta.env.VITE_OTA_PUBLIC_KEY ?? "").trim();

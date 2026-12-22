/**
 * Where the Terms and Privacy Policy can be read.
 *
 * REPLACE THESE when the documents are hosted at their final public URLs: set
 * `VITE_TERMS_URL` / `VITE_PRIVACY_URL` at build time, or edit the defaults
 * here. The in-app routes are the defaults because they already render the
 * committed legal documents, so a link never 404s.
 */
export const TERMS_URL = (import.meta.env.VITE_TERMS_URL as string | undefined) || "/legal/terms";
export const PRIVACY_URL = (import.meta.env.VITE_PRIVACY_URL as string | undefined) || "/legal/privacy";

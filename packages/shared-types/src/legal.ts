import { z } from "zod";

/**
 * Consent to the legal documents, as one contract shared by the client and the
 * auth service.
 *
 * The versions are the *identity* of the accepted text: a registration records
 * which Terms and which Privacy Policy the player agreed to, and a change to
 * either document bumps its version here. Bumping a value makes every stored
 * acceptance stale, so the app asks again -- which is the point, and why this
 * file is the single place to change them.
 */
export const TERMS_VERSION = "2026-12-21";
export const PRIVACY_VERSION = "2026-12-21";

/**
 * The consent a client sends with a registration or a re-acceptance.
 *
 * `accepted` is the literal `true`: an unchecked box must not be expressible
 * as "accepted: false" that a careless server reads as truthy. The versions
 * are compared against the current ones server-side, never trusted as text.
 */
export const consentSchema = z.object({
  accepted: z.literal(true),
  termsVersion: z.string().min(1).max(32),
  privacyPolicyVersion: z.string().min(1).max(32),
});
export type Consent = z.infer<typeof consentSchema>;

/** What the server reports about an account's latest acceptance. */
export interface ConsentStatus {
  termsVersion: string | null;
  privacyPolicyVersion: string | null;
  /** true when no acceptance is on record, or one of the documents changed */
  required: boolean;
}

export interface AcceptedDocuments {
  termsVersion: string;
  privacyPolicyVersion: string;
}

/** Current document versions, as one comparable pair. */
export const CURRENT_DOCUMENTS: AcceptedDocuments = {
  termsVersion: TERMS_VERSION,
  privacyPolicyVersion: PRIVACY_VERSION,
};

/** Whether an acceptance covers the current text of both documents. */
export function consentIsCurrent(accepted: AcceptedDocuments | null | undefined): boolean {
  return Boolean(
    accepted &&
      accepted.termsVersion === TERMS_VERSION &&
      accepted.privacyPolicyVersion === PRIVACY_VERSION,
  );
}

/** The status the auth API returns on login and `/v1/auth/me`. */
export function consentStatus(accepted: AcceptedDocuments | null | undefined): ConsentStatus {
  return {
    termsVersion: accepted?.termsVersion ?? null,
    privacyPolicyVersion: accepted?.privacyPolicyVersion ?? null,
    required: !consentIsCurrent(accepted),
  };
}

import { useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { Link } from "react-router-dom";
import { Button } from "@gp/ui";
import { PRIVACY_VERSION, TERMS_VERSION } from "@gp/shared-types/legal";
import { endpoints } from "../../api/client.js";
import { consentRequiredChanged, type AppDispatch, type RootState } from "../../app/store.js";
import { PRIVACY_URL, TERMS_URL } from "./consent-links.js";

const linkClass =
  "inline font-bold text-[var(--primary)] underline hover:text-[var(--primary-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]";

/**
 * The one consent checkbox, shared by sign-up and the re-consent gate.
 *
 * The links sit inside the label text but are ordinary links: a tap navigates
 * to the document and must never tick the box. `stopPropagation` keeps the
 * label from also forwarding the click to the checkbox.
 */
export function ConsentCheckbox({
  checked,
  onChange,
  testId = "consent-confirm",
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  testId?: string;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-xs text-[var(--text-muted)]">
      <input
        type="checkbox"
        data-testid={testId}
        className="h-11 w-11 shrink-0 accent-[var(--primary)]"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="leading-relaxed">
        I am 18 or older, I agree to the{" "}
        <Link to={TERMS_URL} onClick={(e) => e.stopPropagation()} className={linkClass}>
          Terms and Conditions
        </Link>
        , and I consent to my data being used as described in the{" "}
        <Link to={PRIVACY_URL} onClick={(e) => e.stopPropagation()} className={linkClass}>
          Privacy Policy
        </Link>
        .
      </span>
    </label>
  );
}

/**
 * Blocking re-consent screen.
 *
 * Shown instead of the app shell when the server reports that the stored
 * acceptance no longer covers the current documents (`consent.required` on
 * login or `/v1/auth/me`). The acceptance is recorded server-side; only then is
 * the gate lifted locally.
 */
export function ConsentGate() {
  const dispatch = useDispatch<AppDispatch>();
  const username = useSelector((s: RootState) => s.session.user?.username);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const accept = async () => {
    if (!accepted || busy) return;
    setBusy(true);
    setError(null);
    try {
      await endpoints.acceptConsent({
        accepted: true,
        termsVersion: TERMS_VERSION,
        privacyPolicyVersion: PRIVACY_VERSION,
      });
      dispatch(consentRequiredChanged(false));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not record your acceptance");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-lg flex-col justify-center gap-5 p-6">
      <div>
        <h1 className="font-display text-[var(--text-2xl)] font-extrabold tracking-[var(--tracking-display)]">
          Updated terms
        </h1>
        <p className="mt-2 text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)]">
          {username ? `${username}, the` : "The"} Terms and Conditions or Privacy Policy changed since your last
          acceptance. Please review and accept them to keep playing.
        </p>
      </div>
      <ConsentCheckbox checked={accepted} onChange={setAccepted} testId="reconsent-confirm" />
      {error ? (
        <p role="alert" className="text-[var(--text-sm)] font-bold text-[var(--danger)]">{error}</p>
      ) : null}
      <Button size="lg" fullWidth loading={busy} disabled={!accepted} onClick={() => void accept()}>
        Accept and continue
      </Button>
    </div>
  );
}

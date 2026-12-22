import { useEffect, useState } from "react";
import { useGameStore } from "../lib/store";
import { useDialog } from "../lib/use-dialog";

/** 
 * Terms/Acceptance modal: one-click acceptance of 
 *   - Terms of Service 
 *   - Privacy Policy 
 *   - Age limit (18+) 
 *   On first visit / login. Persists per-session via localStorage and 
 *   per-user via the game store (which survives page reload via Zustand). 
 */
export function TermsModal({ onClose }: { onClose: () => void }) {
  const ref = useDialog(onClose);
  const {
    hasAcceptedTerms,
    hasAcceptedPrivacy,
    hasAcceptedAge,
    setAcceptTerms,
    setAcceptPrivacy,
    setAcceptAge,
  } = useGameStore();

  const [version, setVersion] = useState("v1.0");

  const handleAcceptTerms = () => {
    setAcceptTerms(true);
    localStorage.setItem("aviator_terms", version);
  };
  const handleAcceptPrivacy = () => {
    setAcceptPrivacy(true);
    localStorage.setItem("aviator_privacy", version);
  };
  const handleAcceptAge = () => {
    setAcceptAge(true);
    localStorage.setItem("aviator_age", version);
  };

  // Restore from localStorage on mount so the modal doesn't re-appear
  // after a page reload if already accepted.
  useEffect(() => {
    const storedTerms = localStorage.getItem("aviator_terms");
    const storedPrivacy = localStorage.getItem("aviator_privacy");
    const storedAge = localStorage.getItem("aviator_age");
    if (storedTerms && storedPrivacy && storedAge) {
      setAcceptTerms(!!storedTerms);
      setAcceptPrivacy(!!storedPrivacy);
      setAcceptAge(!!storedAge);
    }
  }, []);

  // Persist to localStorage whenever any flag changes
  useEffect(() => {
    if (hasAcceptedTerms) localStorage.setItem("aviator_terms", version);
    if (hasAcceptedPrivacy) localStorage.setItem("aviator_privacy", version);
    if (hasAcceptedAge) localStorage.setItem("aviator_age", version);
  }, [hasAcceptedTerms, hasAcceptedPrivacy, hasAcceptedAge, version]);

  // If already accepted, close the modal after a brief delay so the user
  // can read the content, then hide it programatically.
  useEffect(() => {
    if (hasAcceptedTerms && hasAcceptedPrivacy && hasAcceptedAge) {
      const timer = setTimeout(onClose, 500);
      return () => clearTimeout(timer);
    }
  }, [hasAcceptedTerms, hasAcceptedPrivacy, hasAcceptedAge, onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" tabIndex={-1} ref={ref} role="dialog" aria-label="Terms & conditions">
        <div className="close-row">
          <h2>Terms & Conditions</h2>
          <button className="modal-close" onClick={onClose} aria-label="Close">×</button>
        </div>

        <p style={{ fontSize: 13, lineHeight: 1.5, color: "var(--text-muted)", marginBottom: 12 }}>
          By clicking "I Agree" you confirm that you:
        </p>

        <ul style={{ fontSize: 13, lineHeight: 1.5, color: "var(--text-muted)", marginBottom: 12, marginTop: 4 }}>
          <li style={{ marginBottom: 6 }}>
            <strong>you are at least 18 years old</strong> (age limit acceptance);
          </li>
          <li style={{ marginBottom: 6 }}>
            <strong>you have read and accept the Terms of Service</strong>;
          </li>
          <li style={{ marginBottom: 6 }}>
            <strong>you have read and accept the Privacy Policy</strong>;
          </li>
        </ul>
      </div>

      <div style={{ marginTop: 20, display: "flex", justifyContent: "flex-end" }}>
        <button
          className="action-btn"
          style={{ width: "120px" }}
          onClick={handleAcceptTerms}
        >
          I Agree (Terms)
        </button>
        <button
          className="action-btn"
          style={{ width: "120px", marginLeft: 8 }}
          onClick={handleAcceptPrivacy}
        >
          I Agree (Privacy)
        </button>
        <button
          className="action-btn"
          style={{ width: "120px", marginLeft: 8 }}
          onClick={handleAcceptAge}
        >
          I Agree (Age)
        </button>
      </div>
    </div>
  );
}
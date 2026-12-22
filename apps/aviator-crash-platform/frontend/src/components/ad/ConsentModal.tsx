import React, { useEffect, useState } from 'react';

/**
 * ConsentModal - User consent for ad tracking
 * 
 * Shows a modal the first time the app launches, asking users if they
 * allow ads. Choice is stored in localStorage and can be changed later.
 * 
 * Policy compliance:
 * - Transparent about ad tracking
 * - Easy to change choice later
 * - No ads load until consent is given (or test mode)
 */
export function ConsentModal({ onConsentChange }: { onConsentChange: (granted: boolean) => void }) {
  const [hasShown, setHasShown] = useState(false);
  const [consentGiven, setConsentGiven] = useState<boolean | null>(null);

  // Check if consent has already been given
  useEffect(() => {
    const stored = localStorage.getItem('ad_consent');
    if (stored === 'granted') {
      setConsentGiven(true);
      setHasShown(true);
    } else if (stored === 'denied') {
      setConsentGiven(false);
      setHasShown(true);
    }
  }, []);

  // If consent not yet given and not on first show, don't show modal again
  if (hasShown) {
    return null;
  }

  const giveConsent = () => {
    setConsentGiven(true);
    setHasShown(true);
    localStorage.setItem('ad_consent', 'granted');
    onConsentChange(true);
  };

  const withdrawConsent = () => {
    setConsentGiven(false);
    setHasShown(true);
    localStorage.setItem('ad_consent', 'denied');
    onConsentChange(false);
  };

  if (consentGiven !== null && hasShown) {
    // Consent already given, hide modal
    return null;
  }

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(5, 7, 10, 0.95)',
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        color: '#e8ecf3',
        fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
      }}
    >
      <div
        style={{
          background: '#161a22',
          border: '1px solid #2a3140',
          borderRadius: 12,
          padding: 24,
          maxWidth: 360,
          width: '90%',
          textAlign: 'center',
          color: '#e8ecf3',
        }}
      >
        <h2 style={{ margin: '0 0 16px', fontSize: 20, color: '#28a745' }}>
          Ads &amp; Tracking
        </h2>

        <p style={{ margin: '0 0 20px', fontSize: 14, lineHeight: 1.5 }}>
          We may show optional ads to support the development of this app.
          Ads are non-intrusive banner ads displayed only on the Menu and
          History screens, and full-screen ads between game rounds.
        </p>

        <p style={{ margin: '0 0 20px', fontSize: 14, lineHeight: 1.5 }}>
          <strong>Do you consent to ad tracking?</strong>
        </p>

        <div style={{ display: 'flex', gap: 12, justifyContent: 'flex-end', marginTop: 20 }}>
          <button
            onClick={withdrawConsent}
            style={{
              background: '#161a22',
              border: '1px solid #2a3140',
              color: '#8b94a7',
              borderRadius: 8,
              padding: '10px 20px',
              fontSize: 14,
              cursor: 'pointer',
            }}
          >
            No, I decline
          </button>
          <button
            onClick={giveConsent}
            style={{
              background: '#28a745',
              border: 'none',
              color: 'white',
              borderRadius: 8,
              padding: '10px 20px',
              fontSize: 14,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Yes, allow ads
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Hook for managing ad consent in any component
 */
export function useAdConsent() {
  const [consentGiven, setConsentGiven] = useState<boolean | null>(null);

  // Initialize on mount
  useEffect(() => {
    const stored = localStorage.getItem('ad_consent');
    if (stored === 'granted') {
      setConsentGiven(true);
    } else if (stored === 'denied') {
      setConsentGiven(false);
    }
  }, []);

  const giveConsent = () => {
    setConsentGiven(true);
    localStorage.setItem('ad_consent', 'granted');
  };

  const withdrawConsent = () => {
    setConsentGiven(false);
    localStorage.setItem('ad_consent', 'denied');
  };

  return { consentGiven, giveConsent, withdrawConsent };
}

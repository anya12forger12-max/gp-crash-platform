/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_FIREBASE_API_KEY?: string;
  readonly VITE_FIREBASE_AUTH_DOMAIN?: string;
  readonly VITE_FIREBASE_PROJECT_ID?: string;
  readonly VITE_FIREBASE_APP_ID?: string;
  readonly VITE_FIREBASE_MESSAGING_SENDER_ID?: string;
  readonly VITE_FIREBASE_MEASUREMENT_ID?: string;
  readonly VITE_OPERATOR_ID?: string;
  readonly VITE_API_BASE?: string;
  // AdMob
  readonly VITE_ADMOB_ENABLED?: string;
  readonly VITE_ADMOB_BANNER_ID?: string;
  readonly VITE_ADMOB_INTERSTITIAL_ID?: string;
  readonly VITE_ADMOB_CONSENT_REQUIRED?: string;
  readonly VITE_ADMOB_CHILD_TREATED_AS_UNDER_18?: string;
  readonly VITE_ADMOB_COOKIE_STRING?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

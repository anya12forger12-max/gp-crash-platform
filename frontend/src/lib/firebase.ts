/* ========================================================================
   Firebase client (web + native bridge).

   Firebase is used for identity (Auth) and optional Analytics. Game state
   stays on the authoritative WebSocket server; Firestore/RTDB are
   deliberately not used for rounds or money.

   Configuration comes from Vite env vars:
     VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID,
     VITE_FIREBASE_APP_ID, VITE_FIREBASE_MESSAGING_SENDER_ID,
     VITE_FIREBASE_MEASUREMENT_ID (optional, enables Analytics)

   When the config is absent the app runs in sandbox mode with the demo
   identity, so local development needs no Firebase project.

   Account model: the app signs in anonymously on first visit. A player can
   register or sign in with a real email/password account; registration links
   the anonymous user (preserving progress), sign-in switches identity.
   ======================================================================== */

import { initializeApp, type FirebaseApp } from "firebase/app";
import {
  getAuth,
  signInAnonymously,
  onAuthStateChanged,
  linkWithCredential,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  EmailAuthProvider,
  type Auth,
  type User,
} from "firebase/auth";

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY as string | undefined,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined,
  appId: import.meta.env.VITE_FIREBASE_APP_ID as string | undefined,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined,
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID as string | undefined,
};

export const firebaseEnabled = Boolean(config.apiKey && config.projectId && config.appId);

export interface AuthUser {
  uid: string;
  email: string | null;
  isAnonymous: boolean;
  displayName: string | null;
}

let app: FirebaseApp | null = null;
let auth: Auth | null = null;
let analyticsStarted = false;

function ensureApp(): FirebaseApp | null {
  if (!firebaseEnabled) return null;
  if (!app) app = initializeApp(config as Record<string, string>);
  return app;
}

export function getFirebaseAuth(): Auth | null {
  const a = ensureApp();
  if (!a) return null;
  if (!auth) auth = getAuth(a);
  return auth;
}

/** Optional Analytics: only when a measurement id exists and the browser supports it. */
async function startAnalytics(): Promise<void> {
  if (analyticsStarted || !config.measurementId) return;
  const a = ensureApp();
  if (!a) return;
  analyticsStarted = true;
  try {
    const { getAnalytics, isSupported } = await import("firebase/analytics");
    if (await isSupported()) getAnalytics(a);
  } catch {
    /* is best-effort, never blocks the game */
  }
}

async function currentUser(): Promise<User | null> {
  const a = getFirebaseAuth();
  if (!a) return null;
  const user = a.currentUser;
  if (user) return user;
  // Resolve asynchronously if the auth state has not emitted yet.
  await new Promise<void>((resolve) => {
    if (typeof a.authStateReady === "function") {
      a.authStateReady().then(() => resolve()).catch(() => resolve());
    } else {
      resolve();
    }
  });
  return a.currentUser;
}

/** True when a real (email/password) user is signed in. */
export function isRealUser(user: AuthUser | null | undefined): boolean {
  return Boolean(user && !user.isAnonymous);
}

/**
 * Resolve the current Firebase user (signing in anonymously on first visit)
 * and return a fresh ID token, or null when Firebase is not configured.
 */
export async function getFirebaseIdToken(): Promise<string | null> {
  const a = getFirebaseAuth();
  if (!a) return null;

  const user: User | null = await currentUser();
  if (!user) {
    const fresh = await signInAnonymously(a).catch(() => null);
    if (!fresh) return null;
  }
  void startAnalytics();
  const active = a.currentUser;
  return active ? active.getIdToken() : null;
}

export async function getAuthUser(): Promise<AuthUser | null> {
  if (!firebaseEnabled) return null;
  const a = getFirebaseAuth();
  if (!a) return null;
  const user = await currentUser();
  if (!user) return null;
  return { uid: user.uid, email: user.email, isAnonymous: user.isAnonymous, displayName: user.displayName };
}

/** Subscribe to sign-in state (used to display the identity chip). */
export function onFirebaseUser(cb: (user: AuthUser | null) => void): () => void {
  const a = getFirebaseAuth();
  if (!a) {
    cb(null);
    return () => undefined;
  }
  return onAuthStateChanged(a, (user) => {
    if (!user) {
      cb(null);
      return;
    }
    cb({ uid: user.uid, email: user.email, isAnonymous: user.isAnonymous, displayName: user.displayName });
  });
}

function friendlyAuthError(err: any): string {
  const code = typeof err?.code === "string" ? err.code : "";
  switch (code) {
    case "auth/email-already-in-use":
      return "This email is already registered. Try signing in.";
    case "auth/invalid-email":
      return "Please enter a valid email address.";
    case "auth/weak-password":
      return "Password must be at least 6 characters.";
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "Invalid email or password.";
    case "auth/too-many-requests":
      return "Too many attempts. Try again later.";
    default:
      return "Could not sign in with Firebase.";
  }
}

function ensureAuth(): Auth {
  const a = getFirebaseAuth();
  if (!a) throw new Error("Firebase is not configured");
  return a;
}

/** Sign in with an existing email/password account. */
export async function signInWithEmail(email: string, password: string): Promise<AuthUser> {
  try {
    const a = ensureAuth();
    const cred = await signInWithEmailAndPassword(a, email, password);
    return toAuthUser(cred.user);
  } catch (err: any) {
    throw new Error(friendlyAuthError(err));
  }
}

/** Register a new account; links the current anonymous user if present. */
export async function registerWithEmail(email: string, password: string): Promise<AuthUser> {
  try {
    const a = ensureAuth();
    const existing = a.currentUser;
    if (existing && !existing.isAnonymous) {
      throw new Error("You are already signed in.");
    }
    if (existing && existing.isAnonymous) {
      const cred = await linkWithCredential(existing, EmailAuthProvider.credential(email, password));
      return toAuthUser(cred.user);
    }
    const cred = await createUserWithEmailAndPassword(a, email, password);
    return toAuthUser(cred.user);
  } catch (err: any) {
    if (err instanceof Error && err.message.startsWith("You are already")) throw err;
    throw new Error(friendlyAuthError(err));
  }
}

function toAuthUser(user: User): AuthUser {
  return { uid: user.uid, email: user.email, isAnonymous: user.isAnonymous, displayName: user.displayName };
}

/** Sign out the current Firebase user (e.g. logout). */
export async function signOutUser(): Promise<void> {
  const a = getFirebaseAuth();
  if (!a) return;
  await firebaseSignOut(a).catch(() => undefined);
}

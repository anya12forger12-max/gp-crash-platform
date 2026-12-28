import { z } from "zod";

/* ========================================================================
   Firebase identity (server side).

   The game server stays authoritative for rounds and money; Firebase is
   only the identity provider. The client signs in with the Firebase SDK and
   sends its ID token in the socket `auth` frame. This module verifies that
   token before the server trusts any player id.

   Modes:
   - Production: FIREBASE_PROJECT_ID + service account credentials
     (GOOGLE_APPLICATION_CREDENTIALS or workload identity).
   - Emulator/dev: FIREBASE_AUTH_EMULATOR_HOST set (the Auth emulator issues
     unsigned tokens; firebase-admin skips signature checks in this mode).
   - Disabled: no FIREBASE_PROJECT_ID -> the sandbox demo identity is used.
   ======================================================================== */

export const FirebaseIdentitySchema = z.object({
  uid: z.string().min(1).max(128),
  email: z.string().email().optional(),
  name: z.string().max(128).optional(),
  signInProvider: z.string().max(64).optional(),
  /** Token expiry (epoch seconds); the socket layer closes sessions past it. */
  expiresAt: z.number().int().positive().optional(),
});
export type FirebaseIdentity = z.infer<typeof FirebaseIdentitySchema>;

let app: unknown = null;
let auth: any = null;
let initError: Error | null = null;

export function firebaseConfigured(): boolean {
  return Boolean(process.env.FIREBASE_PROJECT_ID);
}

/** True when a verified token is mandatory for socket auth. */
export function firebaseRequired(): boolean {
  return process.env.FIREBASE_REQUIRED === "1";
}

export function firebaseUsingEmulator(): boolean {
  // The Auth emulator issues unsigned tokens: never accept them in
  // production, even if the variable leaks into the deployment environment.
  if (process.env.NODE_ENV === "production") return false;
  return Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST);
}

/**
 * Whether to check token revocation with Firebase on every verification.
 * Defaults to on in production (so disabled/revoked accounts lose access
 * immediately) and off for fast local runs; FIREBASE_CHECK_REVOKED overrides.
 */
export function firebaseCheckRevoked(): boolean {
  const raw = process.env.FIREBASE_CHECK_REVOKED;
  if (raw === "1") return true;
  if (raw === "0") return false;
  return process.env.NODE_ENV === "production";
}

async function getApp(): Promise<any> {
  if (app) return app;
  if (initError) throw initError;
  if (!firebaseConfigured()) {
    throw new Error("Firebase is not configured (FIREBASE_PROJECT_ID missing)");
  }

  try {
    // Imported lazily so the sandbox runs without credentials.
    const { initializeApp, getApps, applicationDefault } = await import("firebase-admin/app");

    const projectId = process.env.FIREBASE_PROJECT_ID;
    const options: Record<string, unknown> = { projectId };
    // The emulator path needs no credential; production uses ADC.
    if (!firebaseUsingEmulator()) {
      options.credential = applicationDefault();
    }
    if (!getApps().length) {
      app = initializeApp(options);
    } else {
      app = getApps()[0];
    }
    return app;
  } catch (err) {
    initError = err instanceof Error ? err : new Error(String(err));
    throw initError;
  }
}

async function getAuth(): Promise<any> {
  if (auth) return auth;
  const firebaseApp = await getApp();
  const { getAuth } = await import("firebase-admin/auth");
  auth = getAuth(firebaseApp);
  return auth;
}

/** Firebase Cloud Messaging on the same (lazily initialised) app. */
export async function getFirebaseMessaging(): Promise<any> {
  const firebaseApp = await getApp();
  const { getMessaging } = await import("firebase-admin/messaging");
  return getMessaging(firebaseApp);
}

/**
 * Delete a Firebase Auth account (used by account deletion). Revokes the
 * user's refresh tokens; ID tokens are also checked against revocation in
 * production (FIREBASE_CHECK_REVOKED defaults on there).
 */
export async function deleteFirebaseUser(uid: string): Promise<void> {
  const auth = await getAuth();
  await auth.deleteUser(uid);
}

/**
 * Verify a Firebase ID token.
 *
 * Returns the identity on success, or null when the token is invalid,
 * expired, or issued for another project. Throws only on configuration
 * errors (so a misconfigured server fails closed and loudly).
 *
 * In emulator mode the Auth emulator issues unsigned JWTs, so we validate
 * the claims locally exactly as the emulator documents. This path exists
 * only when FIREBASE_AUTH_EMULATOR_HOST is set; production always goes
 * through firebase-admin.
 */
export async function verifyFirebaseIdToken(token: string): Promise<FirebaseIdentity | null> {
  if (!token || token.length > 4096) return null;

  if (firebaseUsingEmulator()) {
    return verifyEmulatorToken(token);
  }

  const auth = await getAuth();
  try {
    const decoded = await auth.verifyIdToken(token, firebaseCheckRevoked());
    const parsed = FirebaseIdentitySchema.safeParse({
      uid: decoded.uid,
      email: typeof decoded.email === "string" ? decoded.email : undefined,
      name: typeof decoded.name === "string" ? decoded.name : undefined,
      signInProvider: decoded.firebase?.sign_in_provider,
      expiresAt: typeof decoded.exp === "number" ? decoded.exp : undefined,
    });
    return parsed.success ? parsed.data : null;
  } catch (err: any) {
    // A network/availability failure is not a bad token: rethrow so callers
    // can answer 503 instead of telling the player their credentials are
    // invalid during a Firebase outage.
    if (String(err?.code ?? "").includes("network")) throw err;
    return null;
  }
}

/** Claim validation for unsigned Auth-emulator tokens (dev only). */
function verifyEmulatorToken(token: string): FirebaseIdentity | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    if (header.alg !== "none") return null; // emulator tokens are unsigned
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));

    const projectId = process.env.FIREBASE_PROJECT_ID;
    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== "number" || payload.exp <= now) return null;
    if (typeof payload.iat !== "number" || payload.iat > now + 300) return null;
    if (payload.aud !== projectId) return null;
    if (payload.iss !== `https://securetoken.google.com/${projectId}`) return null;
    if (typeof payload.sub !== "string" || payload.sub.length === 0 || payload.sub.length > 128) return null;

    const parsed = FirebaseIdentitySchema.safeParse({
      uid: payload.sub,
      email: typeof payload.email === "string" ? payload.email : undefined,
      name: typeof payload.name === "string" ? payload.name : undefined,
      signInProvider: payload.firebase?.sign_in_provider,
      expiresAt: payload.exp,
    });
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

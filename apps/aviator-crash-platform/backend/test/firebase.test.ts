import { test } from "node:test";
import assert from "node:assert/strict";

/* Firebase identity gate. Emulator-mode verification is exercised locally:
   with FIREBASE_AUTH_EMULATOR_HOST set, tokens are unsigned JWTs and their
   claims are validated exactly like the Auth emulator documents. Production
   verification goes through firebase-admin and is configuration-tested only. */

import { verifyFirebaseIdToken, firebaseConfigured, firebaseUsingEmulator, firebaseCheckRevoked } from "../src/firebase.js";

process.env.FIREBASE_PROJECT_ID = "test-proj";
process.env.FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9099";

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);

function token(overrides: Record<string, unknown> = {}, header: Record<string, unknown> = { alg: "none", typ: "JWT" }) {
  const payload = {
    sub: "uid-123",
    user_id: "uid-123",
    aud: "test-proj",
    iss: "https://securetoken.google.com/test-proj",
    iat: now(),
    exp: now() + 3600,
    firebase: { sign_in_provider: "anonymous" },
    ...overrides,
  };
  return `${b64(header)}.${b64(payload)}.`;
}

test("firebase configured and using emulator", () => {
  assert.equal(firebaseConfigured(), true);
  assert.equal(firebaseUsingEmulator(), true);
});

test("valid emulator token resolves to its uid", async () => {
  const identity = await verifyFirebaseIdToken(token());
  assert.equal(identity?.uid, "uid-123");
  assert.equal(identity?.signInProvider, "anonymous");
});

test("expired token is rejected", async () => {
  assert.equal(await verifyFirebaseIdToken(token({ exp: now() - 10 })), null);
});

test("token for another project is rejected", async () => {
  assert.equal(await verifyFirebaseIdToken(token({ aud: "other-proj" })), null);
  assert.equal(await verifyFirebaseIdToken(token({ iss: "https://securetoken.google.com/other" })), null);
});

test("missing subject is rejected", async () => {
  assert.equal(await verifyFirebaseIdToken(token({ sub: "" })), null);
});

test("issued-at in the future is rejected", async () => {
  assert.equal(await verifyFirebaseIdToken(token({ iat: now() + 3600 })), null);
});

test("signed tokens are not accepted on the emulator path", async () => {
  assert.equal(await verifyFirebaseIdToken(token({}, { alg: "RS256", typ: "JWT" })), null);
});

test("emulator identities are refused in production", () => {
  const savedNodeEnv = process.env.NODE_ENV;
  const savedRevoked = process.env.FIREBASE_CHECK_REVOKED;
  try {
    process.env.NODE_ENV = "production";
    delete process.env.FIREBASE_CHECK_REVOKED;
    // Even with FIREBASE_AUTH_EMULATOR_HOST set, a production process must
    // never take the unsigned-token path, and revocation is checked by default.
    assert.equal(firebaseUsingEmulator(), false);
    assert.equal(firebaseCheckRevoked(), true);

    process.env.NODE_ENV = "development";
    assert.equal(firebaseCheckRevoked(), false);
    process.env.FIREBASE_CHECK_REVOKED = "1";
    assert.equal(firebaseCheckRevoked(), true);
  } finally {
    if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedNodeEnv;
    if (savedRevoked === undefined) delete process.env.FIREBASE_CHECK_REVOKED;
    else process.env.FIREBASE_CHECK_REVOKED = savedRevoked;
  }
});

test("garbage is rejected", async () => {
  assert.equal(await verifyFirebaseIdToken("not-a-jwt"), null);
  assert.equal(await verifyFirebaseIdToken("a.b"), null);
  assert.equal(await verifyFirebaseIdToken(""), null);
});

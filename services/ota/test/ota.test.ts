import { describe, it, expect, beforeEach } from "vitest";
import { generateKeyPairSync, verify } from "node:crypto";
import { otaEnvSchema, type OtaEnv } from "../src/env.js";
import { buildOtaService } from "../src/app.js";
import { compareVersions, isSafeFilename, isSha256, nativeGateBlocker, resolveVersion } from "../src/bundle.js";
import { canonicalSignedPayload } from "../src/signature.js";
import { FakeOtaRepository } from "./fake-repo.js";

// A fresh keypair per test process: the service must never ship a signing key,
// and a test key in the repo would be one more key to confuse with production.
const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const privateKeyPem = keys.privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const publicKey = keys.publicKey;

const rawEnv = {

  NODE_ENV: "test",
  DATABASE_URL: "postgres://gp:gp@localhost:5432/gp",
  REDIS_URL: "redis://localhost:6379",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  CDN_BASE_URL: "https://cdn.example.com/bundles",
  REQUIRE_BUNDLE_CHECKSUM: "true",
  // Every test app shares one loopback IP; keep the rate limiter from turning
  // later assertions into 429s. The limiter itself is covered in @gp/config.
  RATELIMIT_MAX_REQUESTS: "100000",
  OTA_SIGNING_PRIVATE_KEY: privateKeyPem,
} as const;
const env: OtaEnv = otaEnvSchema.parse(rawEnv);

const SHA = "a".repeat(64);
const service = { "x-service-token": env.SERVICE_TOKEN };

describe("OTA environment", () => {
  it("requires an HTTPS APK download URL when one is configured", () => {
    expect(otaEnvSchema.safeParse({ ...rawEnv, APK_DOWNLOAD_URL: "https://cdn.example.com/app.apk" }).success).toBe(true);
    expect(otaEnvSchema.safeParse({ ...rawEnv, APK_DOWNLOAD_URL: "http://cdn.example.com/app.apk" }).success).toBe(false);
    expect(otaEnvSchema.safeParse({ ...rawEnv, APK_DOWNLOAD_URL: "javascript:alert(1)" }).success).toBe(false);
    expect(otaEnvSchema.safeParse({ ...rawEnv, APK_DOWNLOAD_URL: "" }).success).toBe(true);
  });
});

describe("version comparison", () => {
  it("orders semver correctly, including prereleases", () => {
    expect(compareVersions("1.0.0", "1.0.1")).toBe(-1);
    expect(compareVersions("1.2.0", "1.10.0")).toBe(-1); // numeric, not lexical
    expect(compareVersions("2.0.0", "1.9.9")).toBe(1);
    expect(compareVersions("1.0.0", "v1.0.0")).toBe(0);
  });

  it("validates checksums and rejects path traversal in filenames", () => {
    expect(isSha256(SHA)).toBe(true);
    expect(isSha256("nope")).toBe(false);
    expect(isSafeFilename("web-1.2.3.zip")).toBe(true);
    expect(isSafeFilename("../../etc/passwd")).toBe(false);
    expect(isSafeFilename("a/b.zip")).toBe(false);
  });
});

describe("resolveVersion", () => {
  const bundle = (over: Partial<Parameters<typeof resolveVersion>[0][number]> = {}) => ({
    version: "1.2.0",
    bundleUrl: "https://cdn/b.zip",
    checksum: SHA,
    mandatory: false,
    minNativeVersion: "1.0.0",
    active: true,
    ...over,
  });

  it("offers a newer active bundle", () => {
    const answer = resolveVersion([bundle()], { current: "1.1.0", native: "1.0.0" });
    expect(answer?.updateAvailable).toBe(true);
    expect(answer?.version).toBe("1.2.0");
  });

  it("never offers the version the client already runs", () => {
    expect(resolveVersion([bundle()], { current: "1.2.0", native: "1.0.0" })).toBeNull();
    expect(resolveVersion([bundle()], { current: "1.3.0", native: "1.0.0" })).toBeNull();
  });

  it("never offers an inactive bundle", () => {
    expect(resolveVersion([bundle({ active: false })], { current: "1.1.0", native: "1.0.0" })).toBeNull();
  });

  it("reports a native upgrade when a newer bundle needs a newer APK", () => {
    expect(nativeGateBlocker([bundle({ minNativeVersion: "2.0.0" })], { current: "1.1.0", native: "1.5.0" })).toBe("2.0.0");
    expect(nativeGateBlocker([bundle({ minNativeVersion: "2.0.0" })], { current: "1.2.0", native: "1.5.0" })).toBeNull();
    expect(nativeGateBlocker([bundle({ minNativeVersion: "2.0.0", active: false })], { current: "1.1.0", native: "1.5.0" })).toBeNull();
    expect(nativeGateBlocker([bundle({ minNativeVersion: "2.0.0" })], { current: "1.1.0", native: "2.0.0" })).toBeNull();
  });

  it("gates on the native wrapper version so the shell can run the bundle", () => {
    // bundle needs wrapper 2.0.0, client has 1.5.0 -> not eligible
    expect(resolveVersion([bundle({ minNativeVersion: "2.0.0" })], { current: "1.1.0", native: "1.5.0" })).toBeNull();
    expect(resolveVersion([bundle({ minNativeVersion: "2.0.0" })], { current: "1.1.0", native: "2.0.0" })).not.toBeNull();
  });

  it("picks the newest eligible bundle", () => {
    const answer = resolveVersion(
      [bundle({ version: "1.2.0" }), bundle({ version: "1.3.0" }), bundle({ version: "1.1.0" })],
      { current: "1.0.0", native: "1.0.0" },
    );
    expect(answer?.version).toBe("1.3.0");
  });
});

describe("ota service HTTP", () => {
  let repo: FakeOtaRepository;
  beforeEach(() => {
    repo = new FakeOtaRepository();
  });
  const build = () => buildOtaService({ env, repo });

  it("registers a bundle but does not activate it", async () => {
    const app = await build();
    const res = await app.inject({
      method: "POST", url: "/internal/bundles", headers: service,
      payload: { version: "1.2.0", filename: "web-1.2.0.zip", checksum: SHA, minNativeVersion: "1.0.0" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.active).toBe(false);
    expect(res.json().data.bundleUrl).toBe("https://cdn.example.com/bundles/web-1.2.0.zip");
    // a registered-but-inactive bundle is invisible to clients
    const check = await app.inject({ method: "GET", url: "/v1/app/version?current=1.0.0&native=1.0.0" });
    expect(check.json().data.updateAvailable).toBe(false);
    await app.close();
  });

  it("rejects a bad checksum and an unsafe filename", async () => {
    const app = await build();
    const badSum = await app.inject({
      method: "POST", url: "/internal/bundles", headers: service,
      payload: { version: "1.2.0", filename: "w.zip", checksum: "short", minNativeVersion: "1.0.0" },
    });
    expect(badSum.statusCode).toBe(400);
    const traversal = await app.inject({
      method: "POST", url: "/internal/bundles", headers: service,
      payload: { version: "1.2.0", filename: "../../etc/passwd", checksum: SHA, minNativeVersion: "1.0.0" },
    });
    expect(traversal.statusCode).toBe(400);
    await app.close();
  });

  it("409s a duplicate version", async () => {
    const app = await build();
    const payload = { version: "1.2.0", filename: "w.zip", checksum: SHA, minNativeVersion: "1.0.0" };
    await app.inject({ method: "POST", url: "/internal/bundles", headers: service, payload });
    const again = await app.inject({ method: "POST", url: "/internal/bundles", headers: service, payload });
    expect(again.statusCode).toBe(409);
    await app.close();
  });

  it("activating a bundle retires the previous one for the same native range", async () => {
    const app = await build();
    const first = await app.inject({
      method: "POST", url: "/internal/bundles", headers: service,
      payload: { version: "1.2.0", filename: "a.zip", checksum: SHA, minNativeVersion: "1.0.0" },
    });
    const second = await app.inject({
      method: "POST", url: "/internal/bundles", headers: service,
      payload: { version: "1.3.0", filename: "b.zip", checksum: "b".repeat(64), minNativeVersion: "1.0.0" },
    });
    await app.inject({ method: "PATCH", url: `/internal/bundles/${first.json().data.id}`, headers: service, payload: { active: true } });
    const res = await app.inject({ method: "PATCH", url: `/internal/bundles/${second.json().data.id}`, headers: service, payload: { active: true } });
    expect(res.statusCode).toBe(200);
    expect((await repo.list()).filter((b) => b.active).map((b) => b.version)).toEqual(["1.3.0"]);
    await app.close();
  });

  it("deactivating is the rollback path", async () => {
    const app = await build();
    const created = await app.inject({
      method: "POST", url: "/internal/bundles", headers: service,
      payload: { version: "1.2.0", filename: "a.zip", checksum: SHA, minNativeVersion: "1.0.0" },
    });
    const id = created.json().data.id;
    await app.inject({ method: "PATCH", url: `/internal/bundles/${id}`, headers: service, payload: { active: true } });
    const off = await app.inject({ method: "PATCH", url: `/internal/bundles/${id}`, headers: service, payload: { active: false } });
    expect(off.json().data.active).toBe(false);
    const check = await app.inject({ method: "GET", url: "/v1/app/version?current=1.0.0&native=1.0.0" });
    expect(check.json().data.updateAvailable).toBe(false);
    await app.close();
  });

  it("refuses a patch that does not say whether to activate or deactivate", async () => {
    const app = await build();
    const created = await app.inject({
      method: "POST", url: "/internal/bundles", headers: service,
      payload: { version: "1.2.0", filename: "a.zip", checksum: SHA, minNativeVersion: "1.0.0" },
    });
    const id = created.json().data.id;
    await app.inject({ method: "PATCH", url: `/internal/bundles/${id}`, headers: service, payload: { active: true } });

    // `req.body?.active ? activate : deactivate` meant a missing or truthy-typed
    // field decided the operation: an empty body rolled back the live bundle,
    // and the string "false" activated one
    for (const payload of [{}, { active: "false" }, { active: "true" }, { active: 0 }, { active: null }]) {
      const res = await app.inject({ method: "PATCH", url: `/internal/bundles/${id}`, headers: service, payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
    const noBody = await app.inject({ method: "PATCH", url: `/internal/bundles/${id}`, headers: service });
    expect(noBody.statusCode).toBe(400);

    // the decisive assertion: the live bundle is still live
    expect((await repo.list()).filter((b) => b.active).map((b) => b.version)).toEqual(["1.2.0"]);
    await app.close();
  });

  it("refuses a non-boolean mandatory flag instead of coercing it", async () => {
    const app = await build();
    // Boolean("false") is true: the string "false" used to force every client
    // to update
    for (const mandatory of ["false", "true", 1, {}]) {
      const res = await app.inject({
        method: "POST", url: "/internal/bundles", headers: service,
        payload: { version: "1.2.0", filename: "a.zip", checksum: SHA, minNativeVersion: "1.0.0", mandatory },
      });
      expect(res.statusCode, `mandatory=${JSON.stringify(mandatory)}`).toBe(400);
    }
    expect(await repo.list()).toHaveLength(0);
    await app.close();
  });

  it("refuses a numeric version instead of stringifying it", async () => {
    const app = await build();
    // `String(body.version)` accepted 1.2 as "1.2" and 1.20 as "1.2", which
    // compares equal to a genuinely different release
    const res = await app.inject({
      method: "POST", url: "/internal/bundles", headers: service,
      payload: { version: 1.2, filename: "a.zip", checksum: SHA, minNativeVersion: "1.0.0" },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("serves the active bundle to a client that needs it", async () => {
    const app = await build();
    const created = await app.inject({
      method: "POST", url: "/internal/bundles", headers: service,
      payload: { version: "1.2.0", filename: "a.zip", checksum: SHA, minNativeVersion: "1.0.0", mandatory: true },
    });
    await app.inject({ method: "PATCH", url: `/internal/bundles/${created.json().data.id}`, headers: service, payload: { active: true } });
    const res = await app.inject({ method: "GET", url: "/v1/app/version?current=1.1.0&native=1.0.0" });
    expect(res.json().data).toMatchObject({ updateAvailable: true, version: "1.2.0", mandatory: true, checksum: SHA });
    await app.close();
  });

  it("tells a too-old APK to upgrade, with the direct download URL", async () => {
    const apkUrl = "https://cdn.example.com/gp-crash-platform.apk";
    const app = await buildOtaService({ env: { ...env, APK_DOWNLOAD_URL: apkUrl }, repo });
    const created = await app.inject({
      method: "POST",
      url: "/internal/bundles",
      headers: service,
      payload: { version: "1.2.0", filename: "a.zip", checksum: SHA, minNativeVersion: "2.0.0" },
    });
    await app.inject({
      method: "PATCH",
      url: `/internal/bundles/${created.json().data.id}`,
      headers: service,
      payload: { active: true },
    });

    const blocked = await app.inject({ method: "GET", url: "/v1/app/version?current=1.1.0&native=1.5.0" });
    expect(blocked.json().data).toMatchObject({
      updateAvailable: false,
      nativeUpdateRequired: true,
      apkUrl,
    });

    // once the shell is new enough the normal bundle offer takes over, with no
    // stale native-update flag left behind
    const eligible = await app.inject({ method: "GET", url: "/v1/app/version?current=1.1.0&native=2.0.0" });
    expect(eligible.json().data).toMatchObject({ updateAvailable: true, nativeUpdateRequired: false, apkUrl: "" });
    await app.close();
  });

  it("requires the service token for the admin routes but not for the version check", async () => {
    const app = await build();
    expect((await app.inject({ method: "POST", url: "/internal/bundles", payload: {} })).statusCode).toBe(401);
    // the splash screen calls this before login
    expect((await app.inject({ method: "GET", url: "/v1/app/version?current=1.0.0&native=1.0.0" })).statusCode).toBe(200);
    await app.close();
  });

  it("signs version, bundleUrl and checksum on the public notice", async () => {
    const app = await build();
    const created = await app.inject({
      method: "POST", url: "/internal/bundles", headers: service,
      payload: { version: "1.2.0", filename: "a.zip", checksum: SHA, minNativeVersion: "1.0.0", mandatory: true },
    });
    await app.inject({ method: "PATCH", url: `/internal/bundles/${created.json().data.id}`, headers: service, payload: { active: true } });

    const res = await app.inject({ method: "GET", url: "/v1/app/version?current=1.1.0&native=1.0.0" });
    const answer = res.json().data;
    const sig = Buffer.from(answer.signature, "base64url");
    const signed = { version: answer.version, bundleUrl: answer.bundleUrl, checksum: answer.checksum };

    expect(sig).toHaveLength(64); // IEEE P1363 r || s for P-256
    expect(
      verify("sha256", Buffer.from(canonicalSignedPayload(signed), "utf8"),
        { key: publicKey, dsaEncoding: "ieee-p1363" }, sig),
    ).toBe(true);
    // Every field the client installs from is covered: rewriting any one of
    // them invalidates the signature.
    for (const tampered of [
      { ...signed, version: "9.9.9" },
      { ...signed, bundleUrl: "https://evil.example/a.zip" },
      { ...signed, checksum: "b".repeat(64) },
    ]) {
      expect(
        verify("sha256", Buffer.from(canonicalSignedPayload(tampered), "utf8"),
          { key: publicKey, dsaEncoding: "ieee-p1363" }, sig),
      ).toBe(false);
    }
    await app.close();
  });

  it("does not attach a signature to a no-update answer", async () => {
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/v1/app/version?current=1.0.0&native=1.0.0" });
    expect(res.json().data.updateAvailable).toBe(false);
    expect(res.json().data.signature).toBeUndefined();
    await app.close();
  });

  it("refuses to start without a usable signing key", async () => {
    expect(() => otaEnvSchema.parse({ ...env, OTA_SIGNING_PRIVATE_KEY: "" })).toThrow();
    await expect(buildOtaService({ env: { ...env, OTA_SIGNING_PRIVATE_KEY: "not a key" }, repo })).rejects.toThrow();
  });
});

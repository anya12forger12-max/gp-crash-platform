import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  archiveDist,
  assertBundleApiUrl,
  publish,
  publishConfig,
  registerBundle,
  sha256Hex,
  signS3Request,
  uploadBundle,
} from "../scripts/ota-publish.mjs";

/**
 * AWS SigV4 documentation example for GET /test.txt. The documented access-key
 * id is deliberately renamed: it is a real-looking `AKIA...` string and trips
 * CI's high-confidence secret scan even though it is a public test vector. The
 * signature does not depend on the access-key id (only the credential scope
 * carries it), so the reference vector stays valid.
 */
const AWS_VECTOR = {
  signature: "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
  payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
};

const env = {
  S3_ENDPOINT: "http://127.0.0.1:9000",
  S3_BUCKET: "gp-assets",
  S3_KEY: "minioadmin",
  S3_SECRET: "minioadmin",
  CDN_BASE_URL: "https://cdn.example.com/bundles/",
  SERVICE_TOKEN: "a-long-enough-service-token",
};

function fakeFetch(response: { ok: boolean; status: number; text: string }) {
  const calls: Array<{ url: string; init: Record<string, unknown> }> = [];
  const impl = async (url: string, init: Record<string, unknown>) => {
    calls.push({ url, init });
    return { ok: response.ok, status: response.status, text: async () => response.text };
  };
  return { impl, calls };
}

describe("OTA publish pipeline", () => {
  let dir: string;
  let dist: string;
  let out: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "gp-ota-"));
    dist = join(dir, "dist");
    out = join(dir, "bundles");
    execFileSync("mkdir", ["-p", dist]);
    writeFileSync(join(dist, "index.html"), "<html>ota</html>");
    writeFileSync(join(dist, "app.js"), "console.log(1)");
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("matches the AWS SigV4 reference signature", () => {
    const signed = signS3Request({
      method: "GET",
      path: "/test.txt",
      host: "examplebucket.s3.amazonaws.com",
      headers: {
        range: "bytes=0-9",
        "x-amz-content-sha256": AWS_VECTOR.payloadHash,
        "x-amz-date": "20130524T000000Z",
      },
      payloadHash: AWS_VECTOR.payloadHash,
      accessKey: "EXAMPLE_ACCESS_KEY_NOT_A_LIVE_CREDENTIAL",
      secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      region: "us-east-1",
      amzDate: "20130524T000000Z",
    });
    expect(signed.signature).toBe(AWS_VECTOR.signature);
    expect(signed.authorization).toContain(`Signature=${AWS_VECTOR.signature}`);
    expect(signed.authorization).toContain("Credential=EXAMPLE_ACCESS_KEY_NOT_A_LIVE_CREDENTIAL/");
  });

  it("refuses to build a bundle that cannot reach the API", () => {
    expect(() => assertBundleApiUrl({})).toThrow(/VITE_API_URL is not set/);
    expect(() => assertBundleApiUrl({ VITE_API_URL: "http://api.example.com" })).toThrow(/must use https/);
    expect(assertBundleApiUrl({ VITE_API_URL: "https://api.example.com" })).toBe("https://api.example.com");
  });

  it("names missing configuration and rejects an endpoint path prefix", () => {
    expect(() => publishConfig({})).toThrow(/S3_ENDPOINT, S3_BUCKET/);
    expect(() => publishConfig({ ...env, S3_ENDPOINT: "https://cdn.example.com/s3" })).toThrow(/bucket root endpoint/);
    expect(publishConfig(env).region).toBe("us-east-1");
    expect(publishConfig(env).serviceUrl).toBe("http://127.0.0.1:3009");
  });

  it("never sends the OTA service token to a plaintext remote URL", () => {
    expect(() => publishConfig({ ...env, OTA_SERVICE_URL: "http://ota.example.com" })).toThrow(/must be an https URL/);
    expect(() => publishConfig({ ...env, OTA_SERVICE_URL: "http://127.0.0.1:3009" })).not.toThrow();
    expect(publishConfig({ ...env, OTA_SERVICE_URL: "https://ota.example.com/" }).serviceUrl).toBe("https://ota.example.com");
  });

  it("aligns the object prefix with the CDN path (09_DEPLOYMENT §9)", () => {
    // Production layout: s3://<bucket>/bundles/<file> served at /bundles.
    expect(publishConfig(env).prefix).toBe("bundles");
    // Local path-style MinIO: the CDN path is the bucket name, prefix is empty.
    const local = publishConfig({
      ...env,
      S3_BUCKET: "bundles",
      S3_PREFIX: "",
      CDN_BASE_URL: "http://localhost:9000/bundles",
    });
    expect(local.prefix).toBe("");
    expect(() => publishConfig({ ...env, CDN_BASE_URL: "https://cdn.example.com/assets" })).toThrow(/must be either/);
    expect(() => publishConfig({ ...env, S3_BUCKET: "bundles" })).toThrow(/must differ from S3_BUCKET/);
    expect(() => publishConfig({ ...env, S3_PREFIX: "../bundles" })).toThrow(/plain object prefix/);
  });

  it("zips the built SPA and digests the actual archive", () => {
    const bundle = archiveDist(dist, out, "9.8.7");
    expect(bundle.filename).toBe("gp-web-9.8.7.zip");
    expect(bundle.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256Hex(bundle.bytes)).toBe(bundle.checksum);
    const listing = execFileSync("unzip", ["-Z1", bundle.target], { encoding: "utf8" });
    expect(listing).toContain("index.html");
    expect(listing).toContain("app.js");
  });

  it("uploads with SigV4 headers and honours a pre-signed URL", async () => {
    const config = publishConfig(env);
    const bytes = Buffer.from("zip-bytes");
    const signed = fakeFetch({ ok: true, status: 200, text: "" });
    await uploadBundle(config, "gp-web-1.2.3.zip", bytes, signed.impl as never);
    expect(signed.calls[0].url).toBe("http://127.0.0.1:9000/gp-assets/bundles/gp-web-1.2.3.zip");
    const headers = signed.calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=minioadmin\//);
    expect(headers["x-amz-content-sha256"]).toBe(sha256Hex(bytes));

    const presigned = fakeFetch({ ok: true, status: 200, text: "" });
    await uploadBundle({ ...config, uploadUrl: "https://r2.example.com/signed" }, "a.zip", bytes, presigned.impl as never);
    expect(presigned.calls[0].url).toBe("https://r2.example.com/signed");
    expect((presigned.calls[0].init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it("registers metadata with the service token and reports conflicts", async () => {
    const config = publishConfig(env);
    const ok = fakeFetch({ ok: true, status: 201, text: '{"success":true}' });
    const result = await registerBundle(config, { filename: "a.zip", checksum: "c" } as never, "1.2.3", ok.impl as never);
    expect(result.success).toBe(true);
    expect((ok.calls[0].init.headers as Record<string, string>)["x-service-token"]).toBe(env.SERVICE_TOKEN);
    expect(JSON.parse(ok.calls[0].init.body as string)).toMatchObject({ version: "1.2.3", checksum: "c" });

    const conflict = fakeFetch({ ok: false, status: 409, text: "version already registered" });
    await expect(registerBundle(config, { filename: "a.zip", checksum: "c" } as never, "1.2.3", conflict.impl as never))
      .rejects.toThrow(/409.*version already registered/);
  });

  it("accepts a duplicate registration only when the registered bytes match", async () => {
    const config = publishConfig(env);
    const bundle = { filename: "a.zip", checksum: "c".repeat(64) };
    const calls: string[] = [];
    let listed: unknown[] | null = null;
    const impl = async (url: string, init: Record<string, unknown>) => {
      calls.push(`${String(init.method)} ${url}`);
      if (init.method === "POST") {
        return {
          ok: false,
          status: 409,
          text: async () => '{"error":{"code":"DUPLICATE","message":"already registered"}}',
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => "",
        json: async () => ({ data: { items: listed } }),
      };
    };
    listed = [{ id: 7, version: "1.2.3", checksum: bundle.checksum, bundleUrl: "https://cdn.example.com/bundles/a.zip" }];
    const match = await registerBundle(config, bundle as never, "1.2.3", impl as never);
    expect(match.id).toBe(7);
    expect(calls).toEqual([
      "POST http://127.0.0.1:3009/internal/bundles",
      "GET http://127.0.0.1:3009/internal/bundles",
    ]);

    listed = [{ id: 7, version: "1.2.3", checksum: "f".repeat(64), bundleUrl: "https://cdn.example.com/bundles/a.zip" }];
    await expect(registerBundle(config, bundle as never, "1.2.3", impl as never)).rejects.toThrow(/different content/);
  });

  it("dry run produces a bundle without needing credentials or network", async () => {
    const network = (() => { throw new Error("network during dry run"); }) as never;
    const result = await publish({
      env: {},
      version: "4.5.6",
      skipBuild: true,
      dryRun: true,
      distDir: dist,
      outDir: out,
      fetchImpl: network,
    });
    expect(result.dryRun).toBe(true);
    expect(result.filename).toBe("gp-web-4.5.6.zip");
    expect(result.checksum).toMatch(/^[0-9a-f]{64}$/);
  });
});

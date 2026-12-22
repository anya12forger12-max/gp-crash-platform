/**
 * `pnpm ota:publish`: build a web bundle, checksum it, upload it to an
 * S3-compatible store and register it with services/ota.
 *
 * Registration deliberately leaves the bundle INACTIVE. Activation and rollback
 * remain superadmin actions with a fresh TOTP step-up in the admin dashboard;
 * this machine-to-machine script must not be able to push code to clients.
 *
 * Storage credentials and the service token are human-provided. With
 * `--dry-run` the script performs the build, zip and checksum only, so the
 * pipeline can be verified before any credentials exist.
 */
import { createHash, createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const DIST = join(ROOT, "apps", "web", "dist");
const OUT = join(ROOT, "bundles");

export function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

function hmac(key, data) {
  return createHmac("sha256", key).update(data).digest();
}

/**
 * AWS Signature V4 for an S3 PUT. Implemented with node:crypto so the publish
 * job needs no cloud SDK dependency. `amzDate` is injectable for tests.
 */
export function signS3Request({
  method,
  path,
  host,
  headers = {},
  payloadHash,
  accessKey,
  secretKey,
  region,
  service = "s3",
  amzDate,
}) {
  const dateStamp = amzDate.slice(0, 8);
  const allHeaders = { host, ...headers };
  const signedHeaders = Object.keys(allHeaders).sort();
  const headerLines = signedHeaders.map((name) => `${name}:${String(allHeaders[name]).trim()}`).join("\n");
  const canonicalRequest = [method, path, "", `${headerLines}\n`, signedHeaders.join(";"), payloadHash].join("\n");
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${secretKey}`, dateStamp), region), service), "aws4_request");
  const signature = hmac(key, stringToSign).toString("hex");
  return {
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders.join(";")}, Signature=${signature}`,
    canonicalRequest,
    stringToSign,
    signature,
  };
}

/** Resolve and validate publish inputs from the environment. */
export function publishConfig(env = process.env) {
  const required = ["S3_ENDPOINT", "S3_BUCKET", "S3_KEY", "S3_SECRET", "CDN_BASE_URL", "SERVICE_TOKEN"];
  const missing = required.filter((key) => !env[key]);
  if (missing.length) throw new Error(`OTA publish is not configured: missing ${missing.join(", ")}`);
  const endpoint = new URL(env.S3_ENDPOINT);
  if (!["http:", "https:"].includes(endpoint.protocol)) {
    throw new Error("S3_ENDPOINT must be an http(s) URL");
  }
  if (endpoint.pathname !== "/") {
    throw new Error("S3_ENDPOINT must not include a path prefix; use a bucket root endpoint");
  }
  // Registration sends SERVICE_TOKEN in a custom header. A repo variable is
  // attacker-editable metadata, so never send that credential over plaintext
  // HTTP just because someone misconfigured the target. Local development can
  // still opt into the loopback default below.
  const serviceUrl = (env.OTA_SERVICE_URL || env.OTA_URL || "http://127.0.0.1:3009").replace(/\/$/, "");
  const parsedServiceUrl = new URL(serviceUrl);
  const loopback = new Set(["localhost", "127.0.0.1", "::1"]);
  if (parsedServiceUrl.protocol !== "https:" && !loopback.has(parsedServiceUrl.hostname)) {
    throw new Error("OTA_SERVICE_URL must be an https URL when registering a bundle");
  }
  const cdnBase = env.CDN_BASE_URL.replace(/\/$/, "");
  // 09_DEPLOYMENT.md §9: uploads go to s3://<bucket>/bundles/<version>.zip.
  // The OTA service builds the client URL as `${CDN_BASE_URL}/${filename}`, so
  // its path must resolve to the same object prefix or clients download a 404.
  const prefix = (env.S3_PREFIX ?? "bundles").replace(/^\/+|\/+$/g, "");
  if (prefix.includes("..") || (prefix && prefix.includes("//"))) {
    throw new Error("S3_PREFIX must be a plain object prefix without '..' or empty segments");
  }
  if (prefix === env.S3_BUCKET) {
    throw new Error(
      "S3_PREFIX must differ from S3_BUCKET: with path-style storage the CDN path " +
        "cannot tell a bucket name from an object prefix. Use an empty S3_PREFIX for MinIO.",
    );
  }
  const cdnPath = new URL(cdnBase).pathname.replace(/\/$/, "");
  // Two valid layouts: the CDN path is the object prefix (`cdn/bundles/<file>`
  // -> s3://<bucket>/bundles/<file>) or, for direct path-style MinIO, the
  // bucket name (`minio/bundles/<file>` -> s3://bundles/<file>, empty prefix).
  const allowedPaths = new Set([prefix ? `/${prefix}` : "", `/${env.S3_BUCKET}`]);
  if (!allowedPaths.has(cdnPath)) {
    throw new Error(
      `CDN_BASE_URL path '${cdnPath || "/"}' must be either S3_PREFIX '${prefix || "(empty)"}' ` +
        `or the bucket name '${env.S3_BUCKET}' so the registered URL resolves to the uploaded object`,
    );
  }
  return {
    endpoint,
    bucket: env.S3_BUCKET,
    prefix,
    accessKey: env.S3_KEY,
    secretKey: env.S3_SECRET,
    region: env.S3_REGION || "us-east-1",
    cdnBase,
    serviceToken: env.SERVICE_TOKEN,
    serviceUrl,
    uploadUrl: env.OTA_UPLOAD_URL || null,
    minNativeVersion: env.OTA_MIN_NATIVE_VERSION || "1.0",
    mandatory: env.OTA_MANDATORY === "true",
  };
}

/** Create a reproducible zip of the built SPA; returns its bytes and digest. */
export function archiveDist(distDir = DIST, outDir = OUT, version = "0.0.0") {
  if (!existsSync(distDir) || !statSync(distDir).isDirectory()) {
    throw new Error(`Web build is missing: ${distDir}. Run pnpm --filter @gp/web build first.`);
  }
  mkdirSync(outDir, { recursive: true });
  const filename = `gp-web-${version}.zip`;
  const target = join(outDir, filename);
  execFileSync("zip", ["-q", "-r", "-X", target, "."], { cwd: distDir, stdio: "pipe" });
  const bytes = readFileSync(target);
  return { filename, target, bytes, checksum: sha256Hex(bytes) };
}

/** Upload the zip. A pre-signed OTA_UPLOAD_URL takes precedence over SigV4 creds. */
export async function uploadBundle(config, filename, bytes, fetchImpl = fetch) {
  const key = [config.prefix, filename].filter(Boolean).join("/");
  const objectPath = `/${config.bucket}/${key}`;
  const url = config.uploadUrl ?? `${config.endpoint.toString().replace(/\/$/, "")}${objectPath}`;
  const headers = config.uploadUrl
    ? { "Content-Type": "application/zip" }
    : (() => {
        const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
        const signed = signS3Request({
          method: "PUT",
          path: objectPath,
          host: config.endpoint.host,
          payloadHash: sha256Hex(bytes),
          accessKey: config.accessKey,
          secretKey: config.secretKey,
          region: config.region,
          amzDate,
          headers: {
            "x-amz-content-sha256": sha256Hex(bytes),
            "x-amz-date": amzDate,
          },
        });
        return {
          "Content-Type": "application/zip",
          "x-amz-content-sha256": sha256Hex(bytes),
          "x-amz-date": amzDate,
          Authorization: signed.authorization,
        };
      })();
  const response = await fetchImpl(url, { method: "PUT", headers, body: bytes });
  if (!response.ok) {
    throw new Error(`Bundle upload failed (${response.status}): ${String(await response.text()).slice(0, 200)}`);
  }
  return url;
}

/** Register metadata only. Never activates: activation stays a TOTP admin action. */
export async function registerBundle(config, bundle, version, fetchImpl = fetch) {
  const headers = {
    "Content-Type": "application/json",
    "x-service-token": config.serviceToken,
  };
  const response = await fetchImpl(`${config.serviceUrl}/internal/bundles`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      version,
      filename: bundle.filename,
      checksum: bundle.checksum,
      minNativeVersion: config.minNativeVersion,
      mandatory: config.mandatory,
    }),
  });
  if (response.ok) return JSON.parse(await response.text());
  const text = (await response.text()).slice(0, 300);
  if (response.status !== 409 || !/"code"\s*:\s*"DUPLICATE"/.test(text)) {
    throw new Error(`Bundle registration failed (${response.status}): ${text}`);
  }
  // A retry after a transient failure may already have registered these exact
  // bytes. Accept it only after verifying version, checksum and filename; a
  // different bundle claiming the same version must never be reused.
  const listed = await fetchImpl(`${config.serviceUrl}/internal/bundles`, {
    method: "GET",
    headers,
  });
  if (!listed.ok) {
    throw new Error(`Bundle lookup after duplicate failed (${listed.status})`);
  }
  const items = (await listed.json())?.data?.items;
  const match = Array.isArray(items)
    ? items.find(
        (item) =>
          item?.version === version &&
          String(item?.checksum ?? "").toLowerCase() === bundle.checksum.toLowerCase() &&
          String(item?.bundleUrl ?? "").endsWith(`/${bundle.filename}`),
      )
    : undefined;
  if (!match?.id) {
    throw new Error(`Bundle version ${version} is already registered with different content; refusing to reuse it`);
  }
  return match;
}

/**
 * The built SPA freezes VITE_API_URL at build time. Publishing a bundle with
 * no API base ships a client that cannot reach the backend and has no runtime
 * repair path, so refuse to build one.
 */
export function assertBundleApiUrl(env) {
  const url = env.VITE_API_URL;
  if (!url) {
    throw new Error(
      "VITE_API_URL is not set. An OTA bundle cannot reach the API without it.\n" +
        "Set a repository variable or run: VITE_API_URL=https://api.example.com pnpm ota:publish",
    );
  }
  if (!url.startsWith("https://")) {
    throw new Error(`VITE_API_URL must use https:// for a published bundle (got "${url}")`);
  }
  return url;
}

/** Full publish pipeline. `build` may be skipped by callers and tests. */
export async function publish({
  env = process.env,
  version = "0.0.0",
  skipBuild = false,
  dryRun = false,
  fetchImpl = fetch,
  distDir = DIST,
  outDir = OUT,
} = {}) {
  if (!skipBuild) {
    assertBundleApiUrl(env);
    execFileSync("pnpm", ["--filter", "@gp/web", "build"], { cwd: ROOT, stdio: "inherit" });
  }
  const bundle = archiveDist(distDir, outDir, version);
  const { bytes, ...bundleInfo } = bundle;
  if (dryRun) return { dryRun: true, version, ...bundleInfo };
  const config = publishConfig(env);
  const uploadedTo = await uploadBundle(config, bundle.filename, bundle.bytes, fetchImpl);
  const registered = await registerBundle(config, bundle, version, fetchImpl);
  return {
    dryRun: false,
    version,
    ...bundleInfo,
    bundleUrl: `${config.cdnBase}/${bundle.filename}`,
    uploadedTo,
    registered,
  };
}

if (process.argv[1]?.endsWith("ota-publish.mjs")) {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const skipBuild = args.includes("--skip-build");
  try {
    const version = JSON.parse(readFileSync(join(ROOT, "apps", "web", "package.json"), "utf8")).version;
    const result = await publish({ version, dryRun, skipBuild });
    console.log(JSON.stringify(result, null, 2));
    if (dryRun) console.log("Dry run: no upload and no registration. Provide credentials to publish.");
    else console.log("Bundle registered inactive. Activate it in the admin UI with a TOTP step-up after QA.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

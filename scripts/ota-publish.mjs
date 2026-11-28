#!/usr/bin/env node
/**
 * Publish a built apps/web bundle to the self-hosted OTA registry.
 *
 * `pnpm ota:publish` has been in the runbook since Phase 8, but the script it
 * points at never existed. This is the missing piece between "a dist/ folder
 * was built" and "a client can actually download the update": it produces a
 * deterministic zip, uploads it to S3/R2-compatible storage, registers the
 * exact SHA-256 with services/ota, and activates it only when asked to.
 *
 * The service token is read from the environment and never printed or written
 * to a manifest. Registrations are inactive by default, exactly as the OTA
 * service intends -- a bad bundle must not reach every client unattended.
 *
 * Usage:
 *   pnpm ota:publish --dry-run
 *   pnpm ota:publish --version 1.2.3 --min-native-version 1.0.0 --activate
 */
import { createHash, createHmac } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
// The APK shell's version is the native version; the web package version is a
// different release train. Hardcoding 1.0.0 here made every bundle from a
// 0.1.0 shell fail the service's native gate before it could be applied.
const DEFAULT_MIN_NATIVE_VERSION = JSON.parse(
  readFileSync(path.join(ROOT, "apps/mobile/package.json"), "utf8"),
).version;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

/** Fixed DOS timestamp: the same dist always produces the same zip and digest. */
const ZIP_TIME = 0; // 00:00:00
const ZIP_DATE = 0x0021; // 1980-01-01

/** Minimal, dependency-free ZIP writer (stored entries, UTF-8 names). */
export function createZip(files) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); // local file header
    header.writeUInt16LE(20, 4); // version needed
    header.writeUInt16LE(0x0800, 6); // UTF-8 filenames
    header.writeUInt16LE(0, 8); // stored
    header.writeUInt16LE(ZIP_TIME, 10);
    header.writeUInt16LE(ZIP_DATE, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(nameBuf.length, 26);
    header.writeUInt16LE(0, 28);
    localChunks.push(header, nameBuf, data);
    centralChunks.push({ nameBuf, crc, size: data.length, offset });
    offset += header.length + nameBuf.length + data.length;
  }

  const directory = [];
  let directorySize = 0;
  for (const entry of centralChunks) {
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0); // central directory header
    header.writeUInt16LE(20, 4); // version made by
    header.writeUInt16LE(20, 6); // version needed
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(0, 10);
    header.writeUInt16LE(ZIP_TIME, 12);
    header.writeUInt16LE(ZIP_DATE, 14);
    header.writeUInt32LE(entry.crc, 16);
    header.writeUInt32LE(entry.size, 20);
    header.writeUInt32LE(entry.size, 24);
    header.writeUInt16LE(entry.nameBuf.length, 28);
    header.writeUInt16LE(0, 30); // extra
    header.writeUInt16LE(0, 32); // comment
    header.writeUInt16LE(0, 34); // disk start
    header.writeUInt16LE(0, 36); // internal attrs
    header.writeUInt32LE(0, 38); // external attrs
    header.writeUInt32LE(entry.offset, 42);
    directory.push(header, entry.nameBuf);
    directorySize += header.length + entry.nameBuf.length;
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(centralChunks.length, 8);
  eocd.writeUInt16LE(centralChunks.length, 10);
  eocd.writeUInt32LE(directorySize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localChunks, ...directory, eocd]);
}

export function collectFiles(dir) {
  const files = [];
  const walk = (current, prefix) => {
    const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, name);
      else if (entry.isFile()) files.push({ name, data: readFileSync(full) });
      // Symlinks are deliberately skipped: a dist built by an untrusted source
      // must not be able to make the publisher read outside dist/.
    }
  };
  walk(dir, "");
  if (files.length === 0) throw new Error(`no files found in ${dir}`);
  return files;
}

/** The OTA service rejects names containing path separators or "..". */
export function safeFilename(version) {
  const cleaned = version.replace(/[^0-9A-Za-z.-]/g, "-").replace(/\.\./g, "-");
  if (!/^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(cleaned)) throw new Error(`unsafe bundle version: ${version}`);
  return `web-${cleaned}.zip`;
}

function hmac(key, data) {
  return createHmac("sha256", key).update(data).digest();
}

/** SigV4 headers for a single PUT, so no SDK dependency is needed. */
export function s3Authorization({ endpoint, bucket, key, region, accessKey, secretKey, payloadHash, amzDate }) {
  const url = new URL(endpoint);
  const uri = `${url.pathname.replace(/\/$/, "")}/${bucket}/${key}`;
  const dateStamp = amzDate.slice(0, 8);
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const canonicalHeaders = `host:${url.host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = `PUT\n${uri}\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const canonicalHash = sha256(Buffer.from(canonicalRequest, "utf8"));
  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${canonicalHash}`;
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretKey}`, dateStamp), region), "s3"), "aws4_request");
  const signature = hmac(signingKey, stringToSign).toString("hex");
  return {
    // `uri` already contains the endpoint's pathname. Using the raw endpoint
    // here duplicated a path prefix (`/s3/s3/bundles/...`) and sent the PUT
    // somewhere the signature was never computed for.
    url: `${url.origin}${uri}`,
    headers: {
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}

function parseArgs(argv) {
  const opts = {
    version: "",
    minNativeVersion: DEFAULT_MIN_NATIVE_VERSION,
    mandatory: false,
    activate: false,
    skipBuild: false,
    dryRun: false,
    dist: path.join(ROOT, "apps/web/dist"),
    out: path.join(ROOT, "bundles"),
    help: false,
  };
  const needsValue = new Set(["--version", "--min-native-version", "--dist", "--out"]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--mandatory") opts.mandatory = true;
    else if (arg === "--activate") opts.activate = true;
    else if (arg === "--skip-build") opts.skipBuild = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (needsValue.has(arg)) {
      const value = argv[++i];
      if (!value) throw new Error(`${arg} needs a value`);
      if (arg === "--version") opts.version = value;
      if (arg === "--min-native-version") opts.minNativeVersion = value;
      if (arg === "--dist") opts.dist = path.resolve(value);
      if (arg === "--out") opts.out = path.resolve(value);
    } else throw new Error(`unknown option: ${arg}`);
  }
  return opts;
}

const USAGE = `Usage: pnpm ota:publish [options]

  --version <semver>            bundle version (default: apps/web/package.json)
  --min-native-version <semver> minimum APK version (default: apps/mobile/package.json version)
  --mandatory                   mark the bundle as a forced update
  --activate                    activate after registering (default: inactive)
  --skip-build                  publish the existing apps/web/dist
  --dry-run                     build the zip and checksum; do not upload or register
  --dist <dir>                  alternate built SPA directory
  --out <dir>                   output directory for the zip and manifest

Environment:
  OTA_URL                       OTA service URL (default: http://localhost:3009)
  OTA_SERVICE_TOKEN             internal service token (or SERVICE_TOKEN)
  OTA_S3_ENDPOINT, OTA_S3_BUCKET, OTA_S3_ACCESS_KEY_ID, OTA_S3_SECRET_ACCESS_KEY
  OTA_S3_REGION                 defaults to us-east-1
  OTA_BUNDLE_DIR                local directory instead of S3 (useful for MinIO mounts)
`;

async function uploadBundle(zip, filename, env) {
  const bundleDir = env.OTA_BUNDLE_DIR;
  if (bundleDir) {
    mkdirSync(bundleDir, { recursive: true });
    writeFileSync(path.join(bundleDir, filename), zip);
    return `local directory ${bundleDir}`;
  }

  const endpoint = env.OTA_S3_ENDPOINT;
  const bucket = env.OTA_S3_BUCKET;
  const accessKey = env.OTA_S3_ACCESS_KEY_ID || env.AWS_ACCESS_KEY_ID;
  const secretKey = env.OTA_S3_SECRET_ACCESS_KEY || env.AWS_SECRET_ACCESS_KEY;
  if (!endpoint || !bucket || !accessKey || !secretKey) {
    throw new Error(
      "OTA storage is not configured. Set OTA_S3_ENDPOINT, OTA_S3_BUCKET, " +
        "OTA_S3_ACCESS_KEY_ID and OTA_S3_SECRET_ACCESS_KEY (or OTA_BUNDLE_DIR), " +
        "or use --dry-run to build the bundle only.",
    );
  }
  const payloadHash = sha256(zip);
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
  const signed = s3Authorization({
    endpoint,
    bucket,
    key: filename,
    region: env.OTA_S3_REGION || "us-east-1",
    accessKey,
    secretKey,
    payloadHash,
    amzDate,
  });
  const response = await fetch(signed.url, {
    method: "PUT",
    headers: { ...signed.headers, "content-type": "application/zip" },
    body: zip,
  });
  if (!response.ok) {
    const body = (await response.text()).slice(0, 300);
    throw new Error(`bundle upload failed (${response.status}): ${body}`);
  }
  return "object storage";
}

async function registerBundle(manifest, env, activate) {
  const base = (env.OTA_URL || "http://localhost:3009").replace(/\/$/, "");
  const token = env.OTA_SERVICE_TOKEN || env.SERVICE_TOKEN;
  if (!token) throw new Error("OTA_SERVICE_TOKEN (or SERVICE_TOKEN) is required to register a bundle");
  const headers = { "content-type": "application/json", "x-service-token": token };
  const registered = await fetch(`${base}/internal/bundles`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      version: manifest.version,
      filename: manifest.filename,
      checksum: manifest.checksum,
      minNativeVersion: manifest.minNativeVersion,
      mandatory: manifest.mandatory,
    }),
  });
  let id;
  if (registered.ok) {
    id = (await registered.json())?.data?.id;
  } else {
    const body = (await registered.text()).slice(0, 300);
    // An --activate run can register the bundle, then fail at the PATCH on a
    // transient 5xx. Re-running used to die on the POST with 409 and could
    // never finish activation. Reuse the existing row only when its version,
    // checksum and filename match the bytes we just built; never blindly
    // activate a different bundle that happens to claim the same version.
    if (registered.status !== 409 || !/"code"\s*:\s*"DUPLICATE"/.test(body)) {
      throw new Error(`OTA registration failed (${registered.status}): ${body}`);
    }
    const listed = await fetch(`${base}/internal/bundles`, { headers });
    if (!listed.ok) {
      const detail = (await listed.text()).slice(0, 300);
      throw new Error(`OTA bundle lookup after duplicate failed (${listed.status}): ${detail}`);
    }
    const items = (await listed.json())?.data?.items;
    const match = Array.isArray(items)
      ? items.find(
          (item) =>
            item?.version === manifest.version &&
            String(item?.checksum ?? "").toLowerCase() === manifest.checksum.toLowerCase() &&
            String(item?.bundleUrl ?? "").endsWith(`/${manifest.filename}`),
        )
      : undefined;
    if (!match?.id) {
      throw new Error(
        `OTA version ${manifest.version} is already registered with different content; refusing to activate it`,
      );
    }
    id = match.id;
  }
  if (!activate) return "registered (inactive)";
  if (!id) throw new Error("OTA registration response did not include a bundle id; bundle was NOT activated");
  const activated = await fetch(`${base}/internal/bundles/${id}`, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ active: true }),
  });
  if (!activated.ok) {
    const body = (await activated.text()).slice(0, 300);
    throw new Error(`OTA activation failed for bundle ${id} (${activated.status}): ${body}`);
  }
  return `registered and activated (id ${id})`;
}

/**
 * Build/publish a bundle. Exported so the unit test can exercise zip creation
 * and the checksum contract without touching a network or a service token.
 */
export async function run(argv = process.argv.slice(2), env = process.env) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(USAGE);
    return null;
  }

  const version = opts.version || JSON.parse(readFileSync(path.join(ROOT, "apps/web/package.json"), "utf8")).version;
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`invalid semver for OTA bundle: ${version}`);
  }
  const filename = safeFilename(version);
  if (!opts.skipBuild) {
    const build = spawnSync("pnpm", ["--filter", "@gp/web", "build"], { cwd: ROOT, stdio: "inherit", env });
    if (build.status !== 0) throw new Error("apps/web build failed; nothing was published");
  }

  const files = collectFiles(opts.dist);
  const zip = createZip(files);
  const checksum = sha256(zip);
  mkdirSync(opts.out, { recursive: true });
  const zipPath = path.join(opts.out, filename);
  writeFileSync(zipPath, zip);
  const manifest = {
    version,
    filename,
    checksum,
    size: zip.length,
    fileCount: files.length,
    minNativeVersion: opts.minNativeVersion,
    mandatory: opts.mandatory,
    createdAt: new Date().toISOString(),
  };
  writeFileSync(path.join(opts.out, `${filename}.json`), JSON.stringify(manifest, null, 2) + "\n");

  if (opts.dryRun) {
    console.log(`OTA dry run: ${filename} (${manifest.size} bytes, sha256 ${checksum})`);
    return manifest;
  }

  // Upload the ZIP bytes, not zipPath: the registered checksum and the SigV4
  // payload hash are both computed over the buffer we actually send.
  const uploadedTo = await uploadBundle(zip, filename, env);
  const state = await registerBundle(manifest, env, opts.activate);
  console.log(`OTA bundle ${version}: uploaded to ${uploadedTo}, ${state}; sha256 ${checksum}`);
  return manifest;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  run().catch((err) => {
    console.error(`ota:publish: ${err.message}`);
    process.exitCode = 1;
  });
}

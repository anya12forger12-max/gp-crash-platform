/**
 * Publish an OTA bundle: build the SPA, zip dist, hash it, upload it, register it
 * with the OTA service as INACTIVE.
 *
 * 07_ANDROID_APK.md §OTA: `pnpm ota:publish` must build apps/web, zip dist,
 * compute SHA-256, upload to object storage and register the bundle. The service
 * deliberately registers bundles inactive, so running this script never changes
 * what clients receive; activation is a separate, human QA decision in the
 * admin console.
 *
 * Object storage is intentionally reached through `OTA_UPLOAD_COMMAND`: CI (and
 * local MinIO) already have an S3 client and credentials, and inventing a second
 * signed-request implementation here would be another place to keep secrets.
 * The command receives OTA_BUNDLE_PATH / OTA_BUNDLE_FILENAME / OTA_BUNDLE_SHA256
 * in its environment and must copy the single zip to the CDN prefix.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export interface PublishOptions {
  version: string;
  minNativeVersion: string;
  mandatory: boolean;
  distDir: string;
  outDir: string;
  internalUrl: string;
  serviceToken: string;
  cdnBaseUrl: string;
  uploadCommand: string;
  /** 0 = no registration (dry run); otherwise 1. */
  register: boolean;
  skipBuild: boolean;
}

export interface PublishResult {
  version: string;
  filename: string;
  checksum: string;
  /** True when this run registered a new bundle; false for a dry run or a replay. */
  registered: boolean;
  alreadyRegistered: boolean;
  bundleUrl: string;
}

/** Filenames travel in a URL and are validated again by the OTA service. */
export function bundleFilename(version: string): string {
  if (!/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.]+)?$/.test(version)) {
    throw new Error(`OTA_VERSION must be a semver string, got ${JSON.stringify(version)}`);
  }
  return `web-bundle-${version}.zip`;
}

/** A digest that does not match this cannot be verified by the client. */
export function isSha256(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}

export function registerBody(opts: Pick<PublishOptions, "version" | "minNativeVersion" | "mandatory"> & {
  filename: string;
  checksum: string;
}) {
  return {
    version: opts.version,
    filename: opts.filename,
    checksum: opts.checksum,
    minNativeVersion: opts.minNativeVersion,
    mandatory: opts.mandatory,
  };
}

export function optionsFromEnv(env: NodeJS.ProcessEnv): PublishOptions {
  const webPkg = JSON.parse(readFileSync(join(ROOT, "apps/web/package.json"), "utf8")) as { version: string };
  const gradle = readFileSync(join(ROOT, "apps/mobile/android/app/build.gradle"), "utf8");
  // The APK's versionName is tag-driven. An APK release exports GP_VERSION_NAME;
  // otherwise fall back to the literal default in build.gradle, which is also
  // what a locally built debug APK reports.
  const native =
    env.GP_VERSION_NAME?.trim() ||
    gradle.match(/defaultVersionName\s*=\s*"([^"]+)"/)?.[1] ||
    gradle.match(/versionName\s+"([^"]+)"/)?.[1];
  if (!native) throw new Error("cannot read native versionName from apps/mobile/android/app/build.gradle (or GP_VERSION_NAME)");
  // An empty string is what a tag-triggered run passes for an unsupplied
  // workflow input; treat it as absent rather than as an invalid version.
  const version = env.OTA_VERSION?.trim() || webPkg.version;
  // Validate here as well as inside bundleFilename: a bad version must fail before
  // a build, not after an upload.
  bundleFilename(version);
  return {
    version,
    minNativeVersion: env.OTA_MIN_NATIVE_VERSION?.trim() || native,
    mandatory: env.OTA_MANDATORY === "1",
    distDir: resolve(env.OTA_DIST_DIR ?? join(ROOT, "apps/web/dist")),
    outDir: resolve(env.OTA_OUT_DIR ?? join(ROOT, ".artifacts/ota")),
    internalUrl: env.OTA_INTERNAL_URL ?? "",
    serviceToken: env.OTA_SERVICE_TOKEN ?? "",
    cdnBaseUrl: env.CDN_BASE_URL ?? "",
    uploadCommand: env.OTA_UPLOAD_COMMAND ?? "",
    register: env.OTA_REGISTER !== "0",
    skipBuild: env.OTA_SKIP_BUILD === "1",
  };
}

async function registeredChecksum(
  opts: PublishOptions,
  fetchImpl: typeof fetch,
): Promise<string> {
  const url = `${opts.internalUrl.replace(/\/$/, "")}/internal/bundles`;
  const res = await fetchImpl(url, {
    headers: { "x-service-token": opts.serviceToken },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`cannot verify duplicate bundle: GET ${url} returned HTTP ${res.status}`);
  }
  const body = (await res.json()) as {
    data?: { items?: Array<{ version?: string; checksum?: string }> };
  };
  const row = body.data?.items?.find((item) => item.version === opts.version);
  if (!row?.checksum) {
    throw new Error(`cannot verify duplicate bundle: version ${opts.version} not in registry`);
  }
  return row.checksum;
}

export async function publish(opts: PublishOptions, fetchImpl: typeof fetch = fetch): Promise<PublishResult> {
  if (!opts.skipBuild) {
    execFileSync("pnpm", ["--filter", "@gp/web", "build"], { cwd: ROOT, stdio: "inherit" });
  }
  if (!existsSync(join(opts.distDir, "index.html"))) {
    throw new Error(`no SPA build at ${opts.distDir}: build apps/web first`);
  }

  const filename = bundleFilename(opts.version);
  mkdirSync(opts.outDir, { recursive: true });
  const path = join(opts.outDir, filename);
  execFileSync("zip", ["-q", "-r", path, "."], { cwd: opts.distDir });
  const checksum = createHash("sha256").update(readFileSync(path)).digest("hex");
  if (!isSha256(checksum)) throw new Error(`computed an invalid checksum: ${checksum}`);

  if (opts.uploadCommand) {
    execFileSync("sh", ["-c", opts.uploadCommand], {
      cwd: ROOT,
      stdio: "inherit",
      env: {
        ...process.env,
        OTA_BUNDLE_PATH: path,
        OTA_BUNDLE_FILENAME: filename,
        OTA_BUNDLE_SHA256: checksum,
      },
    });
  }

  let registered = false;
  let alreadyRegistered = false;
  if (opts.register) {
    if (!opts.internalUrl || !opts.serviceToken) {
      throw new Error("OTA_INTERNAL_URL and OTA_SERVICE_TOKEN are required (set OTA_REGISTER=0 for a local dry run)");
    }
    const url = `${opts.internalUrl.replace(/\/$/, "")}/internal/bundles`;
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-service-token": opts.serviceToken },
      body: JSON.stringify(registerBody({ ...opts, filename, checksum })),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 409) {
      // A retried tag run must not republish a different zip under the same
      // version: the registry is the authority on which digest won. Treating
      // every 409 as a harmless replay let a changed bundle silently lose the
      // race while CI reported success against the wrong bytes.
      const existing = await registeredChecksum(opts, fetchImpl);
      if (existing !== checksum) {
        throw new Error(
          `bundle ${opts.version} is already registered with a different checksum ${existing}, refusing to report success for ${checksum}`,
        );
      }
      alreadyRegistered = true;
      console.warn(`bundle ${opts.version} is already registered with the same checksum; upload kept for inspection but not activated`);
    } else if (!res.ok) {
      throw new Error(`bundle registration failed: HTTP ${res.status} ${await res.text()}`);
    } else {
      registered = true;
    }
  }

  const bundleUrl = opts.cdnBaseUrl
    ? `${opts.cdnBaseUrl.replace(/\/$/, "")}/${filename}`
    : filename;
  return { version: opts.version, filename, checksum, registered, alreadyRegistered, bundleUrl };
}

export async function main(): Promise<void> {
  const result = await publish(optionsFromEnv(process.env));
  // One machine-readable line at the end: CI turns this into its release notes.
  console.log(`OTA_PUBLISH_RESULT=${JSON.stringify(result)}`);
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invoked) {
  void main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}

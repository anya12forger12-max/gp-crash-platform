/**
 * Semver-lite comparison: enough for "is the client behind this bundle?".
 *
 * The subtlety is prerelease ordering. A missing segment is not a zero -- treating
 * it as one puts the two sides on different paths, and comparing the leftover
 * prerelease marker as a *string* against the number 0 inverts the result, because
 * digits sort before letters: "beta" > "0" would rank `1.2.0-beta.1` as *newer*
 * than `1.2.0`. That is backwards, and OTA is where it bites hardest: a client on
 * a stable bundle would be offered the prerelease of the version it already runs,
 * and would install unreleased code over a working app.
 *
 * So an absent segment means "this side is the release", and the side carrying the
 * prerelease is the lower version. Numeric identifiers rank below alphanumeric
 * ones, as semver requires, so `1.2.0-1` precedes `1.2.0-beta`.
 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .replace(/^v/i, "")
      .split(/[.-]/)
      .map((p) => (/^\d+$/.test(p) ? Number(p) : p));
  const left = parse(a);
  const right = parse(b);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const l = left[i];
    const r = right[i];
    if (l === undefined && r === undefined) continue;
    // the longer version extends the shorter with a prerelease, so it is the older
    if (l === undefined) return typeof r === "number" ? 0 : 1;
    if (r === undefined) return typeof l === "number" ? 0 : -1;
    if (typeof l === "number" && typeof r === "number") {
      if (l !== r) return l < r ? -1 : 1;
      continue;
    }
    // numeric identifiers have lower precedence than alphanumeric ones
    if (typeof l === "number") return -1;
    if (typeof r === "number") return 1;
    if (l !== r) return String(l) < String(r) ? -1 : 1;
  }
  return 0;
}

/** A SHA-256 digest is 64 lowercase hex characters. */
export function isSha256(value: string): boolean {
  return /^[0-9a-f]{64}$/i.test(value.trim());
}

/** A bundle filename that could escape the CDN prefix, e.g. "../../etc/passwd". */
export function isSafeFilename(name: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(name) && !name.includes("..");
}

export interface VersionAnswer {
  updateAvailable: boolean;
  version: string;
  bundleUrl: string;
  checksum: string;
  mandatory: boolean;
  minNativeVersion?: string;
  /** True when a newer bundle exists but needs a newer native wrapper. */
  nativeUpdateRequired: boolean;
  /** Direct APK URL to send the client to when nativeUpdateRequired is true. */
  apkUrl: string;
}

export interface CandidateBundle {
  version: string;
  bundleUrl: string;
  checksum: string;
  mandatory: boolean;
  minNativeVersion: string;
  active: boolean;
}

/**
 * Decide what a client should be offered.
 *
 * The bundle must be active, and the client's native wrapper must be at least the
 * bundle's `min_native_version` — otherwise the SPA would install code the shell
 * cannot run (APK prompt Phase 8).
 */
export function resolveVersion(
  bundles: CandidateBundle[],
  client: { current: string; native: string },
): VersionAnswer | null {
  const eligible = bundles
    .filter((b) => b.active)
    // gate on the wrapper version before anything else
    .filter((b) => compareVersions(client.native, b.minNativeVersion) >= 0)
    // and never offer what the client already runs
    .filter((b) => compareVersions(b.version, client.current) > 0)
    .sort((a, b) => compareVersions(b.version, a.version));

  const best = eligible[0];
  if (!best) return null;
  return {
    updateAvailable: true,
    version: best.version,
    bundleUrl: best.bundleUrl,
    checksum: best.checksum,
    mandatory: best.mandatory,
    minNativeVersion: best.minNativeVersion,
    nativeUpdateRequired: false,
    apkUrl: "",
  };
}

/**
 * The version-control prompt's native gate: if a published bundle would apply
 * to this client but needs a newer APK, tell the client to upgrade the shell
 * instead of silently answering "no update". Without this, a wrapper stuck on
 * an old native version can never learn that an APK upgrade is available.
 */
export function nativeGateBlocker(
  bundles: CandidateBundle[],
  client: { current: string; native: string },
): string | null {
  const blocking = bundles
    .filter((b) => b.active)
    // only bundles that would otherwise be an update for this client
    .filter((b) => compareVersions(b.version, client.current) > 0)
    // ...but whose shell requirement the client does not meet
    .filter((b) => compareVersions(client.native, b.minNativeVersion) < 0)
    .sort((a, b) => compareVersions(b.version, a.version))[0];
  return blocking?.minNativeVersion ?? null;
}

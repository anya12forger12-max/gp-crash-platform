/** Semver-lite comparison: enough for "is the client behind this bundle?". */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .replace(/^v/i, "")
      .split(/[.-]/)
      .map((p) => (/^\d+$/.test(p) ? Number(p) : p));
  const left = parse(a);
  const right = parse(b);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const l = left[i] ?? 0;
    const r = right[i] ?? 0;
    if (typeof l === "number" && typeof r === "number") {
      if (l !== r) return l < r ? -1 : 1;
    } else if (String(l) !== String(r)) {
      return String(l) < String(r) ? -1 : 1;
    }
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
  };
}

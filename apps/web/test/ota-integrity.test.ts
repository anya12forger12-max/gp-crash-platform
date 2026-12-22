import { describe, it, expect } from "vitest";

import { isSha256, isVerifiableUpdate, type AppVersionAnswer } from "../src/api/client.js";

/**
 * The OTA contract as the *client* sees it.
 *
 * The server side of this was already verified against a real database: the
 * checksum is lower-cased on the way in so a case-sensitive comparison cannot pass
 * on a differently-cased digest. What was missing was the other end.
 *
 * `apps/web/src` contained no occurrence of "checksum", "sha256", "digest" or
 * "integrity" at all. The API client's declared response type listed only
 * `{ updateAvailable, version, mandatory }`, so the digest the OTA service goes to
 * the trouble of computing, storing and normalising was discarded at the type
 * boundary and nothing downstream could check it.
 *
 * This matters more than a tidy-up because the notice can be **mandatory**. A
 * client that honours an unverifiable update notice is a client that trusts
 * whoever answered the request -- and the endpoint answering it is reachable by
 * anything that can intercept or spoof one response.
 */

const sha = (n: string) => n.repeat(64);

const answer = (over: Partial<AppVersionAnswer> = {}): AppVersionAnswer => ({
  updateAvailable: true,
  version: "1.2.0",
  bundleUrl: "https://cdn.example.test/1.2.0.zip",
  checksum: sha("a"),
  mandatory: false,
  minNativeVersion: "1.0.0",
  nativeUpdateRequired: false,
  apkUrl: "",
  ...over,
});

describe("an update notice must be verifiable before it is honoured", () => {
  it("accepts a notice that carries a well-formed digest", () => {
    expect(isVerifiableUpdate(answer())).toBe(true);
  });

  it("has nothing to verify when there is no update", () => {
    // `updateAvailable: false` legitimately carries an empty checksum, and treating
    // that as a failure would block every up-to-date client
    expect(isVerifiableUpdate(answer({ updateAvailable: false, checksum: "", bundleUrl: "" }))).toBe(true);
  });

  it("refuses an update with no checksum", () => {
    expect(isVerifiableUpdate(answer({ checksum: "" }))).toBe(false);
  });

  it("refuses a checksum that is not 64 hex characters", () => {
    expect(isVerifiableUpdate(answer({ checksum: "deadbeef" }))).toBe(false);
    expect(isVerifiableUpdate(answer({ checksum: sha("a").slice(0, 63) }))).toBe(false);
    expect(isVerifiableUpdate(answer({ checksum: `${sha("a") }0` }))).toBe(false);
  });

  it("refuses a checksum in the wrong case, matching the server's normalisation", () => {
    // the service lower-cases on the way in precisely so a client comparing
    // case-sensitively cannot pass on a differently-cased digest and skip the check
    expect(isVerifiableUpdate(answer({ checksum: sha("A") }))).toBe(false);
    expect(isVerifiableUpdate(answer({ checksum: sha("F") }))).toBe(false);
  });

  it("refuses an update with no bundle to fetch", () => {
    expect(isVerifiableUpdate(answer({ bundleUrl: "" }))).toBe(false);
    expect(isVerifiableUpdate(answer({ bundleUrl: "   " }))).toBe(false);
  });

  it("recognises a digest the same way the service does", () => {
    expect(isSha256(sha("a"))).toBe(true);
    expect(isSha256(` ${sha("a")} `)).toBe(true);
    expect(isSha256(sha("A"))).toBe(false);
    expect(isSha256("")).toBe(false);
  });
});
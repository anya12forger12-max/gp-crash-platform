import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";

import { PgOtaRepository } from "../../services/ota/src/repo.js";
import { compareVersions, resolveVersion } from "../../services/ota/src/bundle.js";

/**
 * The OTA service, against a real database.
 *
 * OTA decides which bundle a running client downloads and executes, so its
 * invariants are: one active bundle per native-version range, never hand a client
 * a bundle its wrapper is too old to run, and hand it a checksum it can verify
 * what it received.
 *
 * The schema already carries a partial unique index for the first of those, which
 * is the right tool -- a Map has no such thing, and would happily hold two active
 * bundles. What a fake cannot show is what happens when two operators act at once:
 * whether the loser of the race gets a clean outcome or a raw database error.
 */

const BASE_IT_URL = process.env.IT_DATABASE_URL ?? "";
const DATABASE_URL = BASE_IT_URL ? `${BASE_IT_URL.split("?")[0]}?options=-csearch_path%3Dota` : "";

if (!DATABASE_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

let pool: Pool;
let repo: PgOtaRepository;

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 8 });
  repo = new PgOtaRepository(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await pool.query("DELETE FROM app_bundles");
});

const bundle = (version: string, minNativeVersion = "1.0.0") => ({
  version,
  filename: `bundle-${version}.zip`,
  checksum: randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, ""),
  minNativeVersion,
  mandatory: false,
});

const activeFor = async () =>
  (await repo.list()).filter((b) => b.active).map((b) => b.version).sort();

describe("ota bundles, executed by Postgres", () => {
  it("compares versions numerically per segment, not as strings", () => {
    /**
     * The obvious implementation compares strings, and "1.10.0" < "1.9.0" is then
     * true -- which silently offers a bundle requiring 1.10.0 to a 1.9.0 wrapper, or
     * hides a newer bundle from an older client. Both directions are pinned here.
     */
    expect(compareVersions("1.10.0", "1.9.0")).toBeGreaterThan(0);
    expect(compareVersions("1.9.0", "1.10.0")).toBeLessThan(0);
    expect(compareVersions("1.2", "1.2.0")).toBe(0);
    expect(compareVersions("v2.0.0", "2.0.0")).toBe(0);
    // a prerelease is older than the release it leads to. This is the case that
    // was inverted: `?? 0` made the leftover marker compare as a string against 0,
    // and digits sort before letters, so the beta came out *newer* and a stable
    // client would have been offered the prerelease of the version it already ran.
    expect(compareVersions("1.2.0-beta.1", "1.2.0")).toBeLessThan(0);
    expect(compareVersions("1.2.0", "1.2.0-beta.1")).toBeGreaterThan(0);
    // numeric identifiers rank below alphanumeric ones, as semver requires
    expect(compareVersions("1.2.0-1", "1.2.0-beta")).toBeLessThan(0);
    expect(compareVersions("1.2.0-beta.1", "1.2.0-beta.2")).toBeLessThan(0);
  });

  it("keeps a checksum so a client can verify what it downloaded", async () => {
    const row = await repo.register({ ...bundle("1.0.1"), bundleUrl: "https://cdn.example.test/1.0.1.zip" });
    // lower-cased on the way in, so a case-sensitive client comparison cannot pass
    // on a differently-cased digest and skip verification
    expect(row.checksum).toBe(row.checksum.toLowerCase());
    expect(row.checksum).toHaveLength(64);

    const found = await repo.findByVersion("1.0.1");
    expect(found?.checksum).toBe(row.checksum);
    expect(found?.active).toBe(false);
    expect(await repo.findByVersion("9.9.9")).toBeNull();
  });

  it("keeps one active bundle per native-version range", async () => {
    const a = await repo.register({ ...bundle("1.0.1", "1.0.0"), bundleUrl: "https://cdn.example.test/a.zip" });
    const b = await repo.register({ ...bundle("1.0.2", "1.0.0"), bundleUrl: "https://cdn.example.test/b.zip" });

    expect(await repo.activate(a.id)).not.toBeNull();
    expect(await activeFor()).toEqual(["1.0.1"]);

    // activating the newer one retires the old for the same range
    expect(await repo.activate(b.id)).not.toBeNull();
    expect(await activeFor()).toEqual(["1.0.2"]);

    // a different range is an independent wrapper population and stays active
    const other = await repo.register({ ...bundle("2.0.0", "2.0.0"), bundleUrl: "https://cdn.example.test/c.zip" });
    await repo.activate(other.id);
    expect(await activeFor()).toEqual(["1.0.2", "2.0.0"]);
  });

  it("lets two concurrent activations resolve to one winner, without erroring", async () => {
    const a = await repo.register({ ...bundle("1.0.1", "1.0.0"), bundleUrl: "https://cdn.example.test/a.zip" });
    const b = await repo.register({ ...bundle("1.0.2", "1.0.0"), bundleUrl: "https://cdn.example.test/b.zip" });

    /**
     * `activate` retires the incumbent and promotes the newcomer in two separate
     * statements with no transaction between them, so under concurrency both can
     * pass the "retire" step before either promotes. The partial unique index then
     * refuses the second promotion -- correct as a safety net, but the operator sees
     * a raw constraint violation rather than a clean "superseded" outcome.
     */
    const settled = await Promise.allSettled([repo.activate(a.id), repo.activate(b.id)]);
    const rejected = settled.filter((s) => s.status === "rejected");
    expect(rejected).toEqual([]);

    // and whichever won, exactly one bundle is active
    expect(await activeFor()).toHaveLength(1);
  });

  it("never offers a bundle to a wrapper too old to run it", async () => {
    const row = await repo.register({ ...bundle("3.0.0", "2.5.0"), bundleUrl: "https://cdn.example.test/n.zip" });
    await repo.activate(row.id);
    const bundles = await repo.list();

    // a 2.4 wrapper must not be handed something that needs 2.5: the shell could not
    // run the code, and the client would install a broken app
    expect(resolveVersion(bundles, { current: "2.4.0", native: "2.4.9" })).toBeNull();
    // a 2.5 wrapper may
    expect(resolveVersion(bundles, { current: "2.0.0", native: "2.5.0" })?.version).toBe("3.0.0");
    // and 2.10 must clear 2.5 -- the case a string comparison gets wrong
    expect(resolveVersion(bundles, { current: "2.0.0", native: "2.10.0" })?.version).toBe("3.0.0");
  });

  it("never offers a stable client a prerelease of the version it already runs", async () => {
    const stable = await repo.register({ ...bundle("1.2.0", "1.0.0"), bundleUrl: "https://cdn.example.test/s.zip" });
    await repo.activate(stable.id);
    const beta = await repo.register({ ...bundle("1.2.0-beta.1", "1.0.0"), bundleUrl: "https://cdn.example.test/b.zip" });

    const bundles = (await repo.list()).map((b) => ({ ...b, active: b.id === beta.id }));
    // the client already runs the stable 1.2.0; the beta is older and must not be
    // offered as an upgrade, or the app installs unreleased code over a working one
    expect(resolveVersion(bundles, { current: "1.2.0", native: "1.0.0" })).toBeNull();
  });

  it("never offers a client the bundle it already runs", async () => {
    const row = await repo.register({ ...bundle("3.0.0", "1.0.0"), bundleUrl: "https://cdn.example.test/n.zip" });
    await repo.activate(row.id);
    const bundles = await repo.list();

    // already current: re-downloading and re-installing on every launch would be a
    // pointless download of tens of megabytes each time
    expect(resolveVersion(bundles, { current: "3.0.0", native: "1.0.0" })).toBeNull();
    expect(resolveVersion(bundles, { current: "2.9.9", native: "1.0.0" })?.version).toBe("3.0.0");
  });

  it("deactivates cleanly, leaving nothing served", async () => {
    const row = await repo.register({ ...bundle("1.0.1"), bundleUrl: "https://cdn.example.test/a.zip" });
    await repo.activate(row.id);
    expect(await activeFor()).toEqual(["1.0.1"]);

    await repo.deactivate(row.id);
    expect(await activeFor()).toEqual([]);
    // and activating an unknown id is a clean null, not a throw
    expect(await repo.activate(9_999_999)).toBeNull();
  });
});
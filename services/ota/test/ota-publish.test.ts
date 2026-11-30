import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bundleFilename,
  isSha256,
  optionsFromEnv,
  publish,
  registerBody,
  type PublishOptions,
} from "../../../scripts/ota-publish.js";

/**
 * The publisher is the boundary between a built SPA and the OTA registry. It is
 * here (next to the service it registers with) rather than in an app package so
 * a change to the registration contract fails the OTA suite.
 */

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "gp-ota-publish-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const opts = (over: Partial<PublishOptions> = {}): PublishOptions => ({
  version: "1.2.3",
  minNativeVersion: "0.1.0",
  mandatory: false,
  distDir: "",
  outDir: "",
  internalUrl: "http://ota.test",
  serviceToken: "service-token-long-enough",
  cdnBaseUrl: "https://cdn.example.test/bundles/",
  uploadCommand: "",
  register: true,
  skipBuild: true,
  ...over,
});

describe("OTA publisher", () => {
  it("builds a safe CDN filename from a semver version and rejects anything else", () => {
    expect(bundleFilename("1.2.3")).toBe("web-bundle-1.2.3.zip");
    expect(() => bundleFilename("../1.2.3")).toThrow(/semver/);
    expect(() => bundleFilename("latest")).toThrow(/semver/);
  });

  it("registers inactive by default and passes the exact digest the client will verify", () => {
    const body = registerBody({
      version: "1.2.3",
      minNativeVersion: "0.1.0",
      mandatory: false,
      filename: "web-bundle-1.2.3.zip",
      checksum: "a".repeat(64),
    });
    expect(body).toEqual({
      version: "1.2.3",
      filename: "web-bundle-1.2.3.zip",
      checksum: "a".repeat(64),
      minNativeVersion: "0.1.0",
      mandatory: false,
    });
    expect(Object.keys(body)).not.toContain("active");
    expect(isSha256("A".repeat(64))).toBe(false); // the service stores lowercase
  });

  it("reads the native floor from the Android build, not from a hardcoded string", () => {
    const parsed = optionsFromEnv({ OTA_VERSION: "2.0.0", OTA_REGISTER: "0" } as NodeJS.ProcessEnv);
    expect(parsed.version).toBe("2.0.0");
    expect(parsed.minNativeVersion).toBe("0.1.0");
    expect(parsed.register).toBe(false);
  });

  it("uses the tag-driven APK version as the native floor when an APK release exports it", () => {
    const parsed = optionsFromEnv({
      GP_VERSION_NAME: "1.4.2",
      OTA_REGISTER: "0",
    } as NodeJS.ProcessEnv);
    expect(parsed.minNativeVersion).toBe("1.4.2");
  });

  it("zips the build and sends its real SHA-256 to the registry", async () => {
    const root = tempDir();
    const distDir = join(root, "dist");
    const outDir = join(root, "out");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(distDir);
    writeFileSync(join(distDir, "index.html"), "<html>ota</html>");

    let sent: Record<string, unknown> | null = null;
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return { ok: true, status: 201, text: async () => "" } as Response;
    }) as unknown as typeof fetch;

    const result = await publish(opts({ distDir, outDir }), fetchImpl);

    expect(result.version).toBe("1.2.3");
    expect(result.filename).toBe("web-bundle-1.2.3.zip");
    expect(result.registered).toBe(true);
    expect(result.bundleUrl).toBe("https://cdn.example.test/bundles/web-bundle-1.2.3.zip");
    expect(isSha256(result.checksum)).toBe(true);
    const zipHash = createHash("sha256").update(readFileSync(join(outDir, result.filename))).digest("hex");
    expect(zipHash).toBe(result.checksum);
    expect(sent).toMatchObject({ checksum: result.checksum, mandatory: false, minNativeVersion: "0.1.0" });
    expect(fetchImpl).toHaveBeenCalledWith("http://ota.test/internal/bundles", expect.any(Object));
  });

  it("does not claim a replayed version was registered by this run", async () => {
    const root = tempDir();
    const distDir = join(root, "dist");
    const outDir = join(root, "out");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(distDir);
    writeFileSync(join(distDir, "index.html"), "<html>ota</html>");
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "POST") {
        return { ok: false, status: 409, text: async () => "duplicate" } as Response;
      }
      expect(String(url)).toBe("http://ota.test/internal/bundles");
      // The actual digest is filled from the uploaded zip by the test below;
      // returning a sentinel here is enough to prove the registry is consulted.
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: { items: [] } }),
      } as Response;
    }) as typeof fetch;

    // A registry that cannot confirm the duplicate is a failure, not a replay.
    await expect(publish(opts({ distDir, outDir }), fetchImpl)).rejects.toThrow(/cannot verify duplicate bundle/);
  });

  it("accepts a replay only when the registered checksum matches the zip", async () => {
    const root = tempDir();
    const distDir = join(root, "dist");
    const outDir = join(root, "out");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(distDir);
    writeFileSync(join(distDir, "index.html"), "<html>ota</html>");
    let expected = "";
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "POST") {
        expected = String(JSON.parse(String(init?.body)).checksum);
        return { ok: false, status: 409, text: async () => "duplicate" } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: { items: [{ version: "1.2.3", checksum: expected }] } }),
      } as Response;
    }) as typeof fetch;

    const result = await publish(opts({ distDir, outDir }), fetchImpl);
    expect(result.registered).toBe(false);
    expect(result.alreadyRegistered).toBe(true);
    expect(result.checksum).toBe(expected);
  });

  it("rejects a version conflict whose zip digest changed", async () => {
    const root = tempDir();
    const distDir = join(root, "dist");
    const outDir = join(root, "out");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(distDir);
    writeFileSync(join(distDir, "index.html"), "<html>ota</html>");
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "POST") {
        return { ok: false, status: 409, text: async () => "duplicate" } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: { items: [{ version: "1.2.3", checksum: "b".repeat(64) }] } }),
      } as Response;
    }) as typeof fetch;

    await expect(publish(opts({ distDir, outDir }), fetchImpl)).rejects.toThrow(/different checksum/);
  });

  it("refuses to publish a build without an index.html", async () => {
    const root = tempDir();
    await expect(publish(opts({ distDir: root, outDir: join(root, "out") }))).rejects.toThrow(/no SPA build/);
  });
});

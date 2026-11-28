// @vitest-environment jsdom
import { beforeEach, describe, it, expect, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { Capacitor } from "@capacitor/core";

vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: async ({ key }: { key: string }) => ({ value: localStorage.getItem(key) }),
    set: async ({ key, value }: { key: string; value: string }) => {
      localStorage.setItem(key, value);
    },
    remove: async ({ key }: { key: string }) => {
      localStorage.removeItem(key);
    },
  },
}));

import type { AppVersionAnswer } from "../src/api/client.js";
import {
  OTA_BUNDLE_VERSION_KEY,
  OTA_PENDING_BUNDLE_VERSION_KEY,
  OtaError,
  checkOtaUpdate,
  downloadVerifiedBundle,
  getInstalledBundleVersion,
  installVerifiedBundle,
  isBundleUrlAllowed,
  loadOtaInstaller,
  notifyOtaReady,
  promotePendingOtaVersion,
  rollbackOta,
  sha256Hex,
  verifyBundleBytes,
  type OtaInstaller,
} from "../src/native/ota.js";

/**
 * The old OTA test only checked the *shape* of a checksum. A 64-character hex
 * string can be fabricated by whoever answered the version request; the whole
 * point of a digest is that it matches the bytes that will actually be run.
 * These tests exercise the Web Crypto path over real bytes.
 */

const bytesOf = (text: string) => new TextEncoder().encode(text).buffer;

async function digestOf(text: string): Promise<string> {
  const d = await webcrypto.subtle.digest("SHA-256", bytesOf(text));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

const answerFor = (checksum: string, over: Partial<AppVersionAnswer> = {}): AppVersionAnswer => ({
  updateAvailable: true,
  version: "1.2.0",
  bundleUrl: "https://cdn.example.test/1.2.0.zip",
  checksum,
  mandatory: true,
  minNativeVersion: "1.0.0",
  nativeUpdateRequired: false,
  apkUrl: "",
  ...over,
});

function fetcherFor(bytes: ArrayBuffer, status = 200, contentType = "application/zip") {
  const res = {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": contentType, "content-length": String(bytes.byteLength) }),
    arrayBuffer: async () => bytes,
  } as Response;
  return vi.fn(async () => res) as unknown as typeof fetch;
}

function fakeInstaller(): OtaInstaller {
  return {
    download: vi.fn(async () => ({ id: "bundle-1" })),
    set: vi.fn(async () => undefined),
    next: vi.fn(async () => undefined),
    reset: vi.fn(async () => undefined),
    notifyAppReady: vi.fn(async () => undefined),
    current: vi.fn(async () => ({ id: "builtin", version: "builtin" })),
  };
}

beforeEach(() => {
  localStorage.removeItem(OTA_BUNDLE_VERSION_KEY);
  localStorage.removeItem(OTA_PENDING_BUNDLE_VERSION_KEY);
});

describe("SHA-256 over downloaded bytes", () => {
  it("matches known Web Crypto vectors", async () => {
    expect(await sha256Hex(bytesOf(""))).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(await sha256Hex(bytesOf("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("accepts only the digest of the exact bytes, not a well-formed lookalike", async () => {
    const bytes = bytesOf("the real bundle");
    const good = await digestOf("the real bundle");
    const other = await digestOf("a different bundle");

    expect(await verifyBundleBytes(bytes, good)).toBe(true);
    // Upper-case is deliberately refused, matching the service normalisation.
    expect(await verifyBundleBytes(bytes, good.toUpperCase())).toBe(false);
    expect(await verifyBundleBytes(bytes, other)).toBe(false);
    expect(await verifyBundleBytes(bytes, "deadbeef")).toBe(false);
  });
});

describe("downloadVerifiedBundle", () => {
  it("returns the bytes only when the manifest digest matches them", async () => {
    const bytes = bytesOf("bundle payload");
    const fetched = fetcherFor(bytes);
    const result = await downloadVerifiedBundle(answerFor(await digestOf("bundle payload")), fetched);

    expect(fetched).toHaveBeenCalledWith(expect.stringContaining("https://"), { cache: "no-store" });
    expect(result.bytes).toBe(bytes);
    expect(result.checksum).toBe(await digestOf("bundle payload"));
  });

  it("refuses to return a bundle whose bytes were tampered with", async () => {
    const fetched = fetcherFor(bytesOf("tampered payload"));
    await expect(
      downloadVerifiedBundle(answerFor(await digestOf("original payload")), fetched),
    ).rejects.toMatchObject({
      name: "OtaError",
      status: "verification-failed",
      message: expect.stringContaining("SHA-256 mismatch"),
    });
  });

  it("refuses a failed download and an oversized bundle", async () => {
    await expect(
      downloadVerifiedBundle(answerFor(await digestOf("x")), fetcherFor(bytesOf("x"), 502)),
    ).rejects.toMatchObject({ status: "error", message: expect.stringContaining("502") });

    const huge = new ArrayBuffer(64 * 1024 * 1024 + 1);
    await expect(
      downloadVerifiedBundle(answerFor(await digestOf("x")), fetcherFor(huge)),
    ).rejects.toMatchObject({ message: expect.stringContaining("64 MB") });
  });

  it("refuses to fetch executable code from an untrusted URL", async () => {
    const fetched = fetcherFor(bytesOf("x"));
    for (const bad of [
      "javascript:alert(1)",
      "http://cdn.example.test/1.2.0.zip",
      "ftp://cdn.example.test/1.2.0.zip",
    ]) {
      await expect(
        downloadVerifiedBundle(answerFor(await digestOf("x"), { bundleUrl: bad }), fetched),
      ).rejects.toMatchObject({ status: "verification-failed" });
    }
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe("bundle URL policy", () => {
  it("allows HTTPS in a release build", () => {
    expect(isBundleUrlAllowed("https://cdn.example.test/bundle.zip", false)).toBe(true);
  });

  it("allows only loopback HTTP in a debug build", () => {
    expect(isBundleUrlAllowed("http://10.0.2.2:8080/bundle.zip", true)).toBe(true);
    expect(isBundleUrlAllowed("http://localhost:8080/bundle.zip", true)).toBe(true);
    expect(isBundleUrlAllowed("http://192.168.1.40:8080/bundle.zip", true)).toBe(false);
    expect(isBundleUrlAllowed("http://cdn.example.test/bundle.zip", true)).toBe(false);
  });

  it("refuses HTTP entirely when the exception is disabled", () => {
    expect(isBundleUrlAllowed("http://10.0.2.2:8080/bundle.zip", false)).toBe(false);
    expect(isBundleUrlAllowed("javascript:alert(1)", true)).toBe(false);
    expect(isBundleUrlAllowed("not a url", true)).toBe(false);
  });
});

describe("verification gates installation", () => {
  it("hands the digest and bytes to the installer, then activates a mandatory bundle", async () => {
    const bytes = bytesOf("verified bundle");
    const checksum = await digestOf("verified bundle");
    const installer = fakeInstaller();

    const result = await checkOtaUpdate({
      answer: answerFor(checksum),
      installer,
      fetcher: fetcherFor(bytes),
    });

    expect(result.status).toBe("installed");
    expect(installer.download).toHaveBeenCalledWith({
      url: "https://cdn.example.test/1.2.0.zip",
      version: "1.2.0",
      checksum,
    });
    expect(installer.set).toHaveBeenCalledWith({ id: "bundle-1" });
    expect(installer.next).not.toHaveBeenCalled();
  });

  it("persists the mandatory version before terminal set instead of awaiting it", async () => {
    const installer = fakeInstaller();
    let seenAtSet: string | null = null;
    installer.set = vi.fn(() => {
      seenAtSet = localStorage.getItem(OTA_BUNDLE_VERSION_KEY);
      // Capgo's set() destroys the JS context, so its promise never resolves.
      return new Promise(() => {});
    });
    const bundle = {
      url: "https://cdn.example.test/1.2.0.zip",
      version: "1.2.0",
      checksum: "a".repeat(64),
      bytes: bytesOf("verified bundle"),
    };

    await expect(installVerifiedBundle(bundle, true, installer)).resolves.toBe("installed");
    expect(seenAtSet).toBe("1.2.0");
    expect(localStorage.getItem(OTA_PENDING_BUNDLE_VERSION_KEY)).toBeNull();
  });

  it("schedules an optional bundle for next launch instead of swapping it live", async () => {
    const bytes = bytesOf("optional bundle");
    const installer = fakeInstaller();
    const result = await checkOtaUpdate({
      answer: answerFor(await digestOf("optional bundle"), { mandatory: false }),
      installer,
      fetcher: fetcherFor(bytes),
    });

    expect(result.status).toBe("scheduled");
    expect(installer.next).toHaveBeenCalledWith({ id: "bundle-1" });
    expect(installer.set).not.toHaveBeenCalled();
  });

  it("promotes an optional bundle only after it is the active native bundle", async () => {
    const installer = fakeInstaller();
    const bundle = {
      url: "https://cdn.example.test/1.2.0.zip",
      version: "1.2.0",
      checksum: "a".repeat(64),
      bytes: bytesOf("optional bundle"),
    };

    await installVerifiedBundle(bundle, false, installer);
    expect(localStorage.getItem(OTA_PENDING_BUNDLE_VERSION_KEY)).toBe("1.2.0");
    expect(localStorage.getItem(OTA_BUNDLE_VERSION_KEY)).toBeNull();

    await promotePendingOtaVersion(installer);
    expect(localStorage.getItem(OTA_BUNDLE_VERSION_KEY)).toBeNull();

    installer.current = vi.fn(async () => ({ id: "bundle-1", version: "1.2.0" }));
    await promotePendingOtaVersion(installer);
    expect(localStorage.getItem(OTA_BUNDLE_VERSION_KEY)).toBe("1.2.0");
    expect(localStorage.getItem(OTA_PENDING_BUNDLE_VERSION_KEY)).toBeNull();
    expect(await getInstalledBundleVersion(installer)).toBe("1.2.0");
  });

  it("never calls the installer after a digest mismatch", async () => {
    const installer = fakeInstaller();
    const result = await checkOtaUpdate({
      answer: answerFor(await digestOf("expected")),
      installer,
      fetcher: fetcherFor(bytesOf("different")),
    });

    expect(result.status).toBe("verification-failed");
    expect(installer.download).not.toHaveBeenCalled();
    expect(installer.set).not.toHaveBeenCalled();
  });

  it("does not fetch a bundle on the web, where no installer can apply it", async () => {
    const fetched = fetcherFor(bytesOf("x"));
    const result = await checkOtaUpdate({
      answer: answerFor(await digestOf("x")),
      fetcher: fetched,
    });

    expect(result.status).toBe("unavailable");
    expect(result.message).toContain("native APK");
    expect(fetched).not.toHaveBeenCalled();
  });

  it("reports the missing native plugin honestly instead of reloading as if installed", async () => {
    const bundle = { url: "https://cdn.example.test/1.2.0.zip", version: "1.2.0", checksum: "a".repeat(64), bytes: bytesOf("x") };
    await expect(installVerifiedBundle(bundle, true, null)).rejects.toMatchObject({
      status: "unavailable",
      message: expect.stringContaining("@capgo/capacitor-updater"),
    });
  });
});

describe("terminal native lifecycle", () => {
  it("persists the builtin version before a reset that never resolves", async () => {
    const native = vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
    const installer = fakeInstaller();
    let seenAtReset: string | null = null;
    installer.reset = vi.fn(() => {
      seenAtReset = localStorage.getItem(OTA_BUNDLE_VERSION_KEY);
      return new Promise(() => {});
    });
    localStorage.setItem(OTA_BUNDLE_VERSION_KEY, "1.2.0");
    localStorage.setItem(OTA_PENDING_BUNDLE_VERSION_KEY, "1.2.0");

    try {
      await expect(rollbackOta(installer)).resolves.toBe(true);
    } finally {
      native.mockRestore();
    }
    expect(seenAtReset).toBe("0.1.0");
    expect(localStorage.getItem(OTA_PENDING_BUNDLE_VERSION_KEY)).toBeNull();
  });
});

describe("native-only hooks are inert on the web", () => {
  it("does not claim an installer or a health latch without a native plugin", async () => {
    expect(await loadOtaInstaller()).toBeNull();
    await expect(notifyOtaReady()).resolves.toBeUndefined();
    await expect(rollbackOta()).resolves.toBe(false);
  });

  it("keeps typed errors distinct", () => {
    expect(new OtaError("verification-failed", "x").status).toBe("verification-failed");
  });
});

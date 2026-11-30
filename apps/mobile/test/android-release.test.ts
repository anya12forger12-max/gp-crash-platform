import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MOBILE = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = join(MOBILE, "..", "..");
const read = (...parts: string[]) => readFileSync(join(ROOT, ...parts), "utf8");

/**
 * The signed APK is a release artifact. If the native project or its signing
 * inputs only exist on one developer's disk, the repository cannot reproduce
 * the artifact and CI cannot own the release. These assertions pin the boundary:
 * sources are tracked, signing material is not, and release defaults are safe.
 */
describe("Android release architecture", () => {
  it("tracks the native project needed to rebuild the APK", () => {
    const tracked = execFileSync("git", ["ls-files", "apps/mobile/android"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    for (const required of [
      "apps/mobile/android/gradlew",
      "apps/mobile/android/app/build.gradle",
      "apps/mobile/android/app/src/main/AndroidManifest.xml",
      "apps/mobile/android/app/src/main/java/com/gp/crash/MainActivity.java",
    ]) {
      expect(tracked).toContain(required);
    }
  });

  it("does not ignore the whole native project", () => {
    const rootIgnore = read(".gitignore").split("\n").filter((line) => line.trim().startsWith("apps/mobile/"));
    expect(rootIgnore).not.toContain("apps/mobile/android/");
  });

  it("signs releases from environment variables, never a properties file", () => {
    const gradle = read("apps/mobile/android/app/build.gradle");
    expect(gradle).not.toMatch(/keystore\.properties/i);
    for (const key of [
      "GP_RELEASE_KEYSTORE",
      "GP_RELEASE_STORE_PASSWORD",
      "GP_RELEASE_KEY_ALIAS",
      "GP_RELEASE_KEY_PASSWORD",
    ]) {
      expect(gradle).toContain(key);
    }
    expect(gradle).toMatch(/Release builds require/);
  });

  it("ignores signing material and ships no private key in tracked files", () => {
    const androidIgnore = read("apps/mobile/android/.gitignore");
    expect(androidIgnore).toMatch(/^keystore\.properties$/m);
    expect(androidIgnore).toMatch(/^\*\.jks$/m);
    expect(androidIgnore).toMatch(/^\*\.keystore$/m);
    const tracked = execFileSync("git", ["ls-files", "apps/mobile/android"], { cwd: ROOT, encoding: "utf8" });
    for (const line of tracked.split("\n")) {
      expect(line).not.toMatch(/\.(jks|keystore|p12|pem|key)$/);
      expect(line).not.toMatch(/(^|\/)(keystore\.properties|local\.properties)$/);
    }
  });

  it("disables backup and cleartext for the release build", () => {
    const releaseManifest = read("apps/mobile/android/app/src/release/AndroidManifest.xml");
    expect(releaseManifest).toContain('android:allowBackup="false"');
    expect(releaseManifest).toContain('android:usesCleartextTraffic="false"');
    const networkConfig = read("apps/mobile/android/app/src/release/res/xml/network_security_config.xml");
    expect(networkConfig).toContain("cleartextTrafficPermitted=\"false\"");
    expect(networkConfig).toContain("@raw/gateway_ca");
  });

  it("scopes the private gateway CA to the local gateway hosts", () => {
    const networkConfig = read("apps/mobile/android/app/src/release/res/xml/network_security_config.xml");
    const base = networkConfig.match(/<base-config[\s\S]*?<\/base-config>/)?.[0] ?? "";
    const scoped = networkConfig.match(/<domain-config[\s\S]*?<\/domain-config>/)?.[0] ?? "";
    expect(base).toContain('<certificates src="system" />');
    expect(base).not.toContain("@raw/gateway_ca");
    expect(scoped).toContain("@raw/gateway_ca");
    for (const host of ["localhost", "192.168.1.42"]) {
      expect(scoped).toContain(`<domain includeSubdomains="false">${host}</domain>`);
    }
  });

  it("downloads Gradle from the canonical, checksummed distribution", () => {
    const wrapper = read("apps/mobile/android/gradle/wrapper/gradle-wrapper.properties");
    expect(wrapper).toContain(
      "distributionUrl=https\\://services.gradle.org/distributions/gradle-8.2.1-all.zip",
    );
    expect(wrapper).not.toContain("file:");
    expect(wrapper).toMatch(/^distributionSha256Sum=[0-9a-f]{64}$/m);
  });

  it("takes Android versions from the release tag instead of hardcoding them", () => {
    const gradle = read("apps/mobile/android/app/build.gradle");
    expect(gradle).toContain('def defaultVersionName = "0.1.0"');
    expect(gradle).toContain("env['GP_VERSION_NAME']");
    expect(gradle).toContain("env['GP_VERSION_CODE']");
    expect(gradle).toContain("versionCode appVersionCode");
    expect(gradle).toContain("versionName appVersionName");

    const workflow = read(".github/workflows/apk-release.yml");
    expect(workflow).toContain("GP_VERSION_NAME: ${{ env.GP_VERSION_NAME }}");
    expect(workflow).toContain("GP_VERSION_CODE: ${{ env.GP_VERSION_CODE }}");
  });
});

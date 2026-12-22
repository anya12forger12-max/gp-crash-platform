import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  configureReleaseSigning,
  patchBuildGradle,
  releaseSigningConfig,
  SIGNING_ENV_KEYS,
  writeSigningProperties,
} from "../scripts/configure-release-signing.mjs";

const GRADLE = `apply plugin: 'com.android.application'

android {
    namespace "com.gp.crash"
    buildTypes {
        release {
            minifyEnabled false
            proguardFiles getDefaultProguardFile('proguard-android.txt'), 'proguard-rules.pro'
        }
    }
}
`;

describe("release APK signing configuration", () => {
  let repo: string;
  let outside: string;
  let androidDir: string;

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "gp-signing-repo-"));
    outside = mkdtempSync(join(tmpdir(), "gp-signing-key-"));
    androidDir = join(repo, "apps", "mobile", "android");
    mkdirSync(join(androidDir, "app"), { recursive: true });
    writeFileSync(join(androidDir, "app", "build.gradle"), GRADLE);
    writeFileSync(join(outside, "release.jks"), "not a real keystore");
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  const env = () => ({
    RELEASE_KEYSTORE: join(outside, "release.jks"),
    RELEASE_STORE_PASSWORD: "store-pass",
    RELEASE_KEY_ALIAS: "release",
    RELEASE_KEY_PASSWORD: "key-pass",
  });

  it("names every missing signing secret in the error", () => {
    expect(() => releaseSigningConfig({}, androidDir)).toThrow(/RELEASE_KEYSTORE, RELEASE_STORE_PASSWORD/);
  });

  it("refuses a keystore stored inside the repository", () => {
    const inside = join(repo, "release.jks");
    writeFileSync(inside, "not a real keystore");
    expect(() => releaseSigningConfig({ ...env(), RELEASE_KEYSTORE: inside }, androidDir)).toThrow(/outside the repository/);
  });

  it("injects signing config and re-running is a no-op", () => {
    const once = patchBuildGradle(GRADLE);
    expect(once).toContain("enableV2Signing true");
    expect(once).toContain("enableV3Signing true");
    expect(once).toContain("signingConfig signingConfigs.release");
    expect(patchBuildGradle(once)).toBe(once);
  });

  it("refuses to patch an unexpected generated gradle file", () => {
    expect(() => patchBuildGradle("apply plugin: 'java'\n")).toThrow(/unexpected plugin block/);
    expect(() => patchBuildGradle("apply plugin: 'com.android.application'\n")).toThrow(/unexpected release build type/);
  });

  it("writes gitignored key.properties outside the tracked file set", () => {
    const config = releaseSigningConfig(env(), androidDir);
    writeSigningProperties(androidDir, config);
    const body = readFileSync(join(androidDir, "key.properties"), "utf8");
    expect(body).toContain(`storeFile=${config.storeFile}`);
    expect(body).toContain("keyAlias=release");
    expect(SIGNING_ENV_KEYS).toHaveLength(4);
  });

  it("configures a fresh generated project end to end", () => {
    const result = configureReleaseSigning(env(), androidDir);
    expect(result.changed).toBe(true);
    expect(result.keyAlias).toBe("release");
    const gradle = readFileSync(join(androidDir, "app", "build.gradle"), "utf8");
    expect(gradle).toContain("gradle.taskGraph.whenReady");
    expect(gradle).toContain("signingConfig signingConfigs.release");
    expect(configureReleaseSigning(env(), androidDir).changed).toBe(false);
  });
});

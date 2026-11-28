/**
 * Configure signing for a generated Capacitor Android project.
 *
 * `apps/mobile/android/` is produced by `cap sync` and is gitignored, so a
 * hand-edited `build.gradle` would disappear on the next sync. This tracked
 * script runs after sync and idempotently injects the release signing config,
 * then writes the gitignored `android/key.properties` from release secrets.
 *
 * Without the secrets it fails loudly: `assembleRelease` must never emit an
 * unsigned APK that can be mistaken for a distributable build.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ANDROID_DIR = join(HERE, "..", "android");
const MARKER = "// gp-release-signing";

/** Required environment variables. Values never enter the repository. */
export const SIGNING_ENV_KEYS = [
  "RELEASE_KEYSTORE",
  "RELEASE_STORE_PASSWORD",
  "RELEASE_KEY_ALIAS",
  "RELEASE_KEY_PASSWORD",
];

/**
 * Resolve and validate the release signing inputs.
 * `RELEASE_KEYSTORE` must point at a file outside the repository.
 */
export function releaseSigningConfig(env, androidDir = ANDROID_DIR) {
  const missing = SIGNING_ENV_KEYS.filter((key) => !env[key]);
  if (missing.length) {
    throw new Error(
      `Release signing is not configured: missing ${missing.join(", ")}.\n` +
        "Provide a keystore stored outside the repo (never commit it), then run:\n" +
        "  RELEASE_KEYSTORE=/path/to/app-release.jks \\\n" +
        "  RELEASE_STORE_PASSWORD=... RELEASE_KEY_ALIAS=... RELEASE_KEY_PASSWORD=... \\\n" +
        "  pnpm --filter @gp/mobile apk:release",
    );
  }
  const storeFile = resolve(env.RELEASE_KEYSTORE);
  if (!existsSync(storeFile)) {
    throw new Error(`RELEASE_KEYSTORE does not exist: ${storeFile}`);
  }
  const repoRoot = resolve(androidDir, "..", "..", "..");
  if (storeFile.startsWith(`${repoRoot}/`)) {
    throw new Error("RELEASE_KEYSTORE must be outside the repository, not inside it");
  }
  return {
    storeFile,
    storePassword: env.RELEASE_STORE_PASSWORD,
    keyAlias: env.RELEASE_KEY_ALIAS,
    keyPassword: env.RELEASE_KEY_PASSWORD,
  };
}

const GRADLE_PATCH = `${MARKER}: injected by apps/mobile/scripts/configure-release-signing.mjs
// Do not edit by hand; cap sync regenerates this file.
def keystorePropertiesFile = rootProject.file('key.properties')
def keystoreProperties = new Properties()
if (keystorePropertiesFile.exists()) {
    keystoreProperties.load(new FileInputStream(keystorePropertiesFile))
}

// A release task without signing secrets must fail instead of silently
// producing app-release-unsigned.apk. Debug builds are unaffected.
gradle.taskGraph.whenReady { graph ->
    if (graph.hasTask(':app:assembleRelease') && !keystorePropertiesFile.exists()) {
        throw new GradleException(
            'Release builds require android/key.properties. Run pnpm --filter @gp/mobile apk:release ' +
            'with the release signing secrets so the script can generate it.'
        )
    }
}

android {
    signingConfigs {
        release {
            if (keystorePropertiesFile.exists()) {
                storeFile rootProject.file(keystoreProperties.getProperty('storeFile'))
                storePassword keystoreProperties.getProperty('storePassword')
                keyAlias keystoreProperties.getProperty('keyAlias')
                keyPassword keystoreProperties.getProperty('keyPassword')
                enableV2Signing true
                enableV3Signing true
            }
        }
    }
}
`;

const RELEASE_BLOCK = `        release {
            minifyEnabled false
            proguardFiles getDefaultProguardFile('proguard-android.txt'), 'proguard-rules.pro'
        }`;

const RELEASE_BLOCK_SIGNED = `        release {
            minifyEnabled false
            proguardFiles getDefaultProguardFile('proguard-android.txt'), 'proguard-rules.pro'
            signingConfig signingConfigs.release
        }`;

/** Inject the signing config once; generated-gradle changes are safe to re-run. */
export function patchBuildGradle(text) {
  if (text.includes(MARKER)) {
    if (!text.includes("signingConfig signingConfigs.release")) {
      throw new Error("Generated build.gradle has a stale signing patch; re-run cap sync");
    }
    return text;
  }
  const plugin = "apply plugin: 'com.android.application'\n";
  if (!text.includes(plugin)) throw new Error("Generated build.gradle has an unexpected plugin block");
  if (!text.includes(RELEASE_BLOCK)) {
    throw new Error("Generated build.gradle has an unexpected release build type");
  }
  return text
    .replace(plugin, `${plugin}\n${GRADLE_PATCH}`)
    .replace(RELEASE_BLOCK, RELEASE_BLOCK_SIGNED);
}

/** Write the gitignored properties file Gradle reads. */
export function writeSigningProperties(androidDir, config) {
  const escape = (value) => value.replace(/\\/g, "\\\\");
  const body = [
    `# Generated by ${MARKER}; gitignored. Never commit this file.`,
    `storeFile=${escape(config.storeFile)}`,
    `storePassword=${escape(config.storePassword)}`,
    `keyAlias=${escape(config.keyAlias)}`,
    `keyPassword=${escape(config.keyPassword)}`,
    "",
  ].join("\n");
  writeFileSync(join(androidDir, "key.properties"), body, { mode: 0o600 });
}

/** Full post-sync configuration step. */
export function configureReleaseSigning(env = process.env, androidDir = ANDROID_DIR) {
  const config = releaseSigningConfig(env, androidDir);
  const gradleFile = join(androidDir, "app", "build.gradle");
  const original = readFileSync(gradleFile, "utf8");
  const patched = patchBuildGradle(original);
  const changed = patched !== original;
  if (changed) writeFileSync(gradleFile, patched);
  writeSigningProperties(androidDir, config);
  return { storeFile: config.storeFile, keyAlias: config.keyAlias, changed };
}

if (process.argv[1]?.endsWith("configure-release-signing.mjs")) {
  try {
    const result = configureReleaseSigning();
    console.log(`Configured release signing with ${result.keyAlias} from ${result.storeFile}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

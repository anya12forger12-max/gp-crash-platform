# Android APK (Standalone Direct Distribution & OTA Updates)

Part of the OpenCode build docs. Read `00_MASTER_INSTRUCTIONS.md` first. Native Capacitor wrapper, self-hosted OTA hot updates, and signed release APK compilation.

> **Note:** Play Store publishing is out of scope. Build and signing target direct `.apk` sideloading, web portal downloads, and self-hosted OTA asset updates.

# Native Wrapper (`apps/mobile`)

Uses the OTA endpoint in `02_API.md`. Build `apps/mobile`.

1. Init Capacitor 6 with Android platform; appId and appName from env (`APP_ID`, `APP_NAME`).
2. Load the SPA bundle from local assets (built output of `apps/web`), full-screen, no browser UI, hardware back button handled by SPA router.
3. AndroidManifest permissions: INTERNET, ACCESS_NETWORK_STATE, storage for asset cache. Device ID via `@capacitor/device` `getId()` passed to SPA through a JS bridge.
4. Network plugin: show offline screen and reconnect sockets on network change.
5. Splash screen and adaptive app icon (placeholders in `apps/mobile/resources`, generated with `@capacitor/assets`).
6. Deep links & Custom URL schemes (`https://<domain>/r/<code>` and `app://r/<code>`): open the app with referral code param, or read from clipboard fallback.
7. Status bar and navigation bar colors match theme.
8. WebView settings: hardware acceleration on, mixed content off, cleartext traffic off (HTTPS only; allow http only in debug build for local testing).

Verify: `pnpm --filter @gp/mobile apk:debug` builds the web bundle with `VITE_API_URL=http://10.0.2.2:8080` (override with `VITE_API_URL=http://<lan-ip>:8080` for a physical device), syncs the Capacitor project, and assembles a debug `.apk` that installs on an emulator and logs in against local backend.

> A debug build must never ship without `VITE_API_URL`: inside the WebView a relative `/v1/...` request is answered by Capacitor's own asset server with `index.html`, so the API is unreachable and the client reports `INVALID_RESPONSE`. `pnpm --filter @gp/mobile apk:debug` sets the emulator default for you.

# OTA Hot-Code Updates

Uses the OTA endpoint in `02_API.md` and OTA logic in `05_SERVICE_LOGIC.md`.

> Current status: the publisher, registry, checksum contract and native version
> gate are implemented, but the installed SPA does **not** fetch `bundleUrl`,
> verify its bytes, or hand a bundle to a Capacitor updater; no updater plugin is
> declared. These steps describe the intended client path, not a shipped one.
> Activating a bundle today does not change installed APKs.

1. Use `@capgo/capacitor-updater` in manual (self-hosted) mode.
2. On app start and on resume: call `GET /v1/app/version` with current bundle + native version.
3. If update available: download zip, verify SHA-256 checksum against response, set as next bundle.
   - mandatory = apply immediately with a short loading screen
   - optional = apply on next launch
4. Call `notifyAppReady()` after the SPA boots; auto-rollback to previous bundle if not called within 10s.
5. Script `pnpm ota:publish`: builds `apps/web`, zips dist, computes SHA-256, uploads to object storage, and registers it via the OTA internal endpoint.

Verify: publish version 1.0.1 locally, reopen app, confirm it switches bundles and rollback works with a deliberately broken bundle.

# Signed Standalone Release Build

1. Set production API and WebSocket URLs via `apps/web/.env.production`; rebuild web and `npx cap sync android`.
2. Versioning: `versionCode` and `versionName` in `android/app/build.gradle` read from env/CI.
3. Generate a release keystore with `keytool` (document the command; never commit the keystore). Configure `signingConfigs.release` reading from `keystore.properties` (gitignored).
4. Enable R8/minify and resource shrinking; add ProGuard rules needed by Capacitor plugins.
5. Build standalone APK: `./gradlew assembleRelease` (produces `app-release.apk`).
6. Verify signature with `apksigner verify --print-certs build/outputs/apk/release/app-release.apk`.
7. Test the release APK on a physical device: login, coin balance call, crash round, cashout, OTA update, deep link referral.
8. Add GitHub Actions workflow (`.github/workflows/apk-release.yml`) that builds and signs the release using keystore from CI secrets, uploads `app-release.apk` to GitHub Releases, and publishes the matching web bundle to the OTA server.

Write `docs/RELEASE.md` with the full release checklist.


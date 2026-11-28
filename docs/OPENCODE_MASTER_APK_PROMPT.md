# MASTER OPENCODE PROMPT: STANDALONE ANDROID APK & GAMING PLATFORM BUILD

> **Target Architecture:** Standalone Android APK (Direct Sideload Distribution) + Self-Hosted Over-The-Air (OTA) Hot-Updates + Microservices Backend.
> **Play Store Status:** Out of scope. No Google Play Store, AAB bundling, or Play Console dependencies. Direct APK delivery only.

---

## 1. PROJECT CORE & RULES (`AGENTS.md`)

```markdown
# OpenCode Execution Rules

You are building a real-time crash and arcade gaming platform deployed as a standalone Android APK backed by a microservices backend.

### Core Architectural Rules
1. **Play Store Excluded:** Do NOT generate `.aab` bundles for Google Play Store. The target output is signed `.apk` binaries for direct web download and sideloading, coupled with self-hosted OTA updates for asset/code upgrades.
2. **Strict Financial Ledger:** Only `services/wallet` mutates user coin balances. All balance operations use PostgreSQL row locking (`SELECT FOR UPDATE`) and `NUMERIC(20,8)` data types via `decimal.js`. Floating-point arithmetic on money is strictly forbidden.
3. **Provably Fair Engine:** Crash multipliers are derived server-side via SHA256 hash-chains and HMAC-SHA256 (`crash = max(1, (1-e)*2^52 / (2^52 - r))`). Seeds are pre-committed before rounds start.
4. **App Architecture:**
   - `apps/mobile`: Capacitor 6 Android wrapper.
   - `apps/web`: React 18 + Vite + PixiJS v8 SPA (loaded in WebView with hardware acceleration).
   - `apps/landing`: Web landing page serving the `.apk` download, SHA-256 checksum, sideload guide, and clipboard referral bridge.
   - `apps/admin`: React admin dashboard for risk monitoring and OTA bundle deployments.
5. **OTA Hot-Updates:** `services/ota` + `@capgo/capacitor-updater` in self-hosted manual mode. Hot-pushes SPA updates directly to installed APKs without requiring app re-installation. Auto-rollback triggered if `notifyAppReady()` fails within 10 seconds.
6. **Code Quality:** TypeScript strict mode everywhere. Every service must pass `pnpm -r lint && pnpm -r typecheck && pnpm -r test` before committing each phase.
```

---

## 2. MONOREPO STRUCTURE

```
/apps
  /mobile          # Capacitor 6 Android native wrapper
  /web             # Player SPA (React + PixiJS + Socket.io)
  /landing         # Direct APK download landing page & referral bridge
  /admin           # Admin & Risk Dashboard
/services
  /api-gateway     # Port 8080 - REST routing, auth verification, rate limiting
  /auth            # Port 3001 - Auth, sessions, device fingerprints, password reset
  /wallet          # Port 3002 - Exclusive coin ledger, locked transactions
  /game            # Port 3003 - Provably fair crash engine & hash chains
  /realtime        # Port 3004 - WebSocket Gateway (Socket.io + Redis PubSub)
  /history         # Port 3005 - Game history and bet logs
  /payment         # Port 3006 - Virtual coin top-ups & withdrawals
  /vip             # Port 3007 - XP tracking, tier upgrades, rakeback
  /referral        # Port 3008 - Referral codes, multi-level links, rewards
  /ota             # Port 3009 - Self-hosted OTA bundle release server
  /admin-risk      # Port 3010 - Live risk, balance audits, update manager
/packages
  /shared-types    # TS interfaces, API contracts, provably fair formulas
  /event-bus       # Redis Streams producer/consumer helpers
  /config          # Zod env schema validation
  /ui              # Design tokens & shared Tailwind components
/infra
  docker-compose.yml
  /nginx           # Reverse proxy with WebSocket upgrade & APK download routing
```

---

## 3. BUILD PHASES & EXECUTION ORDER

Run each phase in sequence. Test and commit after completing each phase.

### Phase 1: Shared Packages & Local Infra
- **`packages/shared-types`**: Export TypeScript types for Auth, Wallet, Game, Realtime Events, OTA versions, and Provably Fair formulas.
- **`packages/config`**: Create Zod schemas for env validation.
- **`packages/event-bus`**: Implement Redis Streams event publisher/subscriber.
- **`infra/docker-compose.yml`**: Configure Postgres 16 (1 schema per service), Redis 7, MinIO (S3-compatible local storage for OTA bundles/APKs), and mock payment handlers.

### Phase 2: Core Microservices (`auth`, `wallet`, `game`)
- **`services/auth`**: User registration, login, JWT access/refresh tokens, device ID tracking, password reset via OTP, active sessions list.
- **`services/wallet`**: Exclusive owner of coin balances. Endpoints: `POST /internal/wallet/credit`, `POST /internal/wallet/debit`, `GET /wallet/balance`. All balance updates use atomic row-locking (`SELECT FOR UPDATE`).
- **`services/game`**: Provably Fair Crash engine. Generate SHA-256 hash chains. Single-leader round runner via Redis lock (`lock:round-leader`). Endpoints: `POST /game/crash/bet`, `POST /game/crash/cashout`, `GET /game/crash/verify/:seed`.

### Phase 3: Gateway Layer (`api-gateway`, `realtime`)
- **`services/api-gateway`**: Fastify proxy routing requests to internal microservices, verifying JWT headers, rate limiting requests per IP/user.
- **`services/realtime`**: Socket.io WebSocket server backed by `@socket.io/redis-adapter`. Emits round states (`round:waiting`, `round:started`, `round:tick`, `round:crashed`), live bets feed, and lobby chat.

### Phase 4: Feature Services (`history`, `payment`, `vip`, `referral`, `ota`, `admin-risk`)
- **`services/history`**: Bet logs and game records queryable by user.
- **`services/payment`**: Coin top-up and redemption request processors with idempotent webhook processing.
- **`services/vip`**: Wager tracking, level progression, tier perks, daily rakeback calculation.
- **`services/referral`**: Code generation, deep link tracking, reward calculation.
- **`services/ota`**: Bundle storage & update manifest server. Endpoints: `GET /v1/app/version` (client check), `POST /internal/ota/publish` (CLI upload).
- **`services/admin-risk`**: Live exposure dashboard data, withdrawal approval queues, force-logout controls.

### Phase 5: Player Web SPA (`apps/web`)
- Vite + React 18 frontend with rich dark theme (glassmorphism UI, smooth gradients).
- Screens: Auth (login/signup), Lobby, Wallet (coin top-up/withdraw), Bet Panel, Provably Fair Verifier modal, VIP stats, Referral portal, Settings (password change, active sessions).

### Phase 6: Crash Game Canvas (`apps/web/src/components/crash`)
- PixiJS v8 dynamic canvas renderer: animated plane/rocket curve, particle trails, live dynamic multiplier counter (`m(t) = e^{kt}` synced to server clock).
- Bet Panel: Auto-cashout input, quick bet multipliers (2x, 5x, 10x), cashout button with instant response.
- Live bets ticker sidebar & interactive room chat.

### Phase 7: Standalone Android APK Wrapper (`apps/mobile`)
- Capacitor 6 Android native shell targeting Android 8.0+ (API 26+).
- Hardware acceleration enabled, cleartext traffic disabled (HTTPS only).
- `@capacitor/device` integration to pass persistent `deviceId` to Web app via JS bridge.
- `@capacitor/network` handler for graceful offline detection & reconnect screen.
- Android hardware back button router handling.
- Deep links & Custom URL Schemes (`app://r/<code>`) for referral code capturing.

### Phase 8: Self-Hosted OTA Client & Hot-Push Pipeline
- Configure `@capgo/capacitor-updater` inside `apps/mobile`:
  - On app launch / resume, query `GET /v1/app/version`.
  - If newer bundle version exists, download zip, verify SHA-256 digest, set active bundle.
  - Call `notifyAppReady()` on SPA boot. Auto-rollback if crash occurs within 10s.
- Create CLI script `pnpm ota:publish`:
  - Builds `apps/web` SPA dist.
  - Zips build output, computes SHA-256 checksum.
  - Uploads zip to S3/R2 storage, registers new version with `services/ota`.

### Phase 9: Web Landing Page & APK Sideload Bridge (`apps/landing`)
- Standalone landing page hosted at `https://app.domain.com`:
  - Prominent **Download APK** button pointing directly to `app-release.apk`.
  - Displays SHA-256 checksum & file size for user verification.
  - Sideloading Guide: Clear visual step-by-step instructions for enabling "Install from Unknown Sources" on Android.
  - Referral Bridge: When landing link contains `?ref=CODE`, page copies `CODE` to device clipboard and sets custom scheme link so the installed APK reads the code on first launch.

### Phase 10: Admin Dashboard (`apps/admin`)
- React admin panel for platform operators:
  - Live exposure & bet statistics monitor.
  - User management (balance adjust, ban user, view device fingerprints).
  - OTA update release manager (activate/deactivate bundle versions).
  - Audit log table.

### Phase 11: End-to-End Tests & Automated APK Build Pipeline
- Playwright E2E test suite verifying auth -> coin top-up -> crash bet -> cashout -> provably fair verification.
- **GitHub Actions Workflow (`.github/workflows/apk-release.yml`)**:
  - Triggered on tag `apk-v*`.
  - Decodes release keystore from CI secret `RELEASE_KEYSTORE_B64`.
  - Runs `pnpm --filter @gp/web build` and `npx cap sync android`.
  - Compiles release APK: `./gradlew assembleRelease`.
  - Verifies signature: `apksigner verify --print-certs build/outputs/apk/release/app-release.apk`.
  - Uploads `app-release.apk` artifact to GitHub Release with SHA-256 checksum block.
  - Triggers `pnpm ota:publish` to push matching web bundle to OTA update server.

---

## 5. ANDROID QA & DISTRIBUTION GATES (applied before every tag)

### Android Testing
1. Test Compatibility:
   - Ensure your app runs on multiple devices with different screen sizes, hardware configurations, and Android versions.
   - Use Android Emulator or physical devices for thorough testing.
2. Perform Functionality Testing:
   - Verify that all features work as expected on each type of device and configuration.
   - Pay particular attention to any platform-specific issues.
3. Manual UI Testing:
   - Test user interface elements like buttons, text fields, menus, etc., for responsiveness and correct behavior.
4. Performance Benchmarking:
   - Measure the app's performance under various conditions to ensure it meets your quality standards.
5. Security Testing:
   - Look for vulnerabilities such as SQL injection, cross-site scripting (XSS), insecure data storage, and other common security issues.

### Android Version Management
1. Maintain a Version Control System:
   - Use Git or another version control system to track changes in your app's source code.
2. Plan Your Releases:
   - Decide on the release strategy: beta, alpha, and stable versions with incremental updates based on feedback.
3. Update Version Numbers:
   - Modify `versionName` in your `build.gradle` file to reflect new versions when publishing.
4. Manage Build Variants:
   - Use different build variants like `debug`, `release`, `flavor` to control the APK's features and signing configuration per build type.
5. Document Changelogs:
   - Maintain a changelog that lists changes, bug fixes, and new features with each version update.
6. Keep Your App Updated:
   - Regularly release updates to incorporate user feedback and fix issues that arise during testing or in the wild.
7. Monitor Reviews and Ratings:
   - Track your app's performance based on user reviews and ratings from various sources outside Google Play Store.
8. Maintain Multiple APKs if Necessary:
   - For different devices or configurations, you may need to build separate APK files (e.g., one for phones and another for tablets).

### Android Signing
1. Generate a Keystore:
   - Use `keytool` or Android Studio's built-in key generation feature.
   - Keep your keystore safe and secure.
2. Sign Your APK:
   - Follow the steps to sign the APK with the generated keystore.
3. Verify the Signature:
   - Ensure that the signature is correct using tools like `jarsigner`.
4. Backup Your Keystore:
   - Make a backup of your keystore and keep it in a secure location separate from your development environment.

### Android Build Process
1. Clean Your Project:
   - Before building, run `flutter clean` to ensure no old build artifacts remain.
2. Configure Version Number:
   - Update the version number in your `build.gradle`.
3. Generate Release APK:
   - Use `flutter build apk --release` command to compile a release build of your app.

### Android Distribution
1. Prepare Distribution Package:
   - Include signed APK, promotional images, and any other necessary assets.
2. Provide Instructions for Users:
   - Offer clear installation instructions for manual APK installation on devices.
3. Distribute the APK:
   - Publish the APK on your website, forums, or other channels outside Google Play Store.
4. Maintain App Integrity:
   - Provide MD5 or SHA256 hashes of APK files to verify their integrity post-download.

### Android Security
1. Secure Your Keystore:
   - Backup and protect your keystore file with a strong password.
2. Test on Multiple Devices:
   - Ensure compatibility by testing the APK across different Android versions and hardware configurations.
3. Address Security Concerns:
   - Implement security best practices, such as encrypting sensitive data and protecting against common attack vectors like SQL injection or cross-site scripting (XSS).
4. Provide Update Instructions:
   - Inform users how to manually update your app if you don't use Google Play Store's over-the-air updates.

---

## 4. PROVABLY FAIR MATHEMATICAL SPECIFICATION

1. **Commitment**:
   - Server generates secret `serverSeed` per round / chain segment.
   - Publishes `SHA256(serverSeed)` before round starts.

2. **Multiplier Calculation**:
   - HMAC hash: `h = HMAC_SHA256(key=serverSeed, msg=salt + ":" + nonce)`
   - Extract first 52 bits as integer `r`.
   - Calculate crash point with house edge `e = 0.01` (1%):
     $$\text{crash} = \max\left(1,\ \frac{(1-e) \cdot 2^{52}}{2^{52} - r}\right)$$

3. **Verification**:
   - Exposed endpoint `GET /game/crash/verify/:seed` lets any player input `serverSeed`, `salt`, and `nonce` to verify exact crash point calculation independently.

---

## 5. DEFINITION OF DONE (APK RELEASE)

1. `apksigner verify` confirms valid v2/v3 release keystore signature on `app-release.apk`.
2. Debug & Release APKs install cleanly on Android physical devices & AVD emulators without Play Services dependency.
3. Over-The-Air hot code update completes seamlessly when `pnpm ota:publish` is triggered.
4. Auto-rollback kicks in if an invalid bundle is deployed.
5. All 11 microservices pass unit, integration, and balance concurrency tests (`pnpm -r test`).

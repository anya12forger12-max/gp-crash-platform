# MASTER OPENCODE PROMPT: VERSION CONTROL & RELEASE ENGINEERING

> **Purpose:** Version control rules, Git branching strategy, Semantic Versioning (SemVer), Git tagging conventions, Database migration versioning, and Over-The-Air (OTA) hot-update compatibility rules for OpenCode and CI/CD automation.

---

## 1. GIT BRANCHING & COMMIT CONVENTIONS

### Branching Strategy
```
main (protected)
  ├── feat/provably-fair-verifier
  ├── fix/wallet-lock-timeout
  └── release/v1.2.0
```
- **`main`**: Production trunk. Must always compile and pass `pnpm -r lint && pnpm -r typecheck && pnpm -r test`. Direct pushes forbidden; all changes land via PRs or automated versioning commits.
- **`feat/<feature-name>`**: Short-lived feature branches.
- **`fix/<bug-name>`**: Bug fix branches.
- **`release/vX.Y.Z`**: Release candidate preparation branch for major/minor releases.

### Conventional Commit Standard
All commits must follow the Conventional Commits specification:
```
<type>(<scope>): <short summary>

[optional body]

[optional footer(s)]
```
- **Types**:
  - `feat`: New feature (e.g., `feat(game): add auto-cashout multiplier presets`)
  - `fix`: Bug fix (e.g., `fix(wallet): resolve race condition during concurrency debit`)
  - `docs`: Documentation changes (e.g., `docs(api): document websocket tick envelope`)
  - `style`: Formatting, missing semi-colons (no code logic change)
  - `refactor`: Code refactoring without feature or bug changes
  - `perf`: Performance improvements (e.g., `perf(canvas): optimize PixiJS ticker render loop`)
  - `test`: Adding or updating unit/E2E tests
  - `chore`: Maintenance, dependencies, version bumps
  - `ci`: CI/CD workflow updates

### Git Hygiene & Security Rules
1. **Never Commit Secrets:** `.env`, `*.pem`, `*.jks`, `keystore.properties`, `PASSWORDS.txt` are gitignored.
2. **Atomic Commits:** Each commit should represent a single logical change.
3. **Clean History:** Rebase feature branches onto `main` before merging to maintain a linear history.

---

## 2. SEMANTIC VERSIONING (SEMVER 2.0.0)

Format: `MAJOR.MINOR.PATCH+BUILD_NUMBER` (e.g., `1.2.0+42`).

### Version Types & Bump Scenarios

| Layer | Version Location | Bump Rules |
|---|---|---|
| **Native APK** | `android/app/build.gradle` (`versionName`, `versionCode`) | **MAJOR / MINOR**: Bump when native Android code, Capacitor core, native plugins, or permissions change.<br>**Requires a new `.apk` installation.** |
| **Web SPA (OTA)** | `apps/web/package.json` (`version`) | **MINOR / PATCH**: Bump when UI, crash game logic, React components, or styles change.<br>**Shipped instantly via OTA without re-installing APK.** |
| **Microservices** | `services/<name>/package.json` | **SEMVER**: Bump per microservice on API contract changes or logic updates. |
| **Database Schemas** | `migrations/` timestamp files | **SEQUENTIAL**: Timestamp-prefixed migrations (`YYYYMMDDHHMMSS_description.sql`). |

---

## 3. GIT TAGGING & AUTOMATED CI/CD TRIGGERS

| Tag Pattern | Purpose | CI/CD Action Triggered |
|---|---|---|
| `apk-vX.Y.Z` or `vX.Y.Z` | Standalone Release APK | Compiles signed `app-release.apk`, generates SHA-256 checksums, creates GitHub Release, and publishes matching OTA bundle. |
| `web-vX.Y.Z` | OTA Hot-Code Release | Zips `apps/web` dist, computes SHA-256 digest, uploads to object storage (S3/R2), and registers active bundle with `services/ota`. |
| `service-<name>-vX.Y.Z` | Microservice Deployment | Builds Docker image `ghcr.io/org/<service>:<version>` and triggers rolling container deployment. |

---

## 4. OVER-THE-AIR (OTA) VERSION COMPATIBILITY MATRIX

### Compatibility Rules
1. Every OTA bundle manifest published to `services/ota` defines:
   - `bundle_version`: e.g., `1.2.5`
   - `min_native_version`: e.g., `1.0.0` (minimum APK version required to run this bundle)
   - `sha256_checksum`: SHA-256 digest of the `.zip` archive
2. **Native Gate Check**: When an APK checks for updates (`GET /v1/app/version?native_version=1.0.0`):
   - If `bundle.min_native_version > client.native_version`, `services/ota` returns `update_available: false` and adds `native_update_required: true` along with the direct APK download URL.
3. **Health Latch & Rollback**:
   - On booting a new OTA bundle, SPA calls `notifyAppReady()`.
   - If `notifyAppReady()` is not called within **10 seconds** (e.g., due to a JavaScript crash), `@capgo/capacitor-updater` automatically rolls back to the previous known working bundle.

---

## 5. DATABASE MIGRATION VERSIONING & BACKWARD COMPATIBILITY

1. **Migration File Naming**:
   ```
   services/<service-name>/migrations/20260923150000_create_wallet_ledger.sql
   ```
2. **Backward-Compatible Migration Strategy**:
   - **Step 1 (Release N)**: Add new columns as optional (`NULL`) or with default values.
   - **Step 2 (Release N+1)**: Update application code to use the new column.
   - **Step 3 (Release N+2)**: Remove deprecated columns in a subsequent major migration.
3. **Rollback Requirement**: Every migration must be non-destructive to existing user data and include a rollback script (`down` migration).

---

## 6. CHANGELOG & RELEASE AUTOMATION PROMPT FOR OPENCODE

When tagging a new release, OpenCode must automatically:
1. Parse conventional commit messages since the last git tag.
2. Update `CHANGELOG.md` at the repo root with structured sections:
   - `### 🚀 Features`
   - `### 🐛 Bug Fixes`
   - `### ⚡ Performance Improvements`
   - `### 🔒 Security & Refactoring`
3. Generate the SHA-256 checksum table for `app-release.apk` and OTA update bundles:
   ```markdown
   | File | Format | SHA-256 Checksum |
   |---|---|---|
   | app-release.apk | Standalone Android APK | `a1b2c3d4e5f6...` |
   | web-bundle-1.2.5.zip | OTA Hot Update | `f6e5d4c3b2a1...` |
   ```

---

## 7. ANDROID QA GATES (TESTING / VERSIONING / SIGNING / BUILD / DISTRIBUTION / SECURITY)

### AndroidTesting

1. Test Compatibility:
   - Ensure your app runs on multiple devices with different screen sizes, hardware configurations, and Android versions.
   - Use Android Emulator or physical-device testing to broaden coverage.
2. Perform Functionality Testing:
   - Verify all features work as expected on each device type and configuration, with attention to platform-specific issues.
3. Manual UI Testing:
   - Test UI elements like buttons, text fields, menus, etc. for responsiveness and correct behavior.
4. Performance Benchmarking:
   - Measure performance under various conditions to ensure it meets your quality standards.
5. Security Testing:
   - Look for vulnerabilities such as SQL injection, XSS, insecure data storage, and other common security issues.

### AndroidVersionManagement

1. Maintain a Version Control System:
   - Use Git or another version control system to track changes in your app's source code.
2. Plan Your Releases:
   - Decide on the release strategy: beta, alpha, and stable versions with incremental updates based on feedback.
3. Update Version Numbers:
   - Modify `versionName` in your `build.gradle` to reflect new versions when publishing.
4. Manage Build Variants:
   - Use different build variants like `debug`, `release`, `flavor` to control the APK's features and signing configuration per build type.
5. Document Changelogs:
   - Maintain a changelog that lists changes, bug fixes, and new features with each version update.
6. Keep Your App Updated:
   - Regularly release updates to incorporate user feedback and fix issues that arise during testing or in the wild.
7. Monitor Reviews and Ratings:
   - Track your app's performance based on user reviews and ratings from sources outside Google Play Store.
8. Maintain Multiple APKs if Necessary:
   - For different devices or configurations, you may need separate APK files (e.g., one for phones, one for tablets).

### AndroidSigning

1. Generate a Keystore:
   - Use `keytool` or Android Studio's built-in key generation.
   - Keep your keystore safe and secure.
2. Sign Your APK:
   - Follow the steps to sign the APK with the generated keystore.
3. Verify the Signature:
   - Ensure the signature is correct using tools like `jarsigner` (or `apksigner verify`).
4. Backup Your Keystore:
   - Make a backup and keep it in a secure location separate from your development environment.

### AndroidBuildProcess

1. Clean Your Project:
   - Run `flutter clean` before building to remove old build artifacts.
2. Configure Version Number:
   - Update the version number in your `build.gradle`.
3. Generate Release APK:
   - Use `flutter build apk --release` to compile a release build of your app.

### AndroidDistribution

1. Prepare a Distribution Package:
   - Include signed APK, promotional images, and any other necessary assets.
2. Provide Instructions for Users:
   - Offer clear manual APK installation instructions for devices.
3. Distribute the APK:
   - Publish on your website, forums, or other channels outside Google Play Store.
4. Maintain App Integrity:
   - Provide MD5 or SHA256 hashes of APK files to verify integrity post-download.

### AndroidSecurity

1. Secure Your Keystore:
   - Backup and protect your keystore with a strong password.
2. Test on Multiple Devices:
   - Ensure compatibility across Android versions, screen sizes, and hardware.
3. Address Security Concerns:
   - Encrypt sensitive data and protect against common attack vectors (SQL injection, XSS, insecure storage).
4. Provide Update Instructions:
   - Tell users how to manually update if you don't use Google Play Store's over-the-air updates.

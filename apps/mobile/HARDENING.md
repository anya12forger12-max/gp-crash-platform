# Android WebView hardening

This file records what the APK actually enforces and what it deliberately does **not** claim. It is not a security assurance; the server remains authoritative for identity, money and game outcomes.

## Enforced in the shipped APK

- **TLS only.** `capacitor.config.ts` uses `https` in release; `androidScheme` is only `http` with `CAP_DEV=1`. The release manifest sets `usesCleartextTraffic="false"` and pins the gateway CA in `network_security_config.xml`. Release API configuration is checked by `scripts/require-release-api-url.mjs`.
- **No WebView DevTools in release.** `webContentsDebuggingEnabled` and `allowMixedContent` are development-only flags; `test/capacitor-config.test.ts` checks both the source config and the generated `capacitor.config.json`.
- **No screenshots in release.** `MainActivity` sets `FLAG_SECURE` when the application is not debuggable, so Recents thumbnails and system screenshots cannot capture balances or TOTP codes.
- **Restricted deep links.** The launch activity only accepts `app://r/<code>` as a browsable intent. There is no `http(s)` VIEW filter that could hand a web session to a lookalike activity.
- **Manual OTA only.** `CapacitorUpdater.autoUpdate` is `off`; `apps/web/src/native/ota.ts` installs only checksum-verified bundles and the native version gate.
- **No untrusted in-app browser.** `apps/web/src/lib/native-bridge.ts` accepts only absolute HTTPS URLs and uses Capacitor's `_system` target in the APK, so a link cannot render a phishing page inside the authenticated WebView. Web builds use `noopener,noreferrer`.
- **Native network and lifecycle state.** The app shell consumes `Network.getStatus`/`networkStatusChange` and `App` back/resume events through `native-bridge.ts`. Hardware back closes a dialog, then an overlay, then navigates; the lobby requires a second press to exit.
- **Status bar follows theme.** `StatusBar.setStyle` is driven by the resolved theme from the app shell.

## Advisory signals only

`nativeIntegritySignal()` reports `emulator` and `debuggableBuild` from `@capacitor/device` and `@capacitor/app`. These are hints for support/risk triage. They are **not** root detection, hook detection, Play Integrity, or a gate on any money action. A false result must never be treated as proof of compromise.

## Explicitly not implemented (approved exception)

- Root/Jailbreak, Magisk, Frida, Xposed, debugger-attached and repackaging/RASP signals require native libraries or Play Integrity APIs that are not dependencies of this workspace. Adding them would be a new feature and a new supply-chain surface, so this tranche does not claim them.
- Certificate pinning beyond trusting the private gateway CA is not added; the existing `network_security_config.xml` is the enforced boundary.
- Biometric re-auth on launch is not part of the current admin/player contract; admin step-up remains TOTP.

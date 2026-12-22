# Security

This document is the security model, audit summary and hardening record for the
Aviator Crash Platform. It covers the backend, the web/mobile frontend and the
Android container.

## Reporting

Report vulnerabilities privately to the operator/maintainer of this deployment.
Do not open a public issue for an unfixed vulnerability.

## Scope and assets

| Asset | Why it matters |
| --- | --- |
| Player identity (Firebase uid) | Decides which player and wallet namespace a caller acts as |
| Wallet ledger (`ledger_entries`) | Source of truth for balances; must never double-move money |
| Admin API key | Full back-office access (player data, block/limits, downloads) |
| Operator webhook secret | HMAC key for the wallet debit/credit/rollback surface |
| Server seed (fairness) | Must stay secret until the round crashes (commit/reveal) |
| Player data (bets, limits, status) | Personal and responsible-gambling data |

Trust boundaries: anonymous internet client → nginx edge → backend REST/WS;
operator server → signed wallet API; admin browser → admin API; Firebase →
identity verification.

## Controls verified in the current code

- **Money**: append-only ledger, idempotent `txId` movements, rollback-once,
  exact decimal arithmetic, server-authoritative multipliers and crash timing.
- **Bet ownership**: `cancelBet` and cash-out both check `bet.player_id` and
  `bet.operator_id` against the session before moving money.
- **SQL**: every statement is parameterized; the only interpolated SQL
  fragments are internal column lists built from code-defined field names.
- **Identity**: Firebase ID tokens are verified server-side (or claim-checked
  against the Auth emulator in dev). A client-supplied `playerId` is ignored
  when a token is present.
- **Fairness**: SHA-256 seed commitment published before betting, seed revealed
  after the crash, independent verifier in the API and the browser.
- **Admin/operator auth**: constant-time key comparison; HMAC-SHA256 over
  `timestamp.rawBody`; 5-minute replay window; idempotent `txId`s.
- **Input handling**: zod schemas, body-size caps (256 KB REST, 64 KB WS),
  control-character stripping, bounded identifiers.
- **WebSocket**: origin allowlist, per-IP connection cap, per-socket message
  and chat rate limits, heartbeat timeout, room/player-scoped broadcasts.
- **Containers**: non-root backend, `no-new-privileges`, health checks,
  production secret validation at boot.
- **Dependencies**: `npm audit` reported 0 known vulnerabilities for the
  backend and frontend trees at the time of this audit (2026-12).

## Hardening applied in this pass

### Backend (`backend/src`)

- New `security.ts` with shared primitives: trusted-proxy IP resolution,
  sliding-window `RateLimiter`, `AuthLockout`, origin allowlist and API
  security headers.
- **Rate limiting** for REST: global `/v1` budget plus tighter per-IP budgets
  for admin, operator-wallet, fairness-verify and download endpoints. `429`
  responses carry `Retry-After`. Tunable with `RATE_LIMIT_*`.
- **Admin brute-force lockout**: repeated wrong `X-Admin-Key` values block the
  source IP for a cooldown (`ADMIN_LOCKOUT_*`), even against the correct key.
- **Trusted proxy handling**: `X-Forwarded-For`/`-Proto` are honored only when
  `TRUST_PROXY` is set. Previously the WebSocket path trusted the header
  unconditionally, so a direct client could spoof its IP and bypass per-IP
  limits.
- **CORS allowlist** (`ALLOWED_ORIGINS`) for the REST API; disallowed origins
  are refused on state-changing methods and preflights.
- **WebSocket auth throttling**: repeated invalid `auth` frames lock the IP
  (`WS_AUTH_MAX_FAILURES`, `WS_AUTH_BLOCK_MS`).
- **Identity fail-closed**: once Firebase is configured, anonymous sockets are
  refused unless `FIREBASE_ALLOW_ANONYMOUS=1` is set explicitly.
- **Defensive headers** on API responses: deny-all CSP, `X-Frame-Options`,
  COOP, `Cache-Control: no-store`, HSTS only when the request arrived over TLS.
- **File permissions**: process `umask 077` and `chmod 0600` on the SQLite DB,
  so the ledger and WAL files are private to the service user.
- **Operator binding**: the REST wallet surface now uses the configured
  `OPERATOR_ID`/`CURRENCY` instead of a hardcoded `op_default`, and the
  WebSocket refuses an `operatorId` that differs from the configured one
  (`ALLOW_CLIENT_OPERATOR=1` restores the old multi-tenant sandbox behavior).
- **Token lifetime**: the socket records the Firebase token expiry, closes the
  session shortly after it lapses (code 4003), and the web client fetches a
  fresh token before every (re)connect instead of replaying the first one.
- **Error hygiene**: unexpected route errors are logged and answered with a
  generic 500; only deliberately thrown validation markers keep their
  user-facing message.
- **Startup validation**: `FIREBASE_REQUIRED=1` without `FIREBASE_PROJECT_ID`
  fails at boot instead of rejecting every socket at runtime, and production
  without Firebase logs a prominent impersonation warning.
- **9 new security tests** (`backend/test/security.test.ts`): admin auth and
  lockout, HMAC tamper/stale/missing signature, REST rate limit, proxy-trust
  semantics, CORS, response headers, WS origin enforcement, WS auth lockout.
  Full backend suite: 37/37 passing.

### Edge / deployment

- `frontend/nginx.conf`: added CSP, HSTS, COOP, CORP, plus `limit_req` /
  `limit_conn` zones per client IP (spans backend replicas). The SPA fallback
  now uses `expires -1` so nginx's header inheritance keeps the security
  headers.
- `docker-compose.yml`: `cap_drop: ALL` (nginx keeps only `NET_BIND_SERVICE`),
  read-only root filesystems with tmpfs for the writable paths, and
  `TRUST_PROXY=1` for the single nginx hop. Validated with
  `docker compose config`; runtime behavior was not exercised here because no
  Docker daemon is available in the audit environment.
- `scripts/deploy.sh`: also forces mode 600 on a pre-existing `.env`.
- Optional TLS edge: `frontend/nginx-tls.conf` (TLS 1.2/1.3, strong cipher
  suite, HSTS, HTTP→HTTPS redirect while keeping `/healthz` and ACME
  challenges on port 80), `docker-compose.tls.yml` for wiring certificates,
  and `scripts/gen-self-signed-cert.sh` for local testing. Validated with
  `nginx -t` and `docker compose config`.

### Android (`android/`)

- `allowBackup=false` plus `dataExtractionRules` opting out of cloud backup and
  device-to-device transfer (WebView storage can hold the admin key).
- `network_security_config.xml`: cleartext HTTP denied globally, allowed only
  for `localhost`/`127.0.0.1`/`10.0.2.2` development hosts; `usesCleartextTraffic=false`.
- Capacitor config: HTTPS scheme, mixed content disabled, WebView debugging
  disabled.
- Toolchain repaired: JDK 21 installed at `~/jdk-21` (Capacitor 9 requires it)
  and referenced from `gradle.properties`; `@capacitor/cli` aligned with
  core/android 9.2.0; `npx cap sync android` runs again; the missing
  `cordova.variables.gradle` was restored.
- Release signing: a new 4096-bit RSA release key was generated in
  `~/.android-keystores/aviator/`, credentials live in a gitignored
  `keystore.properties`, and `app/build.gradle` consumes them.
- The served APK was rebuilt and re-signed (verified with `apksigner` as
  `CN=Aviator Crash Platform`, not the debug certificate) and copied over
  `~/aviator-game.apk`; the old debug build is kept at
  `~/aviator-game-debug.apk.bak`. Installs of the debug APK must be
  uninstalled once, because Android refuses an update signed with a different
  key. The signing material is backed up (mode 600) in
  `~/backups/aviator-signing-20261219/`.

## Findings

Severity: High = exploitable identity/money/key compromise; Medium = defense
gap or information exposure; Low = hardening opportunity.

| # | Severity | Finding | Status |
| --- | --- | --- | --- |
| 1 | High | Distributed APK was signed with the well-known **Android Debug** certificate (verified with `apksigner`). | **Fixed** - rebuilt and signed with a new release key; old APK kept as `~/aviator-game-debug.apk.bak` |
| 2 | High | `android/app-release-keystore.jks` (private key material) lived inside the project tree. | **Fixed** - moved to `~/.android-keystores/aviator/`; new keys stay outside the tree |
| 3 | High | With Firebase configured but `FIREBASE_REQUIRED=0`, sockets could skip the token and claim any `playerId`. | **Fixed** - anonymous refused once Firebase is configured |
| 4 | High | Admin key and operator HMAC endpoints had no attempt limit (online brute force at network speed). | **Fixed** - per-IP limits + lockout |
| 5 | Medium | WebSocket trusted spoofable `X-Forwarded-For` for per-IP limits. | **Fixed** - `TRUST_PROXY` gate |
| 6 | Medium | No CORS policy; any web origin could call the API from a victim browser. | **Fixed** - origin allowlist |
| 7 | Medium | Missing CSP/HSTS/COOP/CORP at the edge. | **Fixed** - nginx headers |
| 8 | Medium | Containers ran with default capabilities and writable root filesystems. | **Fixed** - drop caps, read-only root |
| 9 | Medium | SQLite DB/WAL files created with the ambient umask. | **Fixed** - umask 077 + chmod 0600 |
| 10 | Medium | Operator wallet surface was bound to `op_default` regardless of configuration. | **Fixed** - configured operator/currency passed in |
| 11 | Medium | Rate limits are in-memory per process; replicas each get a fresh budget. | **Fixed at the edge** - nginx `limit_req`/`limit_conn`; backend limiter stays as defense in depth |
| 12 | Medium | Admin key lives in `sessionStorage`, readable by any XSS. | **Mitigated** - opt-in "remember in this tab", explicit sign-out, CSP |
| 13 | Low | Android backups could exfiltrate WebView storage. | **Fixed** |
| 14 | Low | Cleartext traffic was unrestricted. | **Fixed** |
| 15 | Low | API error paths echoed internal exception messages. | **Fixed** - unexpected errors become a generic 500 |
| 16 | Low | Socket session was not re-validated when the Firebase token expired (~1 h). | **Fixed** - session closed after expiry; client refreshes the token per connect |
| 17 | Low | `operatorId` was chosen by the client in the WS `auth` frame. | **Fixed** - enforced against `OPERATOR_ID` (`ALLOW_CLIENT_OPERATOR=1` escapes) |
| 18 | Low | Sandbox mode intentionally trusts `playerId` when Firebase is disabled. | **Accepted for play-money** - production now logs a loud warning; enable Firebase for any real deployment |
| 19 | Low | Compose stack terminates plain HTTP only; HSTS needs an upstream TLS terminator. | **Fixed (deployment)** - the public link runs behind Cloudflare HTTPS; the edge also ships an optional TLS config for self-hosting |
| 20 | Low | Android toolchain drift: Gradle pointed at JDK 17 while Capacitor 9 needs Java 21; `@capacitor/cli` 7.6.11 vs core/android 9.2.0. | **Fixed** - JDK 21 installed, CLI aligned, debug and release builds verified |

## Deep audit (round 2)

A second pass focused on the money paths, fairness, recovery, packaging and
long-running process behavior. Verified clean in this pass: cash-out crash
boundary (manual payouts can never exceed the crash point), auto-cash-out
ordering before crash settlement, no server seed or crash point in snapshots
before reveal, open-round recovery on restart (void + refund), SQL
parameterization, atomic wallet transactions, tick display clamping, stop-rule
sanitization, the service worker never caching API/WS/download traffic, and
the health endpoint staying available.

| # | Severity | Finding | Status |
| --- | --- | --- | --- |
| 21 | Medium | `placeBet` accepted a `roundId` belonging to another operator/room, letting a session inject bets into another tenant's round | **Fixed** - round operator and room validated against the session; regression test added |
| 22 | Medium | The round's client seed is chosen by the server, so an operator could grind seeds for a favorable crash point while still publishing a valid commitment | **Fixed** - pre-committed seed chain: the next server seed is generated and its hash published during the current round, and the next client seed is the current revealed seed's hash; chain test added |
| 23 | Medium | Demo mode (`mode:"demo"`) cannot actually bet: the `demo_op` room has no running round | **Fixed** - demo sessions share a dedicated demo room with its own round loop; integration test added |
| 24 | Medium | The Capacitor app had no API base URL, so the packaged APK could never reach a backend | **Fixed** - `VITE_API_BASE` drives REST/WS/download URLs |
| 25 | Low | The wallet's in-memory tx cache grew one entry per transaction forever | **Fixed** - capped at 10k entries |
| 26 | Low | The auth-lockout map was unbounded | **Fixed** - capped at 20k keys |
| 27 | Low | The Android FileProvider exposed all of shared external storage (`external-path "."`) | **Fixed** - app-private directories only |
| 28 | Low | Backend/frontend images used Node 20, which is end-of-life | **Fixed** - Node 22 images; backend suite re-run green on Node 22 |
| 29 | Low | REST `operatorId` query overrides could read another namespace | **Fixed** - bound to the configured operator (`ALLOW_CLIENT_OPERATOR=1` escapes) |
| 30 | Low | Capping crash at `CRASH_MAX` shifts RTP slightly below the declared 99% | **Closed** - for any feasible cash-out target (<= cap) the crash distribution is exact; the cap only bounds the tail |
| 31 | Low | `recoverOpenRounds` swallows a failed rollback and still voids the bet, which can strand a stake | **Fixed** - the round stays open for a later retry when a refund fails |
| 32 | Low | `rollback` with a different prior rollback txId returns OK without recording the new txId in the ledger | **Fixed** - a zero-value replay row records the txId; no double refund |
| 38 | Low | REST `playerId`/`operatorId` accepted control characters while the WebSocket rejected them | **Fixed** - one shared identifier rule on both surfaces |

## Authentication audit (round 3)

Focus: Firebase ID tokens, the emulator shortcut, sandbox identity, session
lifetime, admin key and operator HMAC.

Verified sound: a token is mandatory on both REST and WS once Firebase is
configured; the player id always comes from the verified `uid` (never the
client field) when a token is present; the admin key is compared in constant
time; operator HMAC covers the raw body and timestamp with a 5-minute window
plus `txId` idempotency; tokens never appear in URLs or logs; repeated auth
failures lock the source IP out; sessions are closed when the token expires and
the client re-fetches a token on every connect; emulator claims check
`alg=none`, `aud`, `iss`, `exp`, `iat` and `sub`.

| # | Severity | Finding | Status |
| --- | --- | --- | --- |
| 33 | High | If `FIREBASE_AUTH_EMULATOR_HOST` leaked into a production deployment, the server would accept **unsigned** `alg:none` tokens as any user | **Fixed** - emulator mode is refused in production at startup and in `firebaseUsingEmulator()` |
| 34 | Medium | Unauthenticated WebSocket connections could stay open forever: heartbeat pings kept them alive, tying up per-IP connection slots | **Fixed** - 30s auth deadline (`WS_AUTH_TIMEOUT_MS`), close code 4008 |
| 35 | Medium | `FIREBASE_CHECK_REVOKED` defaults to off, so a revoked or disabled account keeps access until its ID token expires (~1 h) | **Fixed** - revocation is checked by default in production (`FIREBASE_CHECK_REVOKED=0` opts out) |
| 36 | Low | Firebase network outages were reported to players as "invalid token" (401) instead of an availability error | **Fixed** - network errors are rethrown (REST answers 503, WS says verification unavailable) |
| 37 | Low | Admin lockout is per IP, so an attacker on a shared IP can temporarily lock the admin out | **Fixed** - a correct key is always admitted; only wrong keys are throttled |

## Production checklist

1. `NODE_ENV=production`, strong unique `ADMIN_API_KEY` and
   `OPERATOR_WEBHOOK_SECRET` (>= 16 chars, generated with `openssl rand -hex 32`).
2. Configure Firebase (`FIREBASE_PROJECT_ID`, credentials) and set
   `FIREBASE_REQUIRED=1` (and `FIREBASE_CHECK_REVOKED=1`). Never run a public
   deployment in sandbox identity mode, and never set
   `FIREBASE_AUTH_EMULATOR_HOST` in production.
3. Terminate TLS in front of nginx (or use the provided
   `docker-compose.tls.yml` override with real certificates) and redirect
   HTTP → HTTPS; HSTS is already sent and then takes effect.
4. Set `ALLOWED_ORIGINS` to the exact web/app origins; keep `TRUST_PROXY` equal
   to the real number of proxy hops.
5. Rebuild the Android release after any frontend change
   (`npx cap sync android && ./gradlew :app:assembleRelease`), keep the
   keystore and `keystore.properties` outside version control, and verify with
   `apksigner verify --print-certs`. Devices with the old debug-signed APK must
   uninstall it once before installing the release build.
6. Rotate any secret that has ever been committed or copied into an APK.
7. Restrict and encrypt backups of the `crash-data` volume; the ledger is the
   source of truth for money.
8. Re-run `npm audit` and `npm test` (which now includes the security suite)
   before every release.

## Running the security tests

```bash
cd backend
npm ci
npx tsc -p tsconfig.json --noEmit
node --import tsx --test test/security.test.ts   # or: npm test
```

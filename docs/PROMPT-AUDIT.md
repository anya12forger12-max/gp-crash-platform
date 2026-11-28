# Governing-Prompt Audit

Every `docs/OPENCODE_*.md` prompt is authoritative on every session (AGENTS.md). This
records, per prompt, what the code actually does — so a future session can tell a
deliberate deviation from an oversight.

Legend: **OK** = honoured · **FIXED** = gap found and closed · **GAP** = open ·
**N/A** = only applies to services that do not exist yet.

This document was written when the repository had no commits. Each row below was
re-verified against the current tree; gaps that have since been closed are marked
**FIXED** with the commit that closed them where known.

---

## OPENCODE_REST_API_MASTER_PROMPT.md

| # | Requirement | Status |
|---|---|---|
| 1 | `/v1` prefix, JSON, UUIDv4 ids, ISO-8601 timestamps | OK |
| 2 | Money as `NUMERIC(20,8)` **strings**, never JS floats (`decimal.js`) | OK — canonical *unpadded* 8dp string (documented deviation; `"100.5"` not `"100.50000000"`) |
| 3 | `Idempotency-Key` header on balance-changing requests | **FIXED** — gateway forwards the header, and Game/Payment prefer it over the legacy body `idempotencyKey` (UUIDv4 validated); body keys remain for older clients |
| 4 | Error envelope `{ error: { code, message, details[] } }` | **FIXED** — `details[]` is populated by the shared error handler (`563f0b1`); Auth's local `deny` now echoes `request_id` and uses an array too (`5c27c02`) |
| 5 | Gateway routes `/v1/auth`, `/v1/user`, `/v1/wallet`, `/v1/games`, `/v1/history`, `/v1/leaderboard`, `/v1/payments`, `/v1/vip`, `/v1/referral`, `/v1/app`, `/v1/admin` | **FIXED** — `/v1/user` and `/v1/leaderboard` were missing from `ROUTE_MAP` and 404'd |
| 6 | Inject `X-User-Id`, `X-Device-Id`, `X-User-Role`, `X-Request-Id` | **FIXED** — role was injected as `X-Role`; renamed to the specified `X-User-Role` |
| 7 | Error-code matrix (400/401/403/404/409/422/429/503) | OK |
| 8 | Zod validation on every body/query | OK (per-route schemas) |
| 9 | Gateway blocks unauthenticated + rate limits in Redis | OK — public/admin/money/gameplay budgets all present |
| 10 | DoD: consolidated OpenAPI JSON at `:8080/docs` | **FIXED** — gateway serves the spec at `/docs` (`801e38c`) |

## OPENCODE_ADMIN_FINANCIAL_SECURITY_PROMPT.md

| # | Requirement | Status |
|---|---|---|
| 1 | Admin RBAC matrix per endpoint | OK — `requireRole` on every route, gateway authenticates, service authorises |
| 2 | MFA/TOTP on admin login | OK — RFC 6238, ±1 window, in-repo implementation |
| 3 | Session security (short expiry, client binding) | OK — 15-min HS256 token bound to `SHA256(ip\0ua)`; verified end-to-end through the gateway. Refresh now rotates only while the session is live and the owner active (`7dec2da`) |
| 4 | Network isolation (VPN / nginx allowlist) | **FIXED** — admin host on `admin.example.com` with CIDR map + `deny all`; admin API refused on the public host |
| 5 | Hash-chained audit log | OK — `admin.audit_logs`, global chain, verified 0 broken links on a live container |
| 6 | Gateway rate limits: public 10/min, gameplay 60/min, admin 120/min | **FIXED** — gameplay has its own `:play` counter and 60/min budget (`29b32a2`) |
| 7 | Circuit breakers on inter-service calls (2s timeout, 50% threshold) | **FIXED** — `CircuitBreaker` + `fetchWithTimeout` in `packages/config/src/http-client.ts`, wired into the gateway's real proxy paths per upstream origin |
| 8 | Graceful degradation of secondary services | OK — unbuilt peers degrade to 503/502; dashboard nulls |
| 9 | Dual-control approval for large withdrawals | **FIXED** — first approval moves the payment to `awaiting_second_approval` and requires a different approver |
| 10 | Withdrawal risk scoring / velocity | **FIXED** — see Financial prompt §D |
| 11 | MFA enrollment/recovery hardening (player accounts) | **FIXED** — enrollment requires password step-up, reset/closure clears the TOTP keys (`90bb37c`) |

## OPENCODE_FINANCIAL_INFRASTRUCTURE_PROMPT.md

| # | Requirement | Status |
|---|---|---|
| A | `payment-crypto` address derivation, confirmations, re-org, cold sweep | N/A — service not built |
| B | `payment-p2p` order book + escrow protocol + disputes | N/A — service not built |
| C | **Double-entry ledger** (`ledger_accounts`, `journal_entries`, `journal_lines`), `SUM(amount) == 0` | **FIXED** — `services/wallet/src/ledger.ts` writes balanced journal lines inside the balance transaction; migrations 001–006 create the tables |
| D | Automated risk engine: velocity, turnover ratio, device cluster, win-streak, with <30 auto-approve / 30-70 hold / >70 freeze | **FIXED** — `scoreWithdrawal` implements all signals and bands (`337d445`); withdrawal requests feed real velocity/turnover data into the review queue |
| E | Multi-tier affiliate (5/2/0.5%) on round settle | N/A — service not built |

## OPENCODE_APP_SECURITY_AND_P2P_HUBS_PROMPT.md

| # | Requirement | Status |
|---|---|---|
| 1A | `HardwareFingerprintPlugin` (Widevine/AndroidId/build hash), `X-Device-Fingerprint` | **GAP** — `apps/mobile` now ships a Capacitor wrapper (Device/Network/App/Clipboard plugins), but no native fingerprint plugin emits `X-Device-Fingerprint`. Backend clustering consumes any id when one arrives |
| 1B | WebGL/Canvas/WebAudio fallback telemetry | **GAP** — `apps/web` is built (PixiJS crash renderer), but no capability/fallback telemetry is emitted from the client |
| 1C | `fp:users:{hash}` Redis set, flag at `SCARD > 2`, flag **all** linked, restrict withdrawals | **FIXED** — clustering flags at `> 2` and flags all linked accounts; Redis-set storage still N/A (uses Auth's device→users lookup) |
| 2A/2B | RASP root + emulator detection | **GAP** — `apps/mobile` exists, but `MainActivity` is a bare `BridgeActivity`; no root/emulator checks |
| 2C | Vite obfuscation pipeline | **FIXED** — build-only obfuscation added (`d166b41`) |
| 3 | P2P liquidity hubs, routing score, hub schemas | N/A — `payment-p2p` not built |

## OPENCODE_VERSION_CONTROL_PROMPT.md

| # | Requirement | Status |
|---|---|---|
| 1 | Branching strategy, Conventional Commits, SemVer, tags | **FIXED** — repository is versioned with conventional commits and 19 tags |
| 2 | DB migrations: timestamp-prefixed, backward compatible, with rollback | Partly — node-pg-migrate `.cjs` with `up`/`down` matches the checked-in convention, not the prompt's `YYYYMMDDHHMMSS_*.sql` naming. All migrations are additive/non-destructive |
| 3 | OTA bundle compatibility matrix | N/A — no OTA service/bundles yet |
| 4 | Changelog automation + SHA-256 table on tag | **FIXED** — `CHANGELOG.md` and SHA-256 generation in the release workflow (`bc58e5c`) |
| 5 | Android QA gates (compat matrix, UI, perf, security) | **PARTIAL** — `apk:debug`/`apk:release` produce APKs, but there is no automated multi-device/compat/UI/perf/security gate in `scripts/` |
| 6 | Signing/keystore hygiene | OK — `signingConfigs.release` reads a gitignored `keystore.properties`; `.gitignore` excludes `*.jks`, `*.keystore`, `keystore.properties`; a signed release APK builds |

## OPENCODE_MASTER_APK_PROMPT.md

| Requirement | Status |
|---|---|
| Capacitor 6 Android wrapper around the React SPA | OK — `apps/mobile` with `@capacitor/android` 6.2.3; `cap:sync` copies the web build into `android/app/src/main/assets/public` |
| Release API URL required (`CAP_DEV` debug-only escape hatch) | OK — `scripts/require-release-api-url.mjs` gates `apk:release`; the native project is gitignored and regenerated by `cap sync`, with a script-written debug-only cleartext overlay |
| Versioned native/web pair and OTA `min_native_version` gate | OK — native gate returns `nativeUpdateRequired` + `APK_DOWNLOAD_URL` (`6124854`) |
| Provably-fair release gates (seed/round disclosure checks) | OK at API level — `/v1/games/fairness/verify/:roundId` no longer leaks a live `crashPoint` (`e574d68`); no separate APK-side gate |
| Signed APK + DoD checklist automation | **PARTIAL** — a signed release APK builds, but the DoD checklist is not an automated gate |

---

## Fresh audit pass (2026-11-23)

A second, independent pass over API/auth, payment/financial and realtime/game
integrity was triaged into the following fixes. This is the status of those
findings, not a new set of open items.

| Area | Finding | Status |
|---|---|---|
| Payment | Webhooks trusted client-declared amounts, crossed deposit/withdrawal directions, regressed `confirmed → pending`, and were marked processed before the wallet credit | **FIXED** `f6f524d` — provider-confirmed amounts, direction/currency/dedupe guards, processed-after-credit |
| Payment | Withdrawal was `completed` before any provider payout, with no stable retry key | **FIXED** `f6f524d` — debit → `payout:<id>` → completed; reversal on failure; `approved` rows resume after a crash. Admin uses the spec's `/approve`/`/reject` routes |
| Auth | Reset OTP HMAC key was a literal in source | **FIXED** `20e8c8e` — required `OTP_HMAC_SECRET` env |
| Auth | MFA could be enrolled by a hijacked session; recovery left the old TOTP secret attached | **FIXED** `90bb37c` — password step-up; reset/closure clear MFA |
| Auth | Refresh could mint tokens after a suspension landed; non-active accounts still passed header-based auth; a racing refresh could re-add a revoked Redis key | **FIXED** `7dec2da` — conditional DB rotate, revocation tombstones, status checks |
| Auth | Reset revealed unknown accounts; forgot only rate-limited known logins; local error envelopes had an empty `request_id` and string `details` | **FIXED** `5c27c02` |
| Game | Live `crashPoint` leaked through current/round/fairness reads; auto-cashout cap was engine-only | **FIXED** `e574d68` |
| Game | Settlement claims and seed ownership were unguarded | **FIXED** `22c0fa0` |
| Gateway | Query strings were dropped on proxying; socket peer IP was spoofable via a forwarded header; limiter failures failed open | **FIXED** `76024a4` |
| OTA / migrations | Blocked native updates lacked an APK URL; new migrations had no enforced naming convention | **FIXED** `6124854`, documented deviation in `DECISIONS.md` |

### Gaming-app API sweep (2026-11-25)

| Area | Finding | Status |
|---|---|---|
| Gateway → Payment | Webhook signature headers were dropped and the body was re-serialised before proxying, so every provider callback failed HMAC verification and deposits were never credited | **FIXED** — `x-signature`/`x-provider-signature` forwarded and exact bytes preserved on `/v1/payments/webhook/*` |
| Gateway → Auth | Password forgot/reset were treated as authenticated even though the SPA sends them anonymously | **FIXED** — both routes public and kept on the tight per-IP OTP budget |
| Gateway | Unknown `/api/*` paths answered 401 from the auth hook instead of the fixed-surface 404 | **FIXED** — all `/api/*` except `my-info` public to the allowlist, which remains the sole route authority |
| Gateway | `/docs` needed a bearer token and returned YAML, while REST DoD #4 requires public JSON | **FIXED** — consolidated service OpenAPI JSON, assembled from each `openapi.yaml` |
| Web client | Money routes put idempotency keys only in bodies, and socket bets used a non-UUID `bet-…` prefix | **FIXED** — `Idempotency-Key` header promoted from the body, keys are CSPRNG UUIDv4 |

---

## Remaining work

Open items are now genuinely prerequisite-bound or client-side:

- Native device fingerprint, WebGL/Canvas/WebAudio fallback telemetry, and RASP
  root/emulator detection in `apps/mobile`/`apps/web` (app-security rows 1A, 1B, 2A/2B).
- Automated Android compat/UI/perf/security QA gates and a checked-in DoD gate.
- Services that do not exist yet: payment-crypto, payment-p2p, affiliate payouts, P2P hubs.
- Migration filenames remain a documented deviation rather than a rename: applied
  legacy ids in `pgm_migrations` cannot be changed without re-running them.

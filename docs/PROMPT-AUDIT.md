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
| 4 | Error envelope `{ error: { code, message, details[] } }` | **FIXED** — `details[]` is populated by the shared error handler (`563f0b1`) |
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
| 3 | Session security (short expiry, client binding) | OK — 15-min HS256 token bound to `SHA256(ip\0ua)`; verified end-to-end through the gateway |
| 4 | Network isolation (VPN / nginx allowlist) | N/A at app layer — documented as a reverse-proxy control |
| 5 | Hash-chained audit log | OK — `admin.audit_logs`, global chain, verified 0 broken links on a live container |
| 6 | Gateway rate limits: public 10/min, gameplay 60/min, admin 120/min | **FIXED** — gameplay has its own `:play` counter and 60/min budget (`29b32a2`) |
| 7 | Circuit breakers on inter-service calls (2s timeout, 50% threshold) | **FIXED** — `CircuitBreaker` plus `fetchWithTimeout` in `packages/config/src/http-client.ts` |
| 8 | Graceful degradation of secondary services | OK — unbuilt peers degrade to 503/502; dashboard nulls |
| 9 | Dual-control approval for large withdrawals | **FIXED** — first approval moves the payment to `awaiting_second_approval` and requires a different approver |
| 10 | Withdrawal risk scoring / velocity | **FIXED** — see Financial prompt §D |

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
| 1A | `HardwareFingerprintPlugin` (Widevine/AndroidId/build hash), `X-Device-Fingerprint` | N/A — `apps/mobile` not built. Backend side is ready: clustering consumes any device/fingerprint id |
| 1B | WebGL/Canvas/WebAudio fallback telemetry | N/A — `apps/web` being built now |
| 1C | `fp:users:{hash}` Redis set, flag at `SCARD > 2`, flag **all** linked, restrict withdrawals | **FIXED** — clustering flags at `> 2` and flags all linked accounts; Redis-set storage still N/A (uses Auth's device→users lookup) |
| 2A/2B | RASP root + emulator detection | N/A — `apps/mobile` |
| 2C | Vite obfuscation pipeline | **FIXED** — build-only obfuscation added (`d166b41`) |
| 3 | P2P liquidity hubs, routing score, hub schemas | N/A — `payment-p2p` not built |

## OPENCODE_VERSION_CONTROL_PROMPT.md

| # | Requirement | Status |
|---|---|---|
| 1 | Branching strategy, Conventional Commits, SemVer, tags | **FIXED** — repository is versioned with conventional commits and 19 tags |
| 2 | DB migrations: timestamp-prefixed, backward compatible, with rollback | **FIXED** — new migrations must be `YYYYMMDDHHMMSS_description.sql` with `-- up/down migration` markers (enforced by `scripts/migration-naming-check.sh` in `check:all`). Legacy `NNN_*.cjs` files are grandfathered because renaming an applied migration changes its id in node-pg-migrate's ledger and would re-run it on every deployed database; each still has an `up` and a `down`, and all are additive/non-destructive |
| 3 | OTA bundle compatibility matrix | **FIXED** — `services/ota` gates bundles on `min_native_version`; a blocked client now also gets `nativeUpdateRequired: true` and the direct APK URL from `APK_DOWNLOAD_URL` |
| 4 | Changelog automation + SHA-256 table on tag | **FIXED** — `CHANGELOG.md` and SHA-256 generation in the release workflow (`bc58e5c`) |
| 5 | Android QA gates (compat matrix, UI, perf, security) | N/A — no APK yet |
| 6 | Signing/keystore hygiene | N/A — no Android build yet |

## OPENCODE_MASTER_APK_PROMPT.md

Not yet audited in detail — covers the standalone APK/Capacitor pipeline, provably-fair
release gates and the DoD checklist, all of which need `apps/mobile` first.

---

## Remaining work

The previously tracked open items are all closed. What remains is work whose
prerequisite service does not exist yet (payment-crypto, payment-p2p, affiliate
payouts, native fingerprint/RASP plugins, P2P hubs, signed APK), plus the
documentation-only deviation on migration filename conventions in row 2 above.

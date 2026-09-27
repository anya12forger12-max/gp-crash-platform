# Governing-Prompt Audit

Every `docs/OPENCODE_*.md` prompt is authoritative on every session (AGENTS.md). This
records, per prompt, what the code actually does — so a future session can tell a
deliberate deviation from an oversight.

Legend: **OK** = honoured · **FIXED** = gap found and closed · **GAP** = open ·
**N/A** = only applies to services that do not exist yet.

---

## OPENCODE_REST_API_MASTER_PROMPT.md

| # | Requirement | Status |
|---|---|---|
| 1 | `/v1` prefix, JSON, UUIDv4 ids, ISO-8601 timestamps | OK |
| 2 | Money as `NUMERIC(20,8)` **strings**, never JS floats (`decimal.js`) | OK — canonical *unpadded* 8dp string (documented deviation; `"100.5"` not `"100.50000000"`) |
| 3 | `Idempotency-Key` header on balance-changing requests | **GAP** — idempotency is carried as an `idempotencyKey` **body** field on the internal wallet/bet routes; there is no player-facing balance-changing route yet (`/v1/games/crash/bet` is unimplemented; only `/internal/bets/place` exists) |
| 4 | Error envelope `{ error: { code, message, details[] } }` | OK — `details?: unknown` exists in `shared-types/errors.ts` but is never populated |
| 5 | Gateway routes `/v1/auth`, `/v1/user`, `/v1/wallet`, `/v1/games`, `/v1/history`, `/v1/leaderboard`, `/v1/payments`, `/v1/vip`, `/v1/referral`, `/v1/app`, `/v1/admin` | **FIXED** — `/v1/user` and `/v1/leaderboard` were missing from `ROUTE_MAP` and 404'd, so the auth profile/settings routes were unreachable through the gateway |
| 6 | Inject `X-User-Id`, `X-Device-Id`, `X-User-Role`, `X-Request-Id` | **FIXED** — role was injected as `X-Role`; renamed to the specified `X-User-Role` |
| 7 | Error-code matrix (400/401/403/404/409/422/429/503) | OK |
| 8 | Zod validation on every body/query | OK (per-route schemas) |
| 9 | Gateway blocks unauthenticated + rate limits in Redis | OK — public/admin/authenticated budgets all present |
| 10 | DoD: consolidated OpenAPI JSON at `:8080/docs` | **GAP** — no `/docs` route; per-service specs exist but are not served |

## OPENCODE_ADMIN_FINANCIAL_SECURITY_PROMPT.md

| # | Requirement | Status |
|---|---|---|
| 1 | Admin RBAC matrix per endpoint | OK — `requireRole` on every route, gateway authenticates, service authorises |
| 2 | MFA/TOTP on admin login | OK — RFC 6238, ±1 window, in-repo implementation |
| 3 | Session security (short expiry, client binding) | OK — 15-min HS256 token bound to `SHA256(ip\0ua)`; verified end-to-end through the gateway |
| 4 | Network isolation (VPN / nginx allowlist) | N/A at app layer — documented as a reverse-proxy control |
| 5 | Hash-chained audit log | OK — `admin.audit_logs`, global chain, verified 0 broken links on a live container |
| 6 | Gateway rate limits: public 10/min, gameplay 60/min, admin 120/min | OK for public + admin; **GAP** — gameplay is served under the generic 120/min per-user budget, not a 60/min gameplay budget |
| 7 | Circuit breakers on inter-service calls (2s timeout, 50% threshold) | **GAP** — peers are called with bare `fetch`, no timeout and no breaker |
| 8 | Graceful degradation of secondary services | OK — unbuilt peers degrade to 503/502; dashboard nulls |
| 9 | Dual-control approval for large withdrawals | **GAP** — approve/reject is single-approver; no second signature |
| 10 | Withdrawal risk scoring / velocity | **GAP** — see Financial prompt §D |

## OPENCODE_FINANCIAL_INFRASTRUCTURE_PROMPT.md

| # | Requirement | Status |
|---|---|---|
| A | `payment-crypto` address derivation, confirmations, re-org, cold sweep | N/A — service not built |
| B | `payment-p2p` order book + escrow protocol + disputes | N/A — service not built |
| C | **Double-entry ledger** (`ledger_accounts`, `journal_entries`, `journal_lines`), `SUM(amount) == 0` | **GAP** — deliberately deferred: wallet uses the single-currency `wallets` + `wallet_transactions` model from `03_DATABASE.md`. `SELECT SUM(amount) FROM wallet.journal_lines` has no table to run against |
| D | Automated risk engine: velocity, turnover ratio, device cluster, win-streak, with <30 auto-approve / 30-70 hold / >70 freeze | **FIXED (partially)** — the device/fingerprint cluster rule is now prompt-conformant (threshold `> 2`, flags **all** linked accounts). Velocity, turnover-ratio and the score bands remain **GAP** |
| E | Multi-tier affiliate (5/2/0.5%) on round settle | N/A — service not built |

## OPENCODE_APP_SECURITY_AND_P2P_HUBS_PROMPT.md

| # | Requirement | Status |
|---|---|---|
| 1A | `HardwareFingerprintPlugin` (Widevine/AndroidId/build hash), `X-Device-Fingerprint` | N/A — `apps/mobile` not built. Backend side is ready: clustering consumes any device/fingerprint id |
| 1B | WebGL/Canvas/WebAudio fallback telemetry | N/A — `apps/web` being built now |
| 1C | `fp:users:{hash}` Redis set, flag at `SCARD > 2`, flag **all** linked, restrict withdrawals | **FIXED** — was flagging at `> 1` and only the triggering account. Redis-set storage still N/A (uses Auth's device→users lookup) |
| 2A/2B | RASP root + emulator detection | N/A — `apps/mobile` |
| 2C | Vite obfuscation pipeline | N/A — `apps/web` not built yet |
| 3 | P2P liquidity hubs, routing score, hub schemas | N/A — `payment-p2p` not built |

## OPENCODE_VERSION_CONTROL_PROMPT.md

| # | Requirement | Status |
|---|---|---|
| 1 | Branching strategy, Conventional Commits, SemVer, tags | **GAP** — the repository has **zero commits**; nothing is committed yet |
| 2 | DB migrations: timestamp-prefixed, backward compatible, with rollback | Partly — node-pg-migrate `.cjs` with `up`/`down` matches the checked-in convention, not the prompt's `YYYYMMDDHHMMSS_*.sql` naming. All migrations are additive/non-destructive |
| 3 | OTA bundle compatibility matrix | N/A — no OTA service/bundles yet |
| 4 | Changelog automation + SHA-256 table on tag | **GAP** — no `CHANGELOG.md`; no tags exist |
| 5 | Android QA gates (compat matrix, UI, perf, security) | N/A — no APK yet |
| 6 | Signing/keystore hygiene | N/A — no Android build yet |

## OPENCODE_MASTER_APK_PROMPT.md

Not yet audited in detail — covers the standalone APK/Capacitor pipeline, provably-fair
release gates and the DoD checklist, all of which need `apps/mobile` first.

---

## Open items, in the order they should be done

1. **Commit the work.** Zero commits means none of this is versioned, and §1 of the
   version-control prompt cannot be satisfied until it is.
2. **Double-entry ledger** (Financial §C) — the largest genuine gap in a built
   service; `SUM(journal_lines.amount) == 0` is a checkable invariant.
3. **Withdrawal risk scoring** (Financial §D) — velocity, turnover ratio, and the
   <30 / 30-70 / >70 action bands, feeding the existing review queue.
4. **Circuit breakers + timeouts** on inter-service calls (Admin §B.2).
5. **`/docs`** serving the consolidated OpenAPI (REST DoD #4).
6. **`Idempotency-Key` header** on the player-facing bet route once it exists.
7. **Dual-control approval** for large withdrawals (Admin DoD #3).
8. **Gameplay-specific 60/min rate limit** (Admin §B.1).

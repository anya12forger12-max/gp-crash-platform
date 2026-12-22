# Radhika vs gaming-platform benchmark

Date: 2026-11-06. Scope: security and installation quality, betting surface, performance.
Verified against the trees on this date; file paths are the evidence. Radhika is a single
mobile app (Flutter + Firebase); gaming-platform is a pnpm-workspace monorepo
(Node/Fastify services + React web/admin + Capacitor APK). The surfaces differ by design,
so each row states whether the gap is a genuine missing control or an architecture
difference.

## Security

| Control | Radhika | gaming-platform | Verdict |
|---|---|---|---|
| Transit encryption | HTTPS/TLS (`SECURITY.md`) | nginx TLS termination on 443 (TLS 1.2/1.3) in front of `api-gateway:8080` (`infra/nginx/default.conf`); services are plain HTTP behind it, per `docs/specs/09_DEPLOYMENT.md` | Par or better — both terminate TLS at the edge; gaming-platform also proxies WebSocket upgrade + security headers. No change needed. |
| AuthN | Firebase Auth (email/password + Google), session + token refresh | Self-hosted auth service (`services/auth`, port 3001) + gateway JWT verification; payment-method and password-reset OTPs (hashed, 5 attempts, 10-min TTL, `services/auth/src/app.ts`) | Different model (Firebase vs owned). No TOTP/2FA for players on either side; gaming-platform enforces OTP on reset flows, not login 2FA. |
| Admin auth / MFA | N/A (no admin) | Admin JWT (`ADMIN_JWT_SECRET`), RBAC, per-IP rate limit, TOTP/2FA + dual-control per `docs/OPENCODE_ADMIN_FINANCIAL_SECURITY_PROMPT.md` | gaming-platform is strictly ahead (Radhika has no admin plane). Verify the TOTP path before passing a compliance audit. |
| Input validation | "Input validation on all user inputs" (policy claim) | zod schemas at every service boundary + a fleet-wide test that every service publishes a parseable `openapi.yaml` (`services/admin-risk/test/openapi.test.ts`); support service was the only one missing it (now added) | gaming-platform has an enforceable contract test; Radhika's claim is policy-only. gaming-platform ahead. |
| Secretat rest | Platform secure storage (local) | No local player data store of comparable scope; secrets via env vars, `.env` gitignored, pre-deploy secret scan (`scripts/predeploy/secret-scan.sh`) | Radhika ahead for on-device storage; gaming-platform ahead for server-side secret hygiene. |
| Rate limiting | Not applicable (Firebase throttling) | Fixed-window Redis limiter on public/admin/money routes; now fail-closed on Redis outage (`services/api-gateway/src/ratelimit.ts`) | gaming-platform has the control Radhika delegates to Firebase. Fail-closed matches the responsible-gaming gateway behaviour. |
| Audit trail | Crash logs sanitized (policy) | Hash-chained audit log in admin-risk + per-service events/dedupe ids | gaming-platform ahead. |
| Age/KYC | N/A | Attestation-only (external provider checks, `services/responsible-gaming` stores outcome) — no KYC/AML pipeline | Genuine gap on both sides pre-launch; gaming-platform must complete KYC/AML before real-money. |

## Performance

| Area | Radhika | gaming-platform | Notes |
|---|---|---|---|
| Caching | Firestore caching (implicit) | Redis for round state, rate limits, replay protection (`idempotencyKey`); crash multiplier computed as closed-form per tick (`multiplierAtElapsedMs`, no loop) | gaming-platform is explicit about what is cached and why. |
| Redundant work | N/A | `buildGameService` previously built a new `EventBus` (4 Redis connections) per publish — should share one instance; not fixed in this round (perf note, low risk with connection pooling) | Documented, not yet fixed. |
| Stream growth | N/A | `events:*` + `dlq:*` streams now capped `MAXLEN ~ 10000`; `round.tick` moved to pub/sub so it is never stored | Fixed 2026-11-06 (see `docs/DECISIONS.md`). |
| Query efficiency | Firestore rules/indexes (policy) | Indexed Postgres access via `pg` pool; N+1 not systematically audited | Partial. No Radhika-side equivalent to compare against. |

## Betting UX (original request scope)

| Asked for | State | Where |
|---|---|---|
| Betting slips | Not built. Crash is click-to-bet/cash-out; sports will need a slip per `docs/DECISIONS.md` (draft addendum, gated on odds-provider decisions) | `apps/web/src/features/` has crash/lobby/wallet/history/leaderboard/support — no sports/slip. |
| Quick bets | Flat amount buttons only (no configurable quick-bet chips) | `apps/web/src/features/crash/` |
| Statistics | Leaderboard + bet history exist; no per-player P/L curves or custom charts | `leaderboard/`, `history/` |
| Customizable dashboards | Admin console exists (`apps/admin`, roles-tested); player dashboard is not configurable | `apps/admin/` |

Per `AGENTS.md` scope rules, these are not built in this round: the governing spec set does not include sports-book features, and `docs/DECISIONS.md` records the three human-gated decisions (odds provider/licence, real-money terms, KYC/AML) that block them. Building them now would invent features against the specs. When authorized, they should reuse the wallet idempotency path unchanged (single stake → single payout per `bets` row is the constraint to design multi-leg settlement against).

## Testing / dependencies / compliance

- Tests: `pnpm -r test` — all suites green on 2026-11-06 after the fixes in this round (game 85, api-gateway 101, admin-risk 103, realtime 43; full run with zero `FAIL` lines). Event-bus integration tests are skipped without a local Redis (by design — they fail opaquely otherwise).
- Lint/typecheck: `pnpm -r lint` (0 errors; pre-existing unused-var warnings in wallet/vip) and `pnpm -r typecheck` (0 errors).
- Dependencies: patched versions only per the approved decision (fastify 4.x line retained, no Vite 5→6 / React version jump). No duplicate calculation paths were removed in this round (crash RTP/paytable is singly computed in shared-types).
- Gambling compliance: responsible-gaming fail-closed enforcement at the gateway, mandatory idempotency on money routes, provably-fair seed commitment (`serverSeedHash` published before the round). Remaining pre-launch gates: KYC/AML, odds licensing, Play upload-key re-registration.

## Installation

| | Radhika | gaming-platform |
|---|---|---|
| Client | Flutter app; `README.md` + Firebase config via CI secrets; native config files untracked/secret-guarded per the Phase 9 master prompt | Capacitor wrapper + WebView SPA; APK MIME mapping in both the Flask landing app and `infra/nginx/default.conf`, guarded by `scripts/predeploy/nginx-mime-check.sh` |
| Backend | Firebase (nothing to install) | `install.sh` one-command installer + `docs/specs/09_DEPLOYMENT.md` (compose, per-environment secrets, Terraform-equivalent nginx) + pre-deploy gates (`scripts/predeploy/*.sh`) |
| Contract test | N/A | Every service must publish `openapi.yaml` — the fleet test caught `support` missing one; now present for all 15 services |

**Summary:** on the 2026-11-06 tree gaming-platform is ahead of Radhika on API contracts, admin security, rate limiting, audit trail and deployment gates; behind on on-device storage (Radhika's secure-storage model), player 2FA, and KYC/AML. Betting-slip/quick-bet/statistics/DSL work is deliberately not started — it is blocked behind the recorded human-gated decisions, not behind engineering capacity.

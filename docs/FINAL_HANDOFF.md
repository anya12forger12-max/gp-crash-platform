# Final Handoff Report — Gaming Platform (Aviator / GP Crash hybrid)

Arc: backend API error-discovery phase of the security-audit / fix arc → close-out.

Date: 2026-11-13 (today)

## 1. Final verification state (closing session)

Full mandated gate suite, re-run on the final tree:

| Gate | Result |
|---|---|
| `pnpm -r lint` | ✅ 0 (clean) |
| `pnpm -r typecheck` | ✅ 0 (clean) |
| `pnpm -r test` | ✅ 0 (all suites green) |
| `scripts/predeploy/predeploy.sh` | ✅ PASS (secret-scan + nginx-mime-check + web/admin tests + web/admin builds) |
| `scripts/predeploy/nginx-mime-check.sh` | ✅ PASS (`.apk` → `application/vnd.android.package-archive`, http + location) |
| `scripts/dockerfile-check.sh` | ✅ PASS (all services: runnable start, health probe, unique port) |
| `scripts/predeploy/security-probes.sh` | ✅ PASS (5/5: unauth player routes → 401) |

Frontend builds (`@gp/web`, `@gp/admin`) built clean inside predeploy.

## 2. Closing-arc bugs found and fixed (this final stretch)

| # | Area | Defect | Fix | Status |
|---|---|---|---|---|
| 1 | `services/history` | 20 failing tests — `@fastify/cors` plugin expected fastify 4.x, fastify 5.1.0 installed (stale install) | re-ran `pnpm install` → `@fastify/cors` synced to 10.1.0 (peer fastify ^5) | ✅ 31/31 tests pass |
| 2 | `services/api-gateway` | `test/ratelimit.test.ts` — stale Redis key assertion (`ratelimit:user-123` vs real namespaced key `ratelimit:global:user-123`) → TTL `-2` | corrected key in test | ✅ 101/101 tests pass |
| 3 | `services/chat` | lint: 5× `@typescript-eslint/ban-ts-comment` (`@ts-ignore` → `@ts-expect-error`); two directives flagged unused by typecheck | replaced / removed directives | ✅ lint + typecheck clean |
| 4 | `services/leaderboard` | typecheck: Fastify v5 instance generics + `app.jwt` typing | explicit `const app: FastifyInstance = Fastify(...)` | ✅ typecheck clean |
| 5 | `apps/web` | typecheck: `!amountValid()` called a boolean (withdrawal bounds fix) | `!amountValid` | ✅ typecheck clean |
| 6 | `apps/web` | client hardening — no request timeout; raw `JSON.parse` on error bodies | 30 s `AbortController` timeout; defensive JSON parse | ✅ fixed |
| 7 | `apps/web` | deviceId from `Math.random` (not crypto-strong) | `crypto.randomUUID()` with fallback | ✅ fixed |
| 8 | `apps/web` | auto cash-out multiplier not clamped | clamp to (1.01, 1000] | ✅ fixed |
| 9 | `apps/web` | withdrawal amount not bounds-checked | min 1 / max 1,000,000 | ✅ fixed |
| 10 | dependency finalization | fastify `5.1.0` → `5.12.8` across services/packages; react-router-dom `^6.29.0`; lockfile regen | version finalization commit | ✅ gates green on final tree |

Final tree also verified: runtime-error scan of the last full run — error-level entries were only the expected/handled ones (poker payout failed ×5, blackjack payout failed ×1, poker post debit failed ×1).

## 3. Vulnerability & security remediation (final stretch)

`pnpm audit` sweep on the final tree:

- Before: **140 vulnerabilities** (all deps) / **59 prod** (7 low, 31 moderate, 17 high, **4 critical**).
- Critical (prod): `fast-jwt` ×3, `@capacitor/android` ×1; high: `zod`.
- Applied: `pnpm audit --fix` → `pnpm install` (root `pnpm.overrides` + lockfile sync).
- Result: **6 vulnerabilities remaining** (2 low / 3 moderate / 1 high) — residual items live in the `apps/aviator-crash` build/dev toolchain (uglify-js, react-router ×2, minimatch) and an unpatched elliptic.
- Backend criticals concretely resolved: `fast-jwt` → 6.3.6, `@capacitor/android` → ≥6.2.2, `zod` → ≥4.6.6.
- Regression caught & reverted during remediation: react-router override → ≥7.18 required React 19 (app runs React 18.3.1) → `useOptimistic` suite failure → override removed; full gates re-verified green.

Commit: `ef85936f` — `fix(security): apply pnpm audit overrides for vulnerable dependencies` (root `package.json` + `pnpm-lock.yaml`).
Push: `2ed07d49..ef85936f main -> main`; in sync at `ef85936f`.

## 4. Commits / push (closing session)

- `ec4ac5fb` — `fix(web): harden api client and feature input validation`
- `d68f840c` — `chore(deps): bump fastify to 5.12.8 and finalize dependency versions`
- Push: `7438c9ae..d68f840c main -> main` — `origin/main` now = `d68f840c` (in sync, no ahead/behind).
- Working tree: clean.

## 5. Remaining human-gated wrap-up (owner decisions — engineers cannot close)

Per `docs/TODO_HUMAN.md` and the arc close-out position:

1. **Legal counsel** — gaming licence; KYC/AML provider; player-funds segregation; tax/accounting of rake/payout liability; age-verification provider; RNG/odds certification.
2. **Play Store** — upload-key re-registration; store listing; release (real-money path blocked by store policy; free-play/social path remains the operating default).
3. **Physical-device QA** — real device test of the shipped APK/WebView.
4. **Real-credential runtime verification** — live backend with real secrets/keys.
5. **Trademark** — clearance.

Deferred (pre-existing): ODC native `dependencyCheckAggregate` (needs NVD API key; India region unsupported), authshield-lab mypy `--strict` cleanup.

## 6. Close-out position

Technical phase complete and **fully green** at hand-off:

- Full gates: lint ✅ · typecheck ✅ · test ✅
- Deployment checks: predeploy ✅ · nginx MIME ✅ · dockerfile ✅ · security probes ✅
- All discovered backend/API errors fixed and verified.

Remaining: human-gated items only.

## 7. Poker web live-verification close-out (2026-11-17)

Final round of the poker arc: the live dockerised stack was rebuilt after the
fairness/client-seed and wallet-debit fixes, and the poker web screen was walked
end-to-end against it.

- **Live REST walkthrough** (`/tmp/opencode/poker-e2e/rest-flow.mjs`): **17/17 PASS** — register → session → fund → attest → join ×2 → deal → installment padded (`1.00000000`) → hole-card privacy → post debit (`1000 → 999`) → fold → settle (`settled: true`) → stake returned.
- **Live browser walkthrough** (`puppeteer` against the built web bundle on the preview server): **30/30 PASS** — register through the UI, token stored under `gp.auth`, reload reuses the stored token, seated via Join, dealt, own hole cards face-up / opponent face-down, pot, post, fold, result, wallet balance, ledger — no console errors, no failed HTTP.
- **Socket**: gateway `/ws` handshake `connected` (feed=4).
- **Defects fixed in this close-out**: zod-4-strict `referenceId` rejected the platform's own `deterministicUuid` bet ids → relaxed to sha256-derived + ULID (instant-bet debit now validates); fairness outcome paths drifted to fresh `randomUUID()` client seeds → unified via `clientSeedFor` (`"changeme"` default); stale support-service residue (env/OpenAPI/probe/migrations) cleaned so the service-scoped gates pass again.
- **Final gate state**: `pnpm -r lint` ✅ · `pnpm -r typecheck` ✅ · `pnpm -r test` ✅ · all eight repo checks PASS (incl. integration-coverage, migrate, dockerfile, money-route, latency) · integration suite **24 files / 213 tests green**.
- Commit: `5067c59d` — `docs(decisions): record the fairness client-seed and referenceId contract fixes` (push: `0895baa6..5067c59d main -> main`, in sync).

---

## 8. Support retirement and promotions wiring (this round)

Two scope decisions closed the remaining 404s found in the API sweep, plus the
last cosmetic lint warning:

- **Support retired** — the support service and its UI were removed in the parallel
  lane rather than restored. `/v1/support/tickets` is now an intentional 404; no
  support service is present in the stack, gateway, or compose. The stale
  `SUPPORT_URL` still declared by admin-risk is tolerated by the generator's
  documented `localhost:9999` placeholder convention.
- **Promotions fully wired** — durable Postgres repository and migration
  (`promotions` schema, `NUMERIC(20,8)` money, unique `(user_id, promotion_id)`
  claim constraint), constant-time service-token guard on all `/internal/*`
  admin routes, decimal-safe wagering math, race-safe claim insert (409 on
  conflict), Dockerfile, `.env.example`, OpenAPI, gateway prefix and env, compose
  service, all gate-script lists, and routing/admin tests. Port **3022** (3014
  tournaments, 3016 chat). Commit `580bf8db`, pushed and in sync with origin.
- **Cosmetic** — wallet lint warning removed; the `/internal/users/:userId`
  erasure comment now states plainly that the endpoint is an acknowledgement
  stub. Implementing actual wallet closure needs a schema column and checks on
  every credit/debit path and is recorded as a gap below.

**Live promotions verification** (local Postgres after applying `001_promotions.cjs`,
service on 3022): `GET /health` 200 · `GET /v1/promotions` 200 · admin catalogue
list with valid token 200 / bad token 401 · `POST /internal/promotions` 201 ·
`POST /v1/promotions/LIVE_TEST/claim` 201 (`wageringTarget` 15.75000000 computed
in decimal) · repeat claim 409 `IDEMPOTENCY_CONFLICT` · `GET /v1/promotions/claims`
200. Test rows were deleted afterwards.

**Gate state at push**: lint ✅ · typecheck ✅ · promotions 5/5 + integration 4/4
+ gateway 107/107 ✅ · migrate/dockerfile/money-route/stack/service-url ✅.
Workspace-wide `pnpm -r test` and `service-scripts-check` /
`integration-coverage-check` were red on the in-flight `event-bridge` service.

### Deployment repair (post-handoff)

The half-merged `event-bridge` tree broke the deployment pipeline outright:
`pnpm install --frozen-lockfile` failed on a stale lockfile and on workspace
dependencies that did not exist (`@gaming-platform/*`), and the realtime
service could not compile because `event-bridge-integration.ts` referenced
files that were never committed, a private `EventBridge.io` field, and exports
that do not exist. It also published client-supplied balances/bets onto the
internal event bus — never deploy that path.

Repair applied: `event-bridge` is now a library package at
`packages/event-bridge` (its code only exports a Socket.IO bridge helper; it
has no server, health route, or schema, so it was never a service). Package
metadata, dependency names and `vitest.integration.config.ts` alias were
corrected; the broken integration was removed from `services/realtime`; and
the lockfile was regenerated.

Two latent build failures that would have blocked CI immediately after the
install fix were also repaired: six services (`chat`, `codenames`,
`game-engine`, `gin-rummy`, `leaderboard`, `pictionary`) included `test/**/*`
in `tsconfig.build.json` while declaring `rootDir: ./src`, which made every
`pnpm -r build` fail with TS6059; and the legacy `apps/aviator-crash` CRA app
resolved the workspace's `eslint@9` instead of the eslint 8 that
`react-scripts@5` needs, failing its build with unknown ESLint options. Its
build scripts also used Windows-only `set`, so the build never set
`GENERATE_SOURCEMAP=false` on Linux.

Verified with CI's Redis service locally: `pnpm install --frozen-lockfile` ✅,
`pnpm -r lint`/`typecheck` ✅, `pnpm -r test` ✅, `pnpm -r build` ✅, bridge unit
tests 3/3 ✅, image smoke (`ota` healthy on port 3009) ✅, and all deployment
gates (`service-scripts`, `integration-coverage`, `stack`, `service-url`,
`dockerfile`, `money-route`, `latency-budget`, `migrate`, `predeploy`) ✅.

**Newly discovered gap**: wallet `/internal/users/:userId` returns 200 without
closing the wallet or blocking movements (auth and responsible-gaming do erase).

---

**Hand-off owner**: product/legal (items 1–5 above) + release operator (Play Store).
**Next engineer action**: none blocking; resume only with owner decisions.

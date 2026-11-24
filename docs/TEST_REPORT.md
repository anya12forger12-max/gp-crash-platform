# Test Report — Aviator / Hybrid Gaming Platform

Part of the OpenCode build docs. Read [`specs/00_shared_contracts.md`](specs/00_shared_contracts.md), [`00_MASTER_INSTRUCTIONS.md`](00_MASTER_INSTRUCTIONS.md) and [`specs/08_TESTING.md`](specs/08_TESTING.md) first.

Generated after the final verification pass of the sports-betting build-out
(frontend player screens, admin dashboard, lobby chat, APK MIME fix, pre-deploy gates).

## 1. How the suite is run

| Layer | Command | Scope |
|---|---|---|
| Unit (all workspace packages) | `pnpm -r test` | every `packages/*`, `apps/*`, `services/*` with a vitest suite |
| Web player app | `pnpm --filter @gp/web test` | 10 files / 101 tests (jsdom + RTL) |
| Shared UI | `pnpm --filter @gp/ui test` | 2 files / 10 tests |
| Admin dashboard | `pnpm --filter @gp/admin test` | 1 file / 3 tests |
| Realtime gateway | `pnpm --filter @gp/realtime-service test` | 3 files / 43 tests |
| Game service | `pnpm --filter @gp/game test` | 7 files / 85 tests |
| API gateway | `pnpm --filter @gp/api-gateway test` | 5 files / 100 tests |
| Landing page | `cd apps/landing && python3 -m pytest test/ -q` | 1 file / 28 tests |

Cross-service integration suite (real Postgres + Redis):

```bash
bash scripts/integration-test.sh        # boots pg/redis containers, migrates, runs vitest.integration.config.ts
```

Static cross-service coverage gate:

```bash
bash scripts/integration-coverage-check.sh   # every service must be exercised under tests/integration/
```

## 2. Final results (this pass)

- `pnpm -r lint` — **0 errors** (only pre-existing warnings).
- `pnpm -r typecheck` — **clean** (this pass surfaced and fixed one real defect, see §5).
- `pnpm -r test` — **all green** (exit 0).
- `bash scripts/predeploy/predeploy.sh` — **PASS**:
  - secret-scan (PEM / tracked `.env` / signing props / Firebase configs) — PASS
  - nginx `.apk` MIME mapping gate — PASS
  - `@gp/ui`, `@gp/web`, `@gp/admin` tests + production builds — PASS
- Landing page tests — **28/28 PASS**.
- `bash scripts/predeploy/security-probes.sh` — 401 on unauthenticated player endpoints against a live stack.

## 3. Bugs found and fixed this pass

1. **`services/support` typecheck failure** (`src/app.ts` / `src/repo.ts`): the ticket enums were declared as `readonly T[]` arrays of string-literal unions, but zod v3 `z.enum()` requires a readonly tuple of literals. Fixed by declaring the constants as const tuples (`as const satisfies readonly T[]`). Without this, the whole workspace typecheck failed.
2. **`scripts/stack-check.sh` failure**: `infra/docker-compose.stack.yml` was stale — it did not yet contain the `support` service block. Fixed by regenerating via `scripts/compose-generate.sh` (now emits 15 services).
3. **`scripts/service-url-check.sh` failure**: `SUPPORT_URL` was missing from `.env.example`, and the support service collided on **port 3013** with the rewards service. Fixed by moving support to **3015** (`ENV PORT`, `EXPOSE`, healthcheck, zod default, `.env.example` → `SUPPORT_URL=http://localhost:3015`).
4. **`scripts/integration-coverage-check.sh` failure**: the support service had no integration test. Fixed by adding `tests/integration/support-tickets.test.ts` (player open/read/cross-user-isolation; agent reply → `open→pending`; resolve requires `resolutionNote`; resolved tickets refuse player messages) and adding `support` to the migration list in `scripts/integration-test.sh`.

## 4. Deliverables completed alongside the gates

- **Shared UI (`@gp/ui`)**: added `interactive.tsx` — Sheet, Dialog, ConfirmDialog, Tabs, Switch, Select, Avatar, ProgressBar, TimeAgo, MaskedName, `maskUsername()`.
- **Player app (`apps/web`)**: wired all previously-`<NotReady />` routes — history (+detail with seed-hash verify), profile, VIP, leaderboard, wallet (real transactions, crypto/fiat deposit, withdraw, payment status), home quick-nav/live-wins/leaderboard preview, crash chat tab, spec-correct bet states (WAITING=Bet, placed=Cancel, RUNNING=Bet next round, cash-out at server multiplier).
- **Realtime**: lobby chat implemented server-side (`chat:send`/`chat:message`/`chat:snapshot`, bounded history, budget-checked) + client slice/socket wiring.
- **Admin app (`apps/admin`)**: new workspace — role-gated shell, TOTP login, Overview/Exposure/Withdrawals/Risk/Users/Config/Bundles/Audit pages.
- **APK MIME**: `application/vnd.android.package-archive` mapping in landing (Flask) + `infra/nginx/default.conf` (http-level types + `\.apk$` location) + `scripts/predeploy/nginx-mime-check.sh` guard; landing tests assert the content type.

## 5. Outstanding / deferred

- Full integration suite requires Docker (Postgres + Redis containers) — not runnable in this environment; static coverage gate now passes with 15 services exercised.
- User-gated items: Play Store upload-key re-registration, physical-device test, real-credential runtime verification.
- Authshield-lab mypy `--strict` cleanup remains deliberately soft (round-38 rationale).

## 6. Verdict

**All gates green; no known failing checks.** The platform is in a release-ready state for the v1.2.32+ lineage: lint, typecheck, unit, integration-coverage, secret-scan, nginx-MIME, landing, and pre-deploy all pass.

## 7. Blueprint mapping status (steps 1–12, consolidated)

The sports-betting blueprint was mapped section-by-section against the platform and the
mapping phase closed on 2026-11-06.

| Step | Blueprint area | Status |
|---|---|---|
| 1 | Planning the app (platform, features, multi-account, biometric, notifications) | 🟡 mobile+web via Capacitor wrapper; multi-account/biometric/notifications deferred |
| 2 | Database design (user / matches / bet / transaction models) | 🟡 user+bet+ledger ✅; matches ❌ (odds-provider/licence decision) |
| 3 | Backend setup (Node/Express-or-Django, JWT, hashing, bet endpoints) | ✅ Node/Fastify + JWT + hash + endpoints |
| 4 | Frontend design (responsive, Material) | 🟡 Tailwind mobile-first ✅; Material = deviation |
| 5 | Auth implementation (Firebase-or-similar, hashed, bet-user link) | 🟡 custom JWT (deviation); hashed ✅; link ✅ |
| 6 | Betting logic (odds fetch, real-time, comparison) | 🟡 real-time ✅; odds/comparison → open go/no-go |
| 7 | UI development (bet screens, history, accounts, notifications) | 🟡 screens ✅; notifications ❌ |
| 8 | Testing (unit/native, manual Android) | ✅ JS suites + Android APK; native deviation |
| 9 | Optimization & deployment (optimize, manual update, sign, upload) | ✅ gates + signing + MIME |
| 10 | Post-launch (monitor, fix, update) | ✅ support/OTA/admin/crash/analytics mapped |

**Closure**: spec-valid scope implemented and verified; remaining gaps deferred behind the
open human-gated decisions.

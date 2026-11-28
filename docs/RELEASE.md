# Release process

Status: process definition. No production release has been made; see
[DEPLOYMENT_REPORT.md](../DEPLOYMENT_REPORT.md). A release is not a production
launch: legal/compliance approval and manual cloud configuration remain
separate gates.

## Versioning and tags

| Layer | Version source | Bump rule | Tag |
|---|---|---|---|
| Native APK | `versionName` / `versionCode` in `android/app/build.gradle` | Native code, Capacitor core/plugins or permissions change | `vX.Y.Z` or `apk-vX.Y.Z` |
| Web SPA / OTA | `apps/web/package.json` version, injected as `VITE_APP_VERSION` | UI/game/client changes; must declare `min_native_version` | `web-vX.Y.Z` |
| Service image | `services/<name>/package.json` | API contract or service behaviour change | `service-<name>-vX.Y.Z` |

SemVer `MAJOR.MINOR.PATCH+BUILD` applies to every layer. Conventional commits
feed the structured changelog (Features, Bug Fixes, Performance, Security &
Refactoring) and the SHA-256 table for APK/OTA artefacts. A `web-v*` tag must
match `apps/web/package.json`; the OTA workflow fails rather than publishing a
bundle whose version disagrees with its release notes. Never edit a published
tag; create a new patch release instead.

## Release IDs

Each attempted deployment gets a unique, immutable id:

```
rel-YYYYMMDD-<short-sha>       e.g. rel-20261126-1a2b3c4
```

Record with it: commit SHA, source branch/tag, author, image tags, migration
set, target environment, validation results, approvers, deploy start/end, and
rollback id if any. Release ids are also used in Grafana annotations and error
tracker releases.

## Staging validation (required before an approval request)

1. `pnpm -r lint && pnpm -r typecheck && pnpm -r test`.
2. Static/deploy gates: `pnpm check:all` (Dockerfiles, migrations, service
   URLs, integration coverage, latency budget, integration suite).
3. Build web/admin/landing and all service images; record SHA-256 digests.
4. Apply migrations to a fresh staging database; verify seed rows and first
   admin seed (development credential must not be reused).
5. Run the Playwright demo E2E suite (`pnpm exec playwright install chromium`
   once, then `pnpm exec playwright test`) and keep the manual browser smoke
   against staging: login, balance read, socket connect, admin role denial, and
   no payment/provider call in demo mode. Record the build and viewport used.
   The automated suite stubs `/v1/*`; it is not a live-money walkthrough.
6. Run the conservative HTTP probe only against local/staging:
   `BASE_URL=https://api.<staging-domain> RPS=2 DURATION_SECONDS=10 node tests/performance/load-check.mjs`.
7. Smoke: login, balance read, socket connect, admin role denial, no payment
   call in demo mode, health/ready/metrics on every service.
8. Capture LCP/INP/CLS from a browser trace and note the viewport/build.
9. Record results in the release entry; a failed gate blocks promotion.

## Production approval

- Production deploy is a **manual, gated** GitHub environment action. The
  workflow does not auto-promote from staging. Both automatic and manually
  dispatched deploys first require a successful CI run for the exact resolved
  commit; environment reviewers are an additional, separate gate.
- Required approvals (names are placeholders): Release Manager, Ops/On-call
  owner, and Legal/KYC signoff for any change touching money, KYC or player
  funds. Add the named reviewers in GitHub environment settings.
- Approval must reference the release id and the staging evidence above. No
  approval means no deploy, even if CI is green.
- Freeze window and announcement are agreed with on-call before starting.
- Payout/payment provider changes require an additional finance approval and
  are blocked entirely until the legal gaps in the root README are closed.

## Deployment history

| Release id | Date | Commit/tag | Environment | Images | Migrations | Result | Approvers |
|---|---|---|---|---|---|---|---|
| _No production deployments recorded_ | — | — | — | — | — | NOT DEPLOYED | — |

Append one row per attempt, including rollbacks and failed health checks.
Never rewrite a row; add a correction entry with its own release id.

## Rollback criteria

Roll back immediately when any of these holds after a deploy:

- Any service `/health` or `/ready` fails for more than one minute.
- Error rate above 2% for five minutes or p95 latency above the agreed budget.
- Ledger/balance discrepancy, duplicate settlement or idempotency failure.
- Admin RBAC denial fails, audit chain breaks, or admin host becomes public.
- Socket handshake/authentication regresses or round state stops advancing.
- Migration failure, crash loop, or data corruption suspected.
- Legal/compliance control regression (age gate, responsible-gaming path).

## Failed-health-check handling

1. Stop the rollout; do not run more migrations or retry blindly.
2. Keep or restore the last known-good image tag (see
   [DEPLOYMENT.md](DEPLOYMENT.md#rollback)).
3. Capture `docker compose logs`, `/health`, `/ready`, Grafana snapshot and
   the release id before restarting anything; preserve evidence.
4. Page the on-call owner using [RUNBOOK.md](RUNBOOK.md); open an incident with
   severity and timeline.
5. Verify rollback health, then decide whether to fix forward in a new release.
6. If data was affected, follow [BACKUP_RESTORE.md](BACKUP_RESTORE.md). Never
   reset or overwrite production data without an approved recovery plan.
7. Update the deployment history with the failure, rollback and follow-up id.

OTA failures follow the same discipline: deactivate the bundle, confirm client
rollback, then publish a new `web-v*` release rather than reactivating a broken
bundle.

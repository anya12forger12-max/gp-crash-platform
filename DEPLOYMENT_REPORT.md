# Deployment report

**Deployment status: NOT DEPLOYED (production).** No cloud account, VPS, DNS zone, TLS
certificate, registry credential, GitHub environment, provider key or signing
keystore is configured. Nothing production-facing has been launched. This
repository remains a partial implementation and is **not** a licensed real-money
platform; the legal/compliance blockers in the root [README.md](README.md) are
unchanged.

**Demo runtime (live, not production):** public debug and signed release APKs
are downloadable from the permanent raw URLs in
`/home/anya/rudra/PUBLIC-APK-LINK.md`, a backend-free static demo is served at
`https://anya12forger12-max.github.io/gp-city-of-lights-demo/`, and a local
backend plus Quick Tunnel gateway is running behind the stable
`gateway-url.txt` pointer. This is an ephemeral QA/demo setup with no domain,
no payment provider and no real money. It does **not** change the production
verdict above, and it is not a substitute for the manual provider/compliance
steps at the end of this report.

## Delivered ecosystem

| Area | Location | Status |
|---|---|---|
| Conservative HTTP load probe | [tests/performance/load-check.mjs](tests/performance/load-check.mjs), [tests/performance/README.md](tests/performance/README.md) | Delivered; syntax checked; not executed (no approved target) |
| Environment strategy | [docs/ENV.md](docs/ENV.md) | Delivered; validator added at `scripts/validate-env.mjs` |
| Deployment architecture and first-deploy runbook | [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Delivered |
| Release/approval/rollback process | [docs/RELEASE.md](docs/RELEASE.md) | Delivered |
| Daily operations and incidents | [docs/RUNBOOK.md](docs/RUNBOOK.md) | Delivered |
| Backup, restore and drills | [docs/BACKUP_RESTORE.md](docs/BACKUP_RESTORE.md) | Delivered |
| Production compose / nginx / secrets | `infra/docker-compose.prod.yml`, `infra/nginx/prod.conf`, `.env.production.example` | Delivered; local dev compose and generated stack preserved |
| Monitoring assets | `infra/docker-compose.monitoring.yml`, `infra/prometheus/`, `infra/grafana/` | Delivered; current rules parse as YAML (14 rules, 6 candidate-only); no Alertmanager service, route or receiver is configured, so the readiness gate now fails; `promtool` unavailable locally |
| CI gates | `.github/workflows/ci.yml` | Extended with scoped format, security audit and readiness jobs |
| Production deploy workflow | `.github/workflows/deploy.yml` | Delivered; staging auto-promotion, production dispatch with environment approval |

A demo-only Playwright suite was added and passed (20 passed, 1 optional skip),
then **reverted at the user's request**. Staging validation now relies on the
manual browser smoke checklist in [DEPLOYMENT.md](docs/DEPLOYMENT.md) and
[RELEASE.md](docs/RELEASE.md). No secrets, real payments or real bets are
involved in any validation described here.

## CI/CD workflow

- `ci.yml` runs on pushes/PRs: install, lint, typecheck, unit tests, integration
  services, and artefact checks (migrations, Dockerfiles, URLs, money routes).
- `ota-publish.yml` builds the web app for `web-v*` tags, hashes the bundle and
  publishes it to object storage with a placeholder upload command.
- `apk-release.yml` builds/signs the Android artefacts for `apk-v*`/`v*` tags.
- `audit-services.yml` provides repository/service auditing.
- `deploy.yml` promotes successful `main` CI runs to `staging` automatically and
  deploys `production` only via `workflow_dispatch`. Both use GitHub
  environments; named reviewers for `production` must be configured in the
  GitHub UI before that environment can be approved.
- The deploy path is immutable: a git SHA/tag selects images, pre-deploy backups
  run first, migrations are serial, health checks gate the rollout, and a failed
  health check triggers automatic rollback to the previous recorded tag.
- OTA and APK publication remain manual approvals; a green CI run alone is not
  a production release.

## Security configuration

- Gateway verifies player access tokens with an algorithm allowlist and
  revocation checks; admin uses a separate secret/issuer with fingerprint
  binding. (The audited branch still uses HS256; any RS256 migration must be a
  separate, explicitly verified change.)
- Admin uses a separate secret/issuer, per-endpoint RBAC, TOTP and a
  hash-chained audit log.
- Service-to-service calls require `X-Service-Token` compared in constant time;
  wallet money routes require their own credential where configured.
- CORS is restricted to explicit app/admin origins; service ports, Postgres
  and Redis stay private; admin host is VPN/IP-allowlisted in the design.
- Secrets live only in env files/secret stores, never in git or `VITE_*`
  values. `.env` is gitignored; gitleaks runs in CI because push protection is
  not actually active on this repository plan (see root README).
- Production error handling is generic and redacted; no stack traces or
  provider payloads are returned to clients (see [docs/ENV.md](docs/ENV.md)).

## Local validations performed

| Check | Result |
|---|---|
| `node --check` on `validate-env.mjs` and `load-check.mjs` | PASS |
| `bash -n` on all new shell scripts | PASS |
| YAML parse of all workflows/compose/prometheus files | PASS |
| `bash scripts/ci-readiness.sh` | **FAIL (expected):** deploy preflight rejects the missing Alertmanager route/receiver; this is a real readiness gap, not a code failure |
| `bash scripts/deploy-readiness.sh` | **FAIL (expected):** Prometheus rules exist, but no Alertmanager route/receiver can deliver an alert |
| `docker compose config` (prod, prod+monitoring, all profiles) | PASS (agent validation, dummy values only) |
| `nginx -t` on rendered `infra/nginx/prod.conf` | PASS (agent validation with test certs) |
| `promtool check config/rules` | Historically PASS (9 alert rules); current `infra/prometheus/alerts.yml` parses as YAML with 14 rules (6 candidate-only), but `promtool` is unavailable locally so no current PromQL validation is claimed |
| `pnpm install --frozen-lockfile` on the post-revert tree | PASS (after regenerating `pnpm-lock.yaml` with `pnpm install --no-frozen-lockfile`) |
| `pnpm -r lint` | PASS |
| `pnpm -r typecheck` | PASS |
| `pnpm -r test` | PASS |
| `pnpm check:all` (static gates + integration) | PASS: 218/218 integration tests (after flushing the local Redis test DB) |
| `node scripts/validate-env.mjs staging <synthetic env>` | PASS: 64 checks, no values printed |
| `node scripts/validate-env.mjs production <synthetic env>` | PASS: 64 checks, no values printed |
| `pnpm audit --audit-level=high` | **PASS on the current tree**: 0 advisories (0 critical, 0 high, 0 moderate, 0 low; 1,982 dependencies). An earlier post-revert tree failed with 112 vulnerabilities; see the history below |
| Load probe execution | Not run: no approved local/staging target was started |
| Docker image builds / HTTPS health smoke | Not run: no Docker daemon and nothing is deployed |

Code gates and the dependency audit were re-run on the current tree. Readiness
was also re-run and now fails, by design, on the missing Alertmanager
route/receiver: candidate rules are not live monitoring, so this report does
not record a readiness PASS. The env, compose and nginx checks above were run
earlier; those files are unchanged by the current work. Reverting `294e0bb` historically
restored an older lockfile that no longer matched the later manifests, so
`pnpm install --no-frozen-lockfile` was used once to regenerate it; frozen
install then passed. That post-revert state failed the audit because the
overrides and `dependency-guard.sh` had been removed. Later commits on the
branch re-applied the dependency remediation (`f821a5b`, `0778e69`, `5716d2d`);
the current lockfile and manifests are consistent, `dependency-guard.sh` passes
(28 overrides, 31 manifests), and `pnpm audit --audit-level=high` reports no
advisories. The earlier failure is retained here as history, not as the current
verdict.

## Manual configuration still required

See [docs/PROVISIONING.md](docs/PROVISIONING.md) for the complete input
checklist. At minimum:

- VPS/static IP, OS hardening, Docker/Compose/nginx/certbot installation.
- Domain registration, DNS records for `app/api/ws/admin/cdn`, TLS certificates
  and renewal, HSTS, admin IP allowlist.
- SSH deploy key and host secrets; GitHub environments, reviewers and branch
  protection; GHCR registry credentials and deploy token.
- Object storage bucket/CDN, retention/versioning and backup encryption key.
- Provider sandbox keys for any approved staging integration; live keys only
  after legal signoff. Error tracker DSN, SMTP/notification credentials, an
  Alertmanager service/route and at least one real receiver integration.
  Monitoring endpoints alone are not alert delivery.
- Android signing keystore and release credentials.
- Legal/KYC signoff: gaming licence, KYC/AML controls, responsible gambling,
  segregation of player funds, independent RNG certification, tax/audit
  treatment, and store-policy review. None of these is implemented here.

## Commit and approvals

- The deployment tooling, docs, scripts, monitoring assets and this report were
  committed as `711cff6` and pushed to `origin/feat/aviator-protocol-adapter`
  after approval. The commit was cherry-picked onto the then-current remote tip
  rather than force-pushed; no history was rewritten.
- Concurrent child agents had earlier pushed other verified work without an
  explicit approval for each individual commit: `294e0bb` (dependency
  overrides), `ffccb65` (accessible input labels and wallet retry UI),
  `a63c970` (demo-only Playwright suite) and subsequent dependency-security
  commits. Those changes are in the remote branch history.
- At the user's explicit confirmation, three earlier commits were then reverted
  as **new commits with no history rewrite**: `6c29c8d` (demo-only Playwright
  suite), `dd6f1fd` (accessible input labels and wallet retry UI) and `266b683`
  (dependency overrides and audit guard). Consequences are deliberate but must
  be understood: there is no automated E2E suite, the UI a11y/retry fixes are
  gone, and the `pnpm` overrides plus `scripts/dependency-guard.sh` are removed,
  so previously patched dependency advisories could return. `pnpm audit` and
  remediation remained mandatory before any deploy. Subsequent commits
  re-applied the dependency remediation, so the current tree no longer has that
  audit failure; the missing automated E2E suite and reverted UI fixes remain.
- The pushed tree before the reverts was validated: lint, typecheck and unit
  tests passed, `check:all` passed 218/218 integration tests, Playwright had 20
  passed and 1 optional skip, and `ci-readiness` passed. The post-revert tree
  was validated again: lint, typecheck, unit tests, `check:all` (218/218) and
  both readiness scripts passed, but `pnpm audit --audit-level=high` failed with
  112 vulnerabilities. On the current tree the code gates and dependency audit
  pass; `ci-readiness` now fails by design because no Alertmanager route or
  receiver can deliver an alert. A provisioning input checklist is in
  [docs/PROVISIONING.md](docs/PROVISIONING.md).
- The additive Aviator conformance work authorized on 2026-11-28 is committed on
  this branch (`7d4edd0` and follow-ups); its local validation is recorded
  above. That is not deployment authorization and Phase 50 remains NOT DEPLOYED
  / NO-GO.
- Nothing in this report should be read as a production-readiness claim: the
  legal/compliance blockers and the manual infrastructure configuration listed
  above are still open. No production deploy was attempted.

## Conclusion

The deployment **tooling and documentation ecosystem** is in place, but
production launch remains blocked by legal/compliance gaps and by the manual
cloud configuration listed above. Do not describe this repository as
production-ready or deploy it until every gate in
[docs/RELEASE.md](docs/RELEASE.md) passes with named approvals.

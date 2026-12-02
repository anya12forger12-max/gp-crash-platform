# Provisioning inputs required before deployment

**No deploy has been performed.** This document lists the concrete inputs an
operator must supply before `docs/DEPLOYMENT.md` can be executed. Nothing here
is a credential: all values are placeholders. Secrets belong in the GitHub
environment/secret store or a root-owned env file on the VPS, never in git or
in a ticket.

## 1. Infrastructure

| Input | Needed for |
|---|---|
| `<VPS_IP>` and SSH user | Deploy host in `.github/workflows/deploy.yml`; `scripts/deploy.sh` |
| SSH private key + known host fingerprint | GitHub `STAGING_SSH_KEY` / `PRODUCTION_SSH_KEY` secrets and host verification |
| OS/version and Docker Engine + Compose v2 versions | `infra/docker-compose.prod.yml` compatibility |
| Firewall rules: 80/443 only from the internet, SSH restricted | nginx is the only published service |
| `<DOMAIN>` plus DNS A/AAAA records for `app`, `api`, `ws`, `admin`, `cdn`, `landing` | TLS, CORS allowlist, WebSocket upgrade, asset host |
| TLS certificate path or Let's Encrypt account email | `infra/nginx/prod.conf`; certbot renewal |
| Admin IP allowlist/CIDRs | Admin host access control |
| Object-storage endpoint and bucket for builds/backups | OTA, APK, `scripts/backup-db.sh` |

## 2. Registry and CI/CD

| Input | Needed for |
|---|---|
| GHCR namespace and a token with `write:packages` | Image build/push in CI |
| Deploy token scoped to the target repositories | Image pull on the VPS |
| GitHub environments `staging` and `production` | Approval gate; `production` needs named reviewers |
| Branch protection on `main` and the deploy branch | Only verified commits may be promoted |
| `GP_IMAGE_TAG` / `GP_RELEASE_ID` values | Immutable production image selection |

## 3. Application secrets

Supply every variable in [`.env.production.example`](../.env.production.example),
using unique values of at least 32 characters for secrets. Validate before any
deploy:

```sh
node scripts/validate-env.mjs staging .env.staging
node scripts/validate-env.mjs production .env.production
```

Groups:

- Core URLs: `DOMAIN`, `APP_URL`, `API_URL`, `WS_URL`, `ADMIN_URL`,
  `LANDING_URL`, `CORS_ORIGIN`, `TRUSTED_PROXY_IPS`.
- Data: `DATABASE_URL`, `POSTGRES_PASSWORD`, `REDIS_URL`, `REDIS_PASSWORD`.
- Auth: `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `ADMIN_JWT_SECRET`,
  `OTP_HASH_KEY`, `SERVICE_TOKEN`, `WALLET_SERVICE_TOKEN`, `OTA_SERVICE_TOKEN`,
  `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`.
- Providers (sandbox first): `CRYPTO_PROVIDER_*`, `FIAT_PROVIDER_*`,
  `PAYOUT_API_*`, `CRYPTO_CONFIRMATIONS`.
- Assets: `S3_*`, `CDN_BASE_URL`, `APK_DOWNLOAD_URL`, `OTA_MIN_NATIVE_VERSION`.
- Operations: `BACKUP_ENCRYPTION_PASSPHRASE`, `BACKUP_S3_BUCKET`,
  `GRAFANA_ADMIN_PASSWORD`, `SMTP_*`, `ALERT_EMAIL`, `ALERT_WEBHOOK_URL`,
  `PROMETHEUS_RETENTION`, plus an Alertmanager file (default
  `infra/alertmanager/alertmanager.yml`, override with `GP_ALERTMANAGER_CONFIG`)
  containing a route and a real receiver. Prometheus rules alone do not deliver
  an alert, so readiness fails until that file is present.
- Android release: signing keystore, alias and store passwords (out of band).

## 4. Backup and recovery

- Backup destination bucket, encryption passphrase and retention policy.
- Agreed RPO/RTO and a scheduled `scripts/restore-drill.sh` window.
- Verified `scripts/backup-db.sh` → `scripts/restore-db.sh` round trip on
  staging before production data exists.

## 5. Compliance sign-off (blocking)

Gaming licence, KYC/AML controls, responsible-gambling limits, segregation of
player funds, independent RNG certification, tax/audit treatment and store
policy review. None is implemented in this repository. Real-money payments and
real bets are out of scope.

## 6. Acceptance gates before any deploy

1. `pnpm -r lint && pnpm -r typecheck && pnpm -r test`.
2. `pnpm check:all` (integration suite and static gates).
3. `bash scripts/ci-readiness.sh` and `bash scripts/deploy-readiness.sh`.
4. Env validation for the target mode with real, unique values.
5. `pnpm audit --audit-level=high` and documented remediation of every finding.
6. Manual browser smoke from [DEPLOYMENT.md](DEPLOYMENT.md) against staging.
7. Backup, restore drill and rollback drill passed.
8. Named approval recorded in the GitHub environment.

Until all of the above are true, the Phase 50 verdict remains **NO-GO**.

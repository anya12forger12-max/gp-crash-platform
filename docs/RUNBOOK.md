# Deployment runbook

## First-time server setup

1. Install Docker with the Compose v2 plugin (or a Kubernetes cluster with
   `kubectl`, nginx ingress and cert-manager), create a non-root deploy user,
   enable key-only SSH, configure the firewall to expose only 80/443, and set up
   certbot/ACME for TLS.
2. Provision managed Postgres and Redis (or start the local ones with
   `--profile local-db` for a throwaway host), plus S3-compatible object storage
   and DNS for `api`, `play`, `win2x`, `ws`, `app`, `cdn` and `admin`.
3. Create the secrets described in `docs/ENV.md`. On Compose, use a `chmod 600`
   env file. On Kubernetes, create `gp-runtime` and `ghcr-creds` in namespace
   `gp` before the first apply.
4. Set `DATABASE_URL` once (base DSN, no query string) in CI and on the host.
   CI migrations and runtime services must point at the same database.

## Deploy

Compose:

```bash
docker compose --env-file .env -f infra/docker-compose.prod.yml pull
docker compose --env-file .env -f infra/docker-compose.prod.yml up -d --remove-orphans
docker compose --env-file .env -f infra/docker-compose.prod.yml ps
```

Kubernetes:

```bash
bash scripts/k8s-render.sh --domain <domain> --tag "$GITHUB_SHA" \
  --admin-cidrs '<cidr>' --redis-host <host> --mysql-host <host> > /tmp/gp-k8s.yaml
kubectl apply -n gp -f /tmp/gp-k8s.yaml
for d in $(kubectl get deployments -n gp -o name); do
  kubectl rollout status -n gp --timeout=300s "$d"
done
```

CI performs both paths with the same image tag. It builds one image per
service, runs `pnpm migrate` with `DATABASE_URL`, then deploys.

## Bootstrap data and health

- `pnpm migrate` creates every service schema.
- `pnpm seed` applies migrations again and verifies games, VIP tiers and
  platform config. The first superadmin is seeded by `admin-risk` at startup
  from `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` / `SEED_ADMIN_TOTP_SECRET`;
  it is not part of `pnpm seed`. Enrol the operator-supplied TOTP secret in an
  authenticator before boot — the service never generates or logs it.
- Verify `/v1/health` on `api-gateway`, `/ready` on core services and `/` on
  static frontends. A deployment is not healthy until the new rollout reaches
  `Available`; an old generation's health is not enough.

## Backup and restore drill

Nightly `pg_dump` per schema to object storage (30-day retention) and continuous
WAL archiving are required. Once a month, restore the latest dump and WAL into
staging, run `pnpm migrate`, verify row counts and a smoke test, and record the
result here. Redis holds only transient state and is never restored over
Postgres.

**Flush Redis when the database is replaced or restored.** Redis keeps
cross-request state that points into Postgres: the crash engine's
`round:current:crash` pointer, login sessions, and rate-limit counters. After a
database swap the round pointer can name a round that no longer exists, and the
engine then repeats `round error: round <id> not found` forever instead of
starting a new round. `redis-cli FLUSHALL` (all state is rebuildable) and a
restart of the round services is the recovery; players simply sign in again.

## Secret rotation

Rotate JWT/session keys, the service token, provider keys and the OTA token on
a published schedule and immediately after any suspected exposure:

1. Generate new values outside the repository.
2. Update CI secrets and the Compose env file or `gp-runtime`.
3. Redeploy so new pods read the new values; rotate tokens in providers too.
4. Verify health, login, withdrawals and webhook delivery. Revoke old values.

## Incident procedures

- **Service down:** inspect health/readiness, recent image tag and logs, then
  redeploy the previous tag. Migrations are backward compatible; do not roll
  back the database.
- **Database failover:** promote the replica, update `DATABASE_URL` everywhere
  (CI and runtime), confirm each service's `search_path`, then restart services.
- **Redis failover:** clients reconnect; verify streams and rate limits recover.
  Do not promote Redis data over Postgres.
- **Bad OTA bundle:** deactivate it in admin. Installed APKs currently keep the
  SPA bundled in the APK; client-side bundle application and auto-rollback are
  not implemented yet.
- **Secret leak:** revoke first, rotate as above, then review access logs. Never
  paste the secret into an issue, PR or chat message.

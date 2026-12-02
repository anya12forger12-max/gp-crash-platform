# Deployment

**Status: chosen architecture and first-deploy runbook, not a deployed system.**
No VPS, domain, DNS, TLS certificate, registry credential or cloud provider is
configured at the time of writing. Production launch also remains blocked by
the legal/compliance items in the root [README.md](../README.md) and by the
manual steps at the end of this document. See
[DEPLOYMENT_REPORT.md](../DEPLOYMENT_REPORT.md) for current status.

A separate **demo runtime** is live and must not be confused with the production
deployment described here: public APK downloads, a backend-free static demo and
a local backend behind an ephemeral Quick Tunnel with the stable
`gateway-url.txt` pointer. It has no domain, TLS certificate, payment provider
or real money, and recovery is documented in [../ops/README.md](../ops/README.md).

This document details the concrete plan that implements the options sketched in
[specs/09_DEPLOYMENT.md](specs/09_DEPLOYMENT.md). The infrastructure and
workflow files are owned by the infrastructure agent; treat paths here as the
agreed layout and verify the checked-out files before executing a deploy.

## Chosen architecture

- **Single VPS**, Docker Engine + Compose v2, all services and datastores as
  containers with named volumes.
- **nginx** on the host terminates TLS, serves the SPA and landing page, and
  proxies REST to `api-gateway` and `/ws` to the gateway's upgrade path.
- **GitHub Container Registry (GHCR)** holds images tagged with the git SHA and
  release tag. Images are built by GitHub Actions from the monorepo Dockerfiles.
- **GitHub Actions** runs CI on pull requests and a gated deploy workflow on
  main/tags. Production deploys require GitHub environment approval.
- **Prometheus + Grafana** scrape `/metrics` from services and the host; logs
  are pino JSON collected from container stdout. Alerting rules are staged
  alongside dashboards in `infra/`, but no Alertmanager route or receiver is
  configured, so readiness fails and candidate rules are not live monitoring.
- Postgres and Redis run on the same VPS for staging/demo. For a larger
  deployment, move them to managed instances before increasing traffic.

### Why single VPS instead of managed cloud or Kubernetes

- Cost and operational simplicity for a demo/social-casino platform still
  undergoing legal review; no cluster control plane to operate.
- One network boundary to reason about; internal service ports stay private.
- Compose matches the local stack, so a deploy is a predictable
  `pull → migrate → up → health check` sequence.
- Trade-off accepted: no automatic multi-AZ high availability and no
  horizontal autoscaling. Revisit Kubernetes or managed databases if scale,
  replication or compliance requirements change.

## Prerequisites

- One VPS with a static public IP (placeholder: 4 vCPU / 8 GB RAM for staging;
  size production only after load data exists), Ubuntu LTS or equivalent.
- Docker 24+, Compose v2, nginx, `certbot`, `curl`, `jq`, SSH key-only access
  with a non-root deploy user and firewall allowing only 80/443/22.
- DNS zone you control, GitHub repository with Actions enabled, GHCR package
  permissions, and secret storage populated per [ENV.md](ENV.md).
- A named reviewer for production deploys and a named legal/KYC approver.
  Neither exists yet.

## Domain, DNS and TLS

| Host | Purpose | Target |
|---|---|---|
| `app.<domain>` | Web SPA + landing page | nginx static root / CDN fallback |
| `api.<domain>` | REST `/v1/*` | nginx → `api-gateway:8080` |
| `ws.<domain>` | `/ws` upgrade | nginx → gateway/realtime upstream |
| `admin.<domain>` | Admin dashboard | nginx, VPN/IP allowlist only |
| `cdn.<domain>` | OTA bundles and APK | object storage/CDN |

1. Create A/AAAA records pointing to the VPS (or CNAMEs to the CDN where used).
2. Issue Let's Encrypt certificates with certbot for the public hosts; never
   copy private keys into the repository or images.
3. Redirect HTTP to HTTPS, enable HSTS on public hosts, and set
   `CORS_ORIGIN` to the exact `https://app.<domain>` /
   `https://admin.<domain>` origins.
4. Restrict `admin.<domain>` to an office/VPN IP range. It must not be
   reachable from the public internet.
5. Keep Postgres, Redis and service ports on a private Docker network; only
   the nginx host ports are public.

## First deploy

1. **Provision:** create the VPS, deploy user, SSH key, firewall and OS patches.
2. **Prepare host:** install Docker/Compose/nginx/certbot; create
   `/srv/gp/<environment>` for compose files, env files and volumes; set env
   file permissions to `600`.
3. **Configure secrets:** copy the required variables from
   [ENV.md](ENV.md) into the host env file and GitHub environment secrets.
   Use fresh random values for every secret; no dev defaults.
4. **DNS/TLS:** add records and certificates as above.
5. **Registry:** authenticate the host to GHCR with a read-only token stored
   as a secret; never commit the token.
6. **CI gate:** confirm lint, typecheck, tests, migration check, Dockerfile
   check and integration check are green on the release commit.
7. **Build/push:** the deploy workflow builds images tagged with the git SHA
   and release tag and pushes them to GHCR.
8. **Migrate first:** run the migration job/step **before** new app containers
   start. The stack does not migrate on startup; skipping this step leaves
   services crash-looping with missing-relation errors.
9. **Roll out:** on the VPS, `docker compose -f infra/docker-compose.stack.yml
   pull` then `up -d --remove-orphans`, with the release image tags pinned by
   the workflow.
10. **Verify:** run the health and smoke checks below; if any fail, follow
    [Rollback](#rollback) immediately.
11. **Record:** add the release id, image tags, migration set and result to
    [RELEASE.md](RELEASE.md).

## Environment setup

- Separate env files per environment; the deploy workflow selects one and
  never copies production values into a PR build.
- `VITE_*` values are fixed at **build time**. Rebuild the SPA and OTA bundle
  when `VITE_API_URL` or `VITE_REALTIME_URL` changes.
- `VITE_REALTIME_URL` should be the gateway origin with
  `VITE_REALTIME_PATH=/ws`; do not point the browser directly at the internal
  realtime service port.
- Each service gets a least-privilege Postgres user for its own schema.
- Provider keys stay empty in demo/staging unless a sandbox integration is
  explicitly approved; production keys require legal/compliance signoff.

## Migration ordering

1. Migrations are timestamp-prefixed and backward compatible: add nullable or
   defaulted columns first, use them in a later release, remove old columns in
   a later major release.
2. Run one service's migrations at a time, in dependency order
   (`auth → wallet → game → history → payment → ...`), and record which ones
   were applied in the release history.
3. Never run a destructive `down` migration against production. A rollback
   redeploys the previous image; forward-fix schema changes instead.
4. Verify with `bash scripts/migrate-check.sh` before rollout and query the
   migration table after the job completes.
5. If a migration fails, stop the rollout, leave the previous images running,
   and triage before retrying. Do not hand-edit production rows.

## Health checks and smoke tests

Every service exposes `GET /health` (process alive) and `GET /ready`
(datastore reachability); Prometheus scrapes `/metrics`.

```bash
# Container status: all services should reach "healthy"
docker compose -f infra/docker-compose.stack.yml ps

# Gateway readiness
curl -fsS https://api.<domain>/health
curl -fsS https://api.<domain>/ready

# Realtime upgrade host responds; browser socket uses the same token as REST
curl -fsS https://ws.<domain>/ws

# Automated browser coverage runs in CI with `pnpm exec playwright test`. It is
# demo-mode only: every API response is stubbed and no money-moving request is
# allowed. The live staging smoke below remains manual.
# Use a test account created for staging; never paste a real credential into a
# shell command or ticket. Checklist: login, balance read, socket connect,
# admin role denial, no payment/provider call in demo mode.
```

Also confirm: migrations applied, one login succeeds, balance reads, a socket
connects, admin host rejects a player token, and no payment/provider call fires
in demo mode. Watch error rate, p95 latency and Postgres/Redis memory for at
least one observation window before declaring the deploy successful.

## Rollback

1. Trigger criteria are in [RELEASE.md](RELEASE.md) (failed health check,
   elevated errors, ledger discrepancy, RBAC failure).
2. Pin the last known-good image tags from the deployment history and redeploy
   them: `docker compose ... pull && docker compose ... up -d`.
3. Do **not** roll back migrations automatically; schemas are backward
   compatible. Fix forward unless an approved recovery plan says otherwise.
4. For a bad OTA bundle, deactivate it in admin; clients auto-rollback when
   `notifyAppReady()` is not called. For a bad APK, publish the previous signed
   build with a higher version code.
5. Re-run health and smoke checks, then record the rollback and its cause.
   Data recovery pointers are in [BACKUP_RESTORE.md](BACKUP_RESTORE.md).

## Monitoring and logs

- Prometheus scrapes services and node exporter; Grafana dashboards cover
  request rate, p95/p99, error rate, active sockets, bets/sec, wallet tx/sec,
  Postgres and Redis health.
- **Staged rules, no delivery yet:** service down > 1 min, error rate > 2% for
  5 min, WebSocket tick p95 > 300 ms, missing round leader > 10 s, Postgres disk
  > 80%, Redis memory > 80%. These do not page anyone until an Alertmanager
  route and receiver are configured; `scripts/deploy-readiness.sh` fails while
  they are absent.
- Container stdout is JSON; on the host use
  `docker compose -f infra/docker-compose.stack.yml logs --since 15m <service>`.
  Long-term logs should go to a private Loki/ELK endpoint; none is configured
  yet. Correlation ids must appear in both logs and error reports.

## Manual provider/cloud steps still required

None of the following is configured in this repository:

- Buy/provision the VPS and static IP; harden SSH and firewall.
- Register the domain, create DNS records, issue/renew TLS certificates.
- Create the S3-compatible bucket and CDN; configure lifecycle/versioning.
- Create GitHub environments, reviewers, branch protection and deploy secrets.
- Create a GHCR read-only deploy token and store it as a secret.
- Supply provider sandbox keys (and only later, after signoff, live keys),
  signing keystore, notification/email credentials and error-tracker DSN.
- Obtain legal/KYC/AML, responsible-gambling, fund-segregation and RNG
  certification signoff before any real-money operation.
- Nominate on-call/escalation contacts in [RUNBOOK.md](RUNBOOK.md).

Until these are complete, the deployment status remains **NOT DEPLOYED**.

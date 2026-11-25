Deployment
Part of the OpenCode build docs. Read 00_MASTER_INSTRUCTIONS.md first. Everything needed to run the platform locally, on staging, and in production, plus CI/CD, security, monitoring, backups, and APK distribution.

> Current state: the runnable local stack is `infra/docker-compose.stack.yml`
> (21 services plus Postgres and Redis). Production deployment is generated as
> `infra/docker-compose.prod.yml` and driven by `.github/workflows/deploy.yml`;
> OTA and Android releases use `ota.yml` and `android.yml`. These workflows are
> inert until their secrets are configured. The Kubernetes manifests listed
> under Deliverables are still a target design, not present in the repository.
1. Environments
| Env | Purpose | Where | Data |
|---|---|---|---|
| local | Development | Developer machine, docker compose | Seed data, mock payment providers |
| staging | Pre-release testing | 1 VPS or small cluster | Sandbox payment providers, test APK |
| production | Live | VPS cluster or Kubernetes | Live providers, signed release APK |
Each environment has its own database, Redis, secrets, domain, and APK build flavor.
2. Infrastructure Requirements
Minimum production (single region)
| Component | Spec | Count |
|---|---|---|
| App servers (services + gateways) | 4 vCPU, 8 GB RAM | 2 |
| Realtime gateway nodes | 4 vCPU, 8 GB RAM | 2 (scale horizontally) |
| PostgreSQL 16 | 4 vCPU, 16 GB RAM, SSD | 1 primary + 1 streaming replica |
| Redis 7 | 2 vCPU, 4 GB RAM | 1 primary + 1 replica (Sentinel) |
| Load balancer / reverse proxy | Nginx or Traefik | 1 (or managed LB) |
| Object storage + CDN | S3-compatible (S3 / R2 / Spaces) | OTA bundles, APK file |
Domains
| Domain | Points to | Use |
|---|---|---|
| api.<domain> | Load balancer → api-gateway | REST |
| ws.<domain> | Load balancer → realtime | WebSocket |
| app.<domain> | CDN | SPA assets (fallback) and APK download page |
| cdn.<domain> | CDN → object storage | OTA bundles |
| admin.<domain> | Internal only (VPN / IP allowlist) | Admin dashboard |
DNS via Cloudflare or similar. TLS certificates via Let's Encrypt (certbot or Traefik ACME) or the CDN.
3. Containers
Every service and app has a multi-stage Dockerfile:
FROM node:20-alpine AS build
WORKDIR /app
COPY pnpm-lock.yaml package.json pnpm-workspace.yaml ./
COPY packages ./packages
COPY services/<name> ./services/<name>
RUN corepack enable && pnpm install --frozen-lockfile --filter <name>...
RUN pnpm --filter <name> build

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app ./
USER node
EXPOSE <port>
HEALTHCHECK CMD wget -qO- http://localhost:<port>/health || exit 1
CMD ["node", "services/<name>/dist/index.js"]
Images tagged registry/<name>:<git-sha> and :latest
Pushed to GitHub Container Registry (ghcr.io) or Docker Hub
apps/web and apps/admin built as static files (Nginx image or uploaded to CDN)
4. Local Deployment
infra/docker-compose.yml:
postgres:16 with volume, init script creating one schema per service
redis:7 with AOF
minio (local S3 for OTA bundles)
all 11 services with depends_on + healthchecks
web (Vite dev server) and admin
mock-crypto-provider and mock-fiat-provider for webhook testing
Commands:
cp .env.example .env
pnpm install
pnpm dev            # starts Postgres/Redis and all services in dev mode
pnpm migrate        # applies every service migration (run once after infra is up)
pnpm seed           # applies migrations, then verifies games/vip_tiers/platform_config;
                    # the superadmin is seeded by admin-risk at startup from SEED_ADMIN_*
Android emulator reaches the backend at http://10.0.2.2:8080.
5. Production Deployment Options
Option A — Docker Compose on VPS (simpler)
infra/docker-compose.prod.yml with deploy.replicas, restart policies, resource limits
Postgres and Redis on separate servers (or managed)
Deploy by SSH from CI: docker compose pull && docker compose up -d --remove-orphans
Option B — Kubernetes (scalable)
infra/k8s/ containing per service:
Deployment (replicas, resources, liveness /health, readiness /ready)
Service (ClusterIP)
HorizontalPodAutoscaler for api-gateway and realtime (CPU 70%)
ConfigMap (non-secret env) and Secret (secrets)
Ingress (Nginx ingress + cert-manager) for api/ws hosts
PodDisruptionBudget for realtime and game
Helm chart or Kustomize overlays for staging/production
Replica rules
| Service | Replicas | Notes |
|---|---|---|
| api-gateway | 2+ | Stateless, autoscale |
| realtime | 2+ | Socket.io Redis adapter; WebSocket-only transport (no sticky sessions needed) |
| game | 2 | Only one runs rounds (Redis lock lock:round-leader, TTL 5s, renewed every 2s); others handle bet requests |
| wallet | 2 | Correctness guaranteed by DB row locks |
| payment | 2 | Webhook dedupe by event_id |
| others | 1–2 | Stateless |
6. Reverse Proxy (Nginx)
map $http_upgrade $connection_upgrade { default upgrade; '' close; }

upstream api_gateway { server api-gateway:8080; }
upstream realtime    { server realtime:3004; }

server {
  listen 443 ssl http2;
  server_name api.<domain>;
  ssl_certificate     /etc/letsencrypt/live/<domain>/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/<domain>/privkey.pem;
  client_max_body_size 2m;
  gzip on;
  location / {
    proxy_pass http://api_gateway;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto https;
  }
}

server {
  listen 443 ssl http2;
  server_name ws.<domain>;
  ssl_certificate     /etc/letsencrypt/live/<domain>/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/<domain>/privkey.pem;
  location /ws {
    proxy_pass http://realtime;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
  }
}

server { listen 80; return 301 https://$host$request_uri; }
Admin host: separate server block with allow <office/VPN IP>; deny all;.
7. Environment Variables
Document every variable in docs/ENV.md. Minimum set:
| Variable | Used by | Example |
|---|---|---|
| NODE_ENV | all | production |
| PORT | all | 3002 |
| DATABASE_URL | all with tables | postgres://wallet_user:***@pgbouncer:6432/platform?options=-csearch_path=wallet |
| REDIS_URL | all | redis://:***@redis:6379 |
| SERVICE_TOKEN | all | long random string |
| JWT_ACCESS_SECRET / JWT_REFRESH_SECRET | auth, gateway, realtime | random 64 bytes |
| ADMIN_JWT_SECRET | admin-risk, gateway | random 64 bytes |
| CORS_ORIGIN | gateway | https://localhost,https://app.<domain> |
| AUTH_URL, WALLET_URL, GAME_URL, ... | callers | http://wallet:3002 |
| CRYPTO_PROVIDER_API_KEY / _WEBHOOK_SECRET | payment | from provider |
| FIAT_PROVIDER_API_KEY / _WEBHOOK_SECRET | payment | from provider |
| DEPOSIT_CONFIRMATIONS | payment | 3 |
| OTA_S3_ENDPOINT, OTA_S3_BUCKET, OTA_S3_ACCESS_KEY_ID, OTA_S3_SECRET_ACCESS_KEY, OTA_S3_REGION | ota:publish | bundle storage (SigV4; R2/S3-compatible) |
| OTA_BUNDLE_DIR | ota:publish | local bundle directory instead of object storage |
| OTA_SERVICE_TOKEN | ota:publish | transient internal token; never commit it |
| CDN_BASE_URL | ota | https://cdn.<domain> |
| VITE_API_URL, VITE_REALTIME_URL, VITE_REALTIME_PATH | web (build time) | https://api.<domain>, wss://ws.<domain>, /ws |
Rules: secrets never in git; production secrets in CI secrets + server env files (chmod 600) or Kubernetes Secrets / a secrets manager. Each service gets its own DB user with access only to its schema.
8. Database Operations
Connection pooling: PgBouncer in transaction mode in front of Postgres
Migrations: each service runs node-pg-migrate up as a pre-start step (or Kubernetes Job) before new pods start. Migrations must be backward compatible (add columns first, remove in a later release)
Replica: streaming replica for History and Admin read queries
Backups:
Nightly pg_dump per schema to object storage, 30-day retention
Continuous WAL archiving (pgBackRest or WAL-G) for point-in-time recovery
Monthly restore drill into staging; document in docs/RUNBOOK.md
Redis: AOF everysec, password, maxmemory-policy noeviction for streams; Sentinel for failover. Redis holds only live/temporary state — Postgres is the source of truth
9. CI/CD (GitHub Actions)
ci.yml — on every push / PR
pnpm install --frozen-lockfile
pnpm -r lint && pnpm -r typecheck && pnpm -r test
Spin up Postgres + Redis services, run integration tests
Build Docker images (no push on PRs)
deploy.yml — on push to main (staging) and tag v* (production)
Preflight skips the workflow unless DEPLOY_HOST, DEPLOY_USER, DEPLOY_SSH_KEY,
DEPLOY_PATH and DATABASE_URL are configured as secrets
Build and push one image per service, tagged with the git SHA
Run `pnpm migrate` against the target database
SSH deploy: `docker compose --env-file .env -f infra/docker-compose.prod.yml pull && up -d`
Smoke test: no unhealthy containers and `/v1/health` on api-gateway
Auto-rollback to the previously recorded image tag if smoke test fails
ota.yml — on tag web-v*
Build apps/web with production env
`pnpm ota:publish` zips dist, computes SHA-256, uploads to S3/R2 or a mounted
directory and registers the bundle inactive; pass `--activate` only after QA.
It reads `OTA_URL`, a transient `OTA_SERVICE_TOKEN`, and OTA_S3_* credentials
from the environment. Never place the token in the repo or in the bundle manifest.
android.yml — on tag apk-v*
Build web with HTTPS `VITE_API_URL`, `pnpm --filter @gp/mobile apk:release`
Decode the release keystore from `ANDROID_KEYSTORE_BASE64`, sign the APK with
apksigner, verify it and upload the signed artifact. No keystore is committed.
Required GitHub secrets/variables (none are needed for CI or local development):

| Name | Used by | Purpose |
|---|---|---|
| DEPLOY_HOST, DEPLOY_USER, DEPLOY_SSH_KEY, DEPLOY_PATH | deploy.yml | SSH target and checkout directory |
| DATABASE_URL | deploy.yml | migration connection; same DB the stack uses |
| OTA_URL, OTA_SERVICE_TOKEN, OTA_S3_* | ota.yml | OTA registration and bundle upload |
| OTA_BUNDLE_DIR, OTA_S3_REGION | ota.yml | optional local upload target / S3 region |
| ANDROID_KEYSTORE_BASE64, ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS, ANDROID_KEY_PASSWORD, VITE_API_URL | android.yml | signed release build |
10. Zero-Downtime & Rollback
Rolling updates: maxUnavailable: 0, maxSurge: 1
Realtime gateway: on SIGTERM stop accepting new sockets, emit server:reconnect, drain for 30s; clients reconnect to another node
Game service: leader releases lock:round-leader only after the current round settles; new leader picks up from round:current:{game}
Rollback: redeploy the previous image tag; migrations are backward compatible so no DB rollback needed
OTA rollback: deactivate the bad bundle in admin; clients auto-rollback if notifyAppReady() is not called
11. Security Hardening
TLS everywhere; HSTS on public hosts
Firewall: only 80/443 public; Postgres, Redis, service ports private network only
SSH key-only, no root login, fail2ban
Gateway: helmet headers, strict CORS, rate limits per IP and user
Webhooks: signature verification, provider IP allowlist where available, dedupe
Admin: separate host, VPN/IP allowlist, TOTP, audit log
Secrets rotation procedure (JWT, service token, provider keys) documented in docs/RUNBOOK.md
Container images: non-root user, npm audit / Trivy scan in CI
Database: per-service users, least privilege, encrypted backups
12. Monitoring & Logging
| Area | Tool | What |
|---|---|---|
| Metrics | Prometheus (/metrics per service) | request rate, latency p95/p99, error rate, active sockets, bets/sec, round duration, wallet tx/sec |
| Dashboards | Grafana (JSON in infra/grafana/) | per-service + business overview |
| Logs | pino JSON → Loki or ELK | request ID correlated across services |
| Uptime | Uptime Kuma / external pinger | /health of gateway and realtime |
| Errors | Sentry (backend + web + Capacitor) | exceptions with release tags |
Alerts
Any service down > 1 min
Error rate > 2% for 5 min
WebSocket tick latency p95 > 300 ms
Round runner leader missing > 10s
Wallet transaction failures spike
Pending withdrawals above threshold
Postgres replication lag > 30s, disk > 80%
Redis memory > 80%
13. APK Distribution & Updates
- Release APK uploaded to `https://app.<domain>/download/app-<version>.apk` with SHA-256 shown on the download page
AAB kept for store distribution if needed
Native version bumps only when wrapper/plugins change; all UI/game changes ship via OTA
OTA endpoint enforces min_native_version so old APKs are told to update the APK when required
14. Deployment Runbook (write to docs/RUNBOOK.md)
First-time server setup (Docker, firewall, users, certbot)
Provision Postgres, Redis, object storage, DNS
Create secrets and env files
Run migrations + seed (games, VIP tiers, platform_config, first superadmin)
Deploy services, verify health
Deploy the landing page to the CDN (with assetlinks.json), admin to the internal host
Publish first OTA bundle
Build and publish release APK
Smoke test end-to-end on a real device
Incident procedures: service down, DB failover, Redis failover, bad OTA bundle, secret leak
Deliverables
infra/docker-compose.yml, infra/docker-compose.prod.yml
infra/k8s/ (or Helm chart)
infra/nginx/ configs
.github/workflows/ci.yml, deploy.yml, ota.yml, android.yml
infra/grafana/ dashboards, Prometheus alert rules
docs/ENV.md, docs/RUNBOOK.md, docs/RELEASE.md

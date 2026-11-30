# Environment strategy

Status: design and operating contract. No production environment is configured
or deployed. Values below are placeholders; `.env` files and secret stores are
populated by a human with the appropriate authority.

## Environments

| Environment | Purpose | Where | Data | Providers |
|---|---|---|---|---|
| `local` | Development on a developer machine | Docker Compose + Vite dev servers | Seed data only | Mock crypto/fiat adapters, no real credentials |
| `test` | Automated CI and browser/load checks | Ephemeral containers | Throwaway Postgres/Redis per run | Stubs only; no provider calls |
| `staging` | Pre-release validation | One small VPS or isolated host | Synthetic accounts and ledger entries | Sandbox keys only, demo/social configuration |
| `production` | Reserved, **not launched** | Planned single VPS (see [DEPLOYMENT.md](DEPLOYMENT.md)) | Must never be seeded, reset or overwritten casually | No live provider keys until legal/compliance signoff |

Every environment gets its own database, Redis instance, secrets, domain and
build flavour. Never reuse a secret or database name across environments.

## Variable naming

- `SCREAMING_SNAKE_CASE` only; no spaces, no inline comments after values.
- `NODE_ENV` is `development`, `test`, `staging` or `production` as appropriate.
- Service-to-service call: `<SERVICE>_URL` (for example `WALLET_URL`), internal
  network origin only. Ports are documented in `.env.example` and
  `services/*/src/env.ts`, which remain the authoritative catalogue.
- Secrets: `*_SECRET`, `*_TOKEN`, `*_KEY`, `*_PASSWORD`, `*_WEBHOOK_SECRET`.
- Build-time public client settings: `VITE_*`. A `VITE_` value is embedded in
  the bundle and is readable by anyone; **never** put a secret in `VITE_*`.
- Provider settings use a provider prefix (`CRYPTO_`, `FIAT_`, `S3_`, `OTA_`).
- Unknown variables are ignored by services, but a missing **required**
  variable makes the service refuse to bind. Do not "default" production
  secrets in code.

## Configuration sources

| Source | Contains | Never contains |
|---|---|---|
| `.env.example` | Names, shapes and development-only samples | Real secrets |
| `.env` (gitignored, `chmod 600`) | Local secrets and overrides | Production values on a developer laptop |
| GitHub Actions secrets / environments | CI and deploy secrets | Plaintext values in logs or workflow files |
| Server env file (gitignored, `chmod 600`) | Staging/production runtime values | Values committed to git or pasted in tickets |
| `VITE_*` at build time | Public gateway/realtime origins and app version | Secrets, private keys, provider credentials |

Each service validates its environment at startup via its own zod schema in
`services/<name>/src/env.ts`. Keep `.env.example` in sync with those schemas;
do not invent aliases that nothing reads.

## Core variable groups (placeholders only)

| Group | Variables | Notes |
|---|---|---|
| Core | `NODE_ENV`, `PORT`, `DOMAIN`, `CORS_ORIGIN`, `TRUSTED_PROXY_IPS` | CORS is an exact origin list, never `*` in staging/production; only the nginx peer is trusted to resolve forwarded client IPs |
| Datastores | `DATABASE_URL`, `GP_DB_ADMIN_URL`, `REDIS_URL`, `POSTGRES_PASSWORD` | Services use in-network names; host-side backup/restore uses the explicit loopback admin URL |
| Internal auth | `SERVICE_TOKEN`, `WALLET_SERVICE_TOKEN`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `ADMIN_JWT_SECRET`, `OTP_HASH_KEY` | Independent random values per environment; separate admin JWT secret |
| Service URLs | `AUTH_URL`, `WALLET_URL`, `GAME_URL`, `REALTIME_URL`, `HISTORY_URL`, `PAYMENT_URL`, `VIP_URL`, `REFERRAL_URL`, `OTA_URL`, `ADMIN_RISK_URL`, `RESPONSIBLE_GAMING_URL`, `REWARDS_URL`, `TOURNAMENTS_URL`, `PROMOTIONS_URL`, `API_GATEWAY_URL` | Internal DNS or container names, not browser-facing hosts |
| Payment | `CRYPTO_PROVIDER_API_KEY`, `CRYPTO_WEBHOOK_SECRET`, `CRYPTO_PROVIDER_BASE_URL`, `FIAT_PROVIDER_API_KEY`, `FIAT_WEBHOOK_SECRET`, `FIAT_PROVIDER_BASE_URL`, `PAYOUT_API_URL`, `PAYOUT_API_TOKEN` | Empty in demo builds; real keys only after signoff |
| Object storage / OTA | `S3_ENDPOINT`, `S3_BUCKET`, `S3_KEY`, `S3_SECRET`, `CDN_BASE_URL`, `OTA_INTERNAL_URL`, `OTA_SERVICE_TOKEN`, `OTA_MIN_NATIVE_VERSION` | S3-compatible storage; checksums required for every bundle |
| Web build-time | `VITE_API_URL`, `VITE_REALTIME_URL`, `VITE_REALTIME_PATH`, `VITE_GATEWAY_INDEX_URL`, `VITE_APP_VERSION` | Public origins only; the index URL is a public pointer used only for demo gateway discovery, never for secrets. It is the single discovery path; a Gateway URL saved in Settings overrides it. |
| Backups | `BACKUP_ENCRYPTION_PASSPHRASE`, `BACKUP_S3_BUCKET`, `GP_BACKUP_DIR` | The passphrase encrypts/decrypts custom-format `pg_dump` archives; never store it beside the backups |
| Admin seed | `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` | Development seed only; rotate before any non-local use |

## Secret handling and rotation

1. Generate secrets outside the repository, for example
   `openssl rand -base64 48`. Never reuse a dev value in staging/production.
2. Store them in the environment's secret manager or GitHub environment
   secrets. Restrict read access to the deploy role; audit access.
3. Inject at runtime. Do not bake secrets into images, OTA bundles, APKs,
   Docker layers, logs, error trackers or CI artefacts.
4. Rotate on a fixed schedule (placeholder: every 90 days for JWT/service
   secrets, immediately on suspected exposure or staff change) and on demand:
   generate a new value, update the secret store, redeploy, verify health, then
   revoke the old value. Record the rotation in [RELEASE.md](RELEASE.md).
5. Rotating `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` invalidates current
   sessions; announce a maintenance window. Rotating `SERVICE_TOKEN` requires
   all services to be restarted together to avoid split-brain auth.
6. If a secret is committed, treat it as burned: revoke first, rotate second,
   then clean history. Gitleaks in CI is a compensating control; push
   protection is not active on this repository plan (see the root README).

## API and realtime endpoint configuration

- Browser REST origin: `VITE_API_URL` → `https://api.<domain>` (gateway).
- Browser socket origin: `VITE_REALTIME_URL` → the **gateway** origin
  `https://api.<domain>` (or the dedicated `wss://ws.<domain>` host when nginx
  terminates TLS for `/ws`), with `VITE_REALTIME_PATH=/ws`.
- The socket uses the same access token as REST and the WebSocket-only
  transport. TLS is mandatory in staging/production; mixed content is blocked.
- All `/v1/*` calls go through the gateway. Internal service URLs must not be
  exposed to the browser.
- CORS lists exact app/admin origins and never includes a wildcard.

## Validation

Before any deployment, from the repository root:

```bash
pnpm -r lint
pnpm -r typecheck
pnpm -r test
bash scripts/service-url-check.sh
bash scripts/migrate-check.sh
docker compose -f infra/docker-compose.stack.yml config --quiet
pnpm --filter @gp/web build
```

Individual services also validate their own environment at boot and refuse to
start on a missing or malformed value; check service logs for the zod error
rather than adding fallbacks for production secrets.

## Production-safe error handling

- Return the canonical envelope
  `{ "error": { "code": "CODE", "message": "..." } }` with safe, generic text.
- Never return stack traces, SQL text, environment values, provider responses
  or internal hostnames to clients. Use a request/correlation id instead.
- Log detailed errors only server-side with redaction of token, password,
  webhook-secret and payment fields; ship logs to the private log store.
- Map `401` to silent refresh then logout, `403` to a generic denial, `429` to
  the provided retry interval, and `5xx` to a retryable message. Preserve the
  exact codes from `docs/specs/02_API.md`.
- Keep source maps private; do not enable debug endpoints or verbose framework
  errors in `production`.

No value in this document is a credential. Populate real secrets only through
the approved secret store for the target environment.

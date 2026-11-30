# Canonical environment names

Source of truth is the code that parses the environment: `packages/config/src/index.ts`
(`baseEnvSchema`), `services/api-gateway/src/env.ts`, `services/admin-risk/src/env.ts`,
`services/payment/src/env.ts` and `scripts/validate-env.mjs`. Use these names
verbatim. This file lists names only; no values belong in the repository.

## Gateway (`services/api-gateway/src/env.ts` + `baseEnvSchema`)

- Base: `NODE_ENV`, `PORT`, `DATABASE_URL`, `REDIS_URL`, `SERVICE_TOKEN`,
  `WALLET_SERVICE_TOKEN`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`,
  `ADMIN_JWT_SECRET`, `CORS_ORIGIN`, `LOG_LEVEL`.
- Peer URLs: `AUTH_URL`, `WALLET_URL`, `GAME_URL`, `HISTORY_URL`, `PAYMENT_URL`,
  `ADMIN_RISK_URL`, `REALTIME_URL`, `VIP_URL`, `REFERRAL_URL`, `OTA_URL`,
  `REWARDS_URL`, `TOURNAMENTS_URL`, `PROMOTIONS_URL`, `RESPONSIBLE_GAMING_URL`,
  `CDN_BASE_URL`.
- Gateway-only: `REALTIME_SOCKET_PATH`, `TRUSTED_PROXY_IPS`,
  `RATE_LIMIT_MAX_REQUESTS`, `RATE_LIMIT_WINDOW_MS`,
  `MONEY_RATE_LIMIT_MAX_REQUESTS`, `GAMEPLAY_RATE_LIMIT_MAX_REQUESTS`,
  `GAMEPLAY_RATE_LIMIT_WINDOW_MS`, `ADMIN_RATE_LIMIT_MAX_REQUESTS`,
  `ADMIN_RATE_LIMIT_WINDOW_MS`, `PUBLIC_RATE_LIMIT_MAX_REQUESTS`,
  `PUBLIC_RATE_LIMIT_WINDOW_MS`.
- `VITE_API_URL` and `VITE_REALTIME_URL` are build-time SPA values;
  `VITE_REALTIME_PATH` is the public socket path (`/ws`). There is no
  `VITE_WS_URL` in the code.

## Admin (`services/admin-risk/src/env.ts`)

- Required/schema-validated: `NODE_ENV`, `PORT`, `DATABASE_URL`, `REDIS_URL`,
  `SERVICE_TOKEN`, `ADMIN_JWT_SECRET`.
- Optional with validation when present: `ADMIN_JWT_TTL_MS`, `TRUSTED_PROXY_IPS`,
  `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `AUTH_URL`, `WALLET_URL`,
  `GAME_URL`, `PAYMENT_URL`, `OTA_URL`, `SUPPORT_URL`, `LOG_LEVEL`.
- `ADMIN_URL` is validated by `scripts/validate-env.mjs` as a public HTTPS URL;
  network isolation of the admin host is nginx configuration, not an app flag.

## Payment (`services/payment/src/env.ts`)

- Required/schema-validated: `DATABASE_URL`, `REDIS_URL`, `SERVICE_TOKEN`.
- Optional with validation when present: `CRYPTO_CONFIRMATIONS`,
  `WITHDRAW_REVIEW_THRESHOLD`, `CRYPTO_WEBHOOK_SECRET`, `FIAT_WEBHOOK_SECRET`,
  `WALLET_URL`, `PAYOUT_API_URL`, `PAYOUT_API_TOKEN`,
  `RESPONSIBLE_GAMING_URL`, `CORS_ORIGIN`, `LOG_LEVEL`, `NODE_ENV`, `PORT`,
  `RATELIMIT_MAX_REQUESTS`, `RATELIMIT_WINDOW_MS`.
- `RESPONSIBLE_GAMING_URL` is required by the schema outside development/test.
- `CRYPTO_PROVIDER_API_KEY` and `FIAT_PROVIDER_API_KEY` are accepted by the
  payment schema because `09_DEPLOYMENT.md` and `scripts/validate-env.mjs`
  require them at deploy time. The current service
  does not use them for webhook verification; `CRYPTO_WEBHOOK_SECRET` and
  `FIAT_WEBHOOK_SECRET` are the names used in code. No provider call is added by
  this alignment.
- `DEPOSIT_CONFIRMATIONS` from the deployment spec is not a code name; the
  canonical confirmation setting is `CRYPTO_CONFIRMATIONS`.

## Deploy-only names (not service env)

`GP_IMAGE_REGISTRY`, `GP_IMAGE_TAG`, `GP_RELEASE_ID`, `GP_APP_DIR`,
`GP_ENVIRONMENT`, `GP_REGISTRY_USER`, `GP_REGISTRY_TOKEN`, `GP_SSH_KNOWN_HOSTS`
plus the optional pin path `GP_SSH_KNOWN_HOSTS_FILE` and the admin profile
toggle `GP_ADMIN_UI_ENABLED` (`1` selects `--profile admin-ui`). See
`scripts/deploy.sh`; no new secret name was introduced for this tranche.

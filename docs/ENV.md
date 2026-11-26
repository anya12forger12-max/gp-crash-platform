# Environment configuration

This file explains where values come from. `.env.example` is the canonical
local template; `infra/k8s/secret-keys.txt` is the generated list of keys the
Kubernetes runtime Secret must contain. No real secret is stored in git.

## Local development

Copy `.env.example` to `.env` and run `pnpm install`. The local stack
(`infra/docker-compose.yml`, `infra/docker-compose.stack.yml`) starts its own
Postgres and Redis, so `DATABASE_URL` points at `localhost:5432` and
`POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` configure that local
database. `VITE_API_URL` and `VITE_REALTIME_URL` point at the local gateway.

## Production Compose

`infra/docker-compose.prod.yml` is generated. Set:

- `IMAGE_TAG`: the git SHA CI pushed. There is no `:latest` alias.
- `DATABASE_URL`: the single **base** DSN (no query string) for the managed
  database. CI uses it for `pnpm migrate`; each service appends
  `?options=-csearch_path=<schema>` at runtime. Keep this value identical in
  CI and on the host.
- `POSTGRES_*`: only for the local dev stack and the opt-in `local-db` profile.
  A normal production `up` does not start the bundled Postgres.
- `REDIS_URL`: the managed Redis endpoint reachable from the Compose network.
- Required secrets listed in `.env.example` (JWT/session/provider/webhook
  secrets). Empty webhook secrets are rejected before the stack starts.

Validate the file without starting containers:

```bash
node scripts/deploy-readiness-check.mjs
bash scripts/stack-check.sh
```

## Kubernetes

Values are rendered into placeholders by `scripts/k8s-render.sh`. Runtime
secrets live **outside git** in namespace `gp`:

- `gp-runtime`: every key in `infra/k8s/secret-keys.txt`, including one
  `<SERVICE>_DATABASE_URL` per DB-backed service. Derive each one from the same
  `DATABASE_URL` base used for migrations, adding that service's `search_path`.
- `ghcr-creds`: image pull secret for private GHCR images.

Create both with `-n gp`. Validate with `bash scripts/k8s-check.sh`.

## Build-time frontend values

`VITE_API_URL` is baked into the web bundle at build time. Both OTA publishing
and the signed APK require an **HTTPS** value; a missing value makes clients
call a relative API path and open a socket to `localhost:8080`.
`VITE_REALTIME_URL` / `VITE_REALTIME_PATH` may override the socket endpoint;
the documented default is `wss://ws.<domain>` with path `/ws`.

`APK_DOWNLOAD_URL` is a runtime value for the OTA service. It must be HTTPS;
an empty value leaves blocked native clients without an upgrade link.

## Secret handling

Never print tokens, put them in `.env.example`, commit them, or write them into
a bundle manifest. Use GitHub Secrets for CI and a secrets manager, sealed
secrets, or SOPS for long-lived cluster values.

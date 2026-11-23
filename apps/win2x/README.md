# Win2x extension

Win2x is a Laravel gaming/gambling application imported from the standalone
`Win2x` repository. It lives in the platform tree as an **optional extension**:
it is PHP, so it is not a pnpm workspace package and it does not join the
TypeScript service stack. `apps/win2x/docker-compose.yml` runs it alongside its
own MySQL database.

The source of truth for upstream changes is the `gaming/win2x` branch of this
repository, which is refreshed automatically from the standalone Win2x repo.
Platform-specific files added here (`Dockerfile`, `docker-compose.yml`,
`.dockerignore`, `.env.example`, this README) are not overwritten by that sync.
`.env.example` is the upstream `env` template with all embedded secrets and host
addresses stripped out.

## Run it

```bash
cd apps/win2x
cp .env.example .env            # optional, for local artisan usage
docker compose up --build
```

The app is served on `http://localhost:8100` by default (`WIN2X_PORT` overrides
the host port). Database credentials default to `win2x`/`win2x`; override them
with `WIN2X_DB_*` variables.

Generate an application key before first use:

```bash
docker compose exec app php artisan key:generate
```

Import the bundled `data.sql` only if you need the original seed data.

## Notes

- `vendor/` is intentionally not committed here; the image installs it with
  Composer from `composer.lock`.
- `public/adminer.php` ships with the upstream app. It is a database admin
  endpoint: keep this extension off the public internet or protect that path at
  your reverse proxy.
- This extension is separate from the audited Game/Wallet services. Do not point
  production payment flows at it.

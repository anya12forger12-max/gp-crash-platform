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

The entrypoint waits for MySQL, imports the bundled `data.sql` schema **once**
on an empty database, and generates an application key when `WIN2X_APP_KEY` is
unset. You do not need to run migrations or import SQL manually. On subsequent
starts it detects the existing schema and leaves your data untouched.

No default administrator is seeded. The upstream `data.sql` shipped a known
bcrypt admin hash; it has been removed. Register the first account through the
normal auth flow, then promote it by setting `is_admin = 1` on its `users` row.

To pin a stable key across rebuilds, set `WIN2X_APP_KEY=base64:...` in your
environment.

## Notes

- `vendor/` is intentionally not committed here; the image installs it with
  Composer from `composer.lock`.
- This extension is separate from the audited Game/Wallet services. Do not point
  production payment flows at it.

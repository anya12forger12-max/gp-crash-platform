# End-to-end tests (Playwright)

These specs drive the real React client. They are **demo-mode only**: every
`/v1/*` response is stubbed in [`fixtures.ts`](fixtures.ts), the socket is
deliberately unreachable, tokens are obviously fake, and no test deposits,
withdraws, bets, enters a paid tournament, or contacts a payment provider.

The browser is pointed at an unreachable loopback origin for REST so a missing
stub can never silently reach a real backend. Unknown routes answer `501` with
`E2E_STUB_MISSING`.

## Required dependency

`@playwright/test` is a devDependency of `@gp/web` and is locked in
`pnpm-lock.yaml`. Install dependencies once, then install the browser binary:

```bash
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
```

The repository uses `shamefully-hoist=true`, so the CLI is then available from
the workspace root as well. The `CI` workflow installs Chromium and runs this
suite on every push and pull request; `CI=true` enables two retries and the
GitHub reporter automatically.

## Commands

Start from the repository root:

```bash
# Local dev server (started automatically by playwright.config.ts unless told not to)
pnpm exec playwright test

# A specific spec with UI
pnpm exec playwright test tests/e2e/auth.spec.ts --headed

# Against an already running local/staging web build
E2E_BASE_URL=https://app.example.test pnpm exec playwright test

# Optional: exercise the admin dashboard role gate too
E2E_ADMIN_BASE_URL=http://127.0.0.1:5174 pnpm exec playwright test tests/e2e/admin-permissions.spec.ts
```

If you manage the web server yourself, set `E2E_NO_WEBSERVER=1`. By default a
local run starts its own dev server and refuses to reuse whatever is already on
the port; set `E2E_REUSE_SERVER=1` only when you are certain that server is the
current `@gp/web` build. If port 5173 is occupied, point `E2E_BASE_URL` at a
free local port and the config will start the dev server there.

`E2E_BASE_URL` defaults to `http://127.0.0.1:5173`. `E2E_ADMIN_BASE_URL`
defaults to `http://127.0.0.1:5174`, but the admin-dashboard test is skipped
unless the variable is set explicitly.

## What is covered

| Spec                                                     | Coverage                                                                       |
| -------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [`homepage.spec.ts`](homepage.spec.ts)                   | Availability, demo game play, no money API calls                               |
| [`auth.spec.ts`](auth.spec.ts)                           | Login happy path, invalid credentials, protected redirect, shell after sign-in |
| [`lobby.spec.ts`](lobby.spec.ts)                         | Game floor and shell navigation                                                |
| [`realtime.spec.ts`](realtime.spec.ts)                   | Disconnected indicator and betting disabled without a socket                   |
| [`wallet-integrity.spec.ts`](wallet-integrity.spec.ts)   | Stub balance, transaction view, no payment or ledger writes                    |
| [`tournaments.spec.ts`](tournaments.spec.ts)             | Tournament list, filter, standings, no entry fee                               |
| [`profile.spec.ts`](profile.spec.ts)                     | Profile view and edit form without a PATCH                                     |
| [`notifications.spec.ts`](notifications.spec.ts)         | Bell/panel and full notifications page                                         |
| [`admin-permissions.spec.ts`](admin-permissions.spec.ts) | Normal-user API denial and low-privilege UI gate                               |
| [`failure-cases.spec.ts`](failure-cases.spec.ts)         | Backend 500, retry after failure, offline banner                               |
| [`mobile.spec.ts`](mobile.spec.ts)                       | Pixel 7 viewport responsiveness                                                |

## Rules for additions

- Use `getByRole` / `getByLabel` before CSS or test ids.
- Add fixtures to `fixtures.ts`, not real credentials or provider keys.
- Assert that a demo test made no money-moving request when it touches game,
  wallet or tournament surfaces.
- Never run this suite against production without an explicit, reviewed
  decision; the stubs are meant for local and staging builds.

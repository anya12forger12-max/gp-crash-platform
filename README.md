# Aviator Platform

Real-money crash game platform: 12 Fastify microservices, a React web client, a
Capacitor Android shell, and a red-team detection harness.

**Status: partial implementation — not deployable.** Several declared services
have no source code (currently: `chat`, `codenames`, `game-engine`, `gin-rummy`,
`leaderboard`, `pictionary` — only `node_modules/` present). It is **not** licensed to operate,
and it has not been through the regulatory work that real-money gaming requires.
See [Licensing and compliance](#licensing-and-compliance) — that section is not
boilerplate, and it is the reason this README does not claim the platform is
production-ready.

---

## Contents

- [What is here](#what-is-here)
- [Architecture](#architecture)
- [Getting started](#getting-started)
- [Gates](#gates)
- [Security model](#security-model)
- [Licensing and compliance](#licensing-and-compliance)
- [Store distribution](#store-distribution)
- [Repository governance](#repository-governance)
- [Known limitations](#known-limitations)

---

## What is here

### Services (12)

| Service | Port | Responsibility |
|---|---|---|
| `api-gateway` | 8080 | Single entry point: JWT verification, rate limiting, routing, `/ws` upgrade proxy |
| `auth` | 3001 | Registration, login, TOTP, password reset, device + session management |
| `wallet` | 3002 | Ledger, credits/debits, idempotency, session-bound sessions |
| `game` | 3003 | Crash engine, provably-fair seeds, bet placement and settlement |
| `payment` | 3006 | Crypto and fiat rails, webhooks, withdrawal review |
| `vip` | 3007 | Tier ladder, rakeback accrual and claim, tier history |
| `referral` | 3008 | 3-tier referral chain and commissions |
| `history` | 3005 | Bet ledger, masked leaderboards |
| `ota` | 3009 | Bundle registry gated on the native wrapper version |
| `realtime` | 3010 | Socket.io gateway, rooms, live bet feed |
| `admin-risk` | 3011 | Operator dashboard, audit log, risk rules, config |
| `promotions` | 3022 | Promotion catalogue, claims and wagering progress |

### Apps

- `apps/web` — React 18 + Vite + PixiJS crash client, Redux, Tailwind
- `apps/mobile` — Capacitor 6 Android shell (min SDK 26, cleartext disabled)
- `apps/landing` — Python/Flask APK download page with resumable transfers
- `apps/aviator-crash` — original Aviator client, kept as a protocol compatibility target
- `apps/win2x` — optional Laravel extension, Dockerized with its own MySQL database

### Imported extensions

Three standalone repositories are mirrored into branches and consumed here as
extensions rather than as independent products:

| Upstream repo | Platform location | Branch |
|---|---|---|
| `aviator-crash` | `apps/aviator-crash` | `gaming/aviator-crash` |
| `Aviator-Automated-Betika-Bot` | `tools/aviator-bot` | `gaming/betika-bot` |
| `Win2x` | `apps/win2x` | `gaming/win2x` |

The `sync-gaming-branches` workflow refreshes those branches daily and replays
platform-specific fixes. See each directory's README for how to run it.

### Tooling

- `tools/aviator-bot` — Puppeteer client for the legacy Aviator site (own npm project)
- `tools/detection` — red-team harness: synthetic traffic, evasion simulation,
  detector bake-off, real-time alerting, offline HTML reporting
- `scripts/migrate-check.sh` — applies every migration to a throwaway Postgres
- `scripts/dockerfile-check.sh` — verifies every image builds and runs its own code

---

## Architecture

```
                    ┌──────────────┐
   browser / app ──▶│ api-gateway  │──▶ auth, wallet, game, payment,
                    │  :8080       │    vip, referral, history, ota, admin-risk
                    └───┬──────┬───┘
                        │ /ws  │ HTTP (fetch proxy)
                        │      │
              ┌─────────▼──┐   │
              │  realtime  │───┘
              │   :3010    │  consumes: round.*, bet.*, wallet.updated
              └────────────┘
                        │
                   Redis Streams + Pub/Sub
                        │
        ┌───────────────┼───────────────┐
     Postgres        event bus       detection harness
   (per-service      (durable,       (offline; never
    schemas)          DLQ'd)          touches production)
```

Two deliberate properties:

- **The gateway is the only entry point.** It authenticates before anything else
  and proxies everything, including the WebSocket upgrade.
- **Realtime is a transport, not an authority.** It holds no balance, decides no
  outcome, and never computes a multiplier. A bug there can delay or misroute the
  news of a result but cannot change one.

---

## Getting started

Requires Node 20+, pnpm 9, Docker (for Postgres and Redis), Python 3.11+ for the
landing page and detection tooling.

```bash
pnpm install
```

### Run the whole platform

One stack brings up Postgres, Redis, all 21 core services **and the three
imported gaming extensions** (Aviator client, bot, Win2x):

```bash
# Every credential is required by the generated file: an unset value makes
# `docker compose config` / `up` fail instead of booting with a known password.
# Copy .env.example to .env, fill in each blank with a freshly generated value
# (`openssl rand -hex 32`), then load it into the shell:
set -a; . ./.env; set +a

bash scripts/compose-generate.sh                       # regenerate if ports moved

# The core stack does NOT migrate on startup, so this has to come first. Skipping
# it does not fail loudly: most services come up fine and only the two that touch
# an absent relation crash-loop with `relation "..." does not exist`.
DATABASE_URL="postgres://gp:${GP_DB_PASSWORD}@localhost:5432/gp?options=-csearch_path%3Dwallet" pnpm migrate

docker compose -f infra/docker-compose.stack.yml up -d --build
docker compose -f infra/docker-compose.stack.yml ps    # wait for "healthy"
```

All published ports are bound to `127.0.0.1`. Put a TLS terminating reverse proxy
(`infra/nginx/default.conf`) in front for anything beyond local development;
production also requires `NODE_ENV=production` and real secrets, checked by
`bash scripts/predeploy/secret-scan.sh`.

| Component | URL | Notes |
|---|---|---|
| API gateway (only published service API) | `http://localhost:8080` | Auth, wallet, game, realtime; internal services have no host ports |
| Web client | `http://localhost:5173` | `pnpm --filter web dev` |
| Aviator client (imported) | `http://localhost:4000` | Static SPA; nginx proxies `/api/*` and `/socket.io/*` to the gateway |
| Win2x (imported) | `http://localhost:8100` | Laravel + its own MySQL container; schema imported once on first boot |
| aviator-bot (imported) | — | Headless companion; exits if `BOT_BASE_URL` is unreachable, never restart-loops |

Core-service env is derived from each service's **own** env schema, so the file
cannot drift from what a service requires. Extension env is overridable with
`BOT_STRATEGY`, `BOT_BASE_URL`, `WIN2X_APP_KEY` and `WIN2X_DB_*`. No credential
is stored in the generated file: tokens, JWT keys, database/Redis passwords and
the Win2x app key are all required `${VAR:?}` interpolations. No seeded
superadmin is created — bootstrap an admin out of band and rotate it at first
login.

`public/adminer.php` is **not shipped in the Win2x image**. The
`WIN2X_ADMINER_ENABLED` flag is not an access control: never add an adminer.php
to a host reachable from the internet.

### Run one service, against local datastores

```bash
cp .env.example .env   # fill in GP_DB_PASSWORD / REDIS_PASSWORD; never commit it
set -a; . ./.env; set +a
docker compose -f infra/docker-compose.yml up -d   # Postgres + Redis on 127.0.0.1
```

# every service that owns a schema. Each uses its own `--schema`, so a service
# directory name is not always its schema name: `responsible-gaming` owns
# `responsible_gaming`.
for svc in auth wallet game history payment ota vip referral admin-risk \
          responsible-gaming rewards tournaments promotions; do
  (cd services/$svc && npm run migrate)
done

pnpm -r dev            # or run services individually
```

Every service validates its environment at startup and refuses to bind without
it. See `services/*/src/env.ts` for the required variables.

---

## Gates

`pnpm -r lint && pnpm -r typecheck && pnpm -r test` plus two artefact-level checks
that exist because a real class of defect was invisible to everything else.

| Gate | Catches |
|---|---|
| `pnpm -r lint` / `typecheck` | ordinary static defects |
| `pnpm -r test` | behavioural defects (426 tests) |
| `pnpm migrate:check` | migrations that do not run, or run wrongly |
| `pnpm dockerfile:check` | images that build the wrong code or expose the wrong port |
| `tools/detection evasion --max-recall-cost` | a detector weakened by a cheap adversary |
| `ci.yml` `secrets` job | committed credentials, including full git history |
| `scripts/predeploy/secret-scan.sh` | dev constants, high-entropy assignments, missing required env refs, non-loopback ports, and production with missing secrets |
| `imported-extensions.yml` `npm audit --audit-level=high` | known-vulnerable dependencies in the imported apps (advisory for the two npm apps with an outstanding upgrade backlog; blocking for Win2x) |

The last three are not ceremony. Each one exists because the failure it targets
passed every other gate:

- **5 of 9 services could not migrate at all** while lint, typecheck and 300+
  tests were green. Three separate `node-pg-migrate` API mistakes produced
  valid JavaScript and only failed on execution.
- **6 Dockerfiles built the wrong package**, and the realtime image started the
  history service. No test reads a Dockerfile.
- The build emitted `.js`/`.js.map` into source directories, which **inflated
  the test count** by running every shared-package test twice.

CI gates the `stray compiled artifacts` check as well, because that class of
pollution reaches the repository through `git add -A` unnoticed.

---

## Security model

**Authentication.** One HS256 access token, verified by the gateway with an
explicit algorithm allowlist and checked against the same secret the realtime
handshake uses. Tokens are short-lived and bound to `SHA256(ip || user-agent)`,
so a stolen token replayed from another address is rejected.

**Service-to-service.** A shared `SERVICE_TOKEN` per deployment, compared with
`crypto.timingSafeEqual`. Seven plain `===` comparisons previously leaked the
token byte-by-byte through response timing; there are now none, and the single
shared helper is the only implementation.

**Money.** Amounts cross service boundaries as strings so no float rounding can
be introduced. `checkMoney` enforces finite, strictly positive, bounded,
canonical 8dp values, and `moneySchema` routes every amount-crossing schema
through it. Wallet mutations are idempotent on a caller-supplied key.

**Integrity.** `admin-risk` maintains a tamper-evident, hash-chained audit log.
Fabricating or masking entries in a production audit trail is separately
prohibited by `LICENSE` §3 — the controls are load-bearing for the platform's own
compliance posture, not decoration.

**Real-time path.** Upgrades are authenticated and rate limited *before* dialling
upstream, so an unauthenticated flood never causes a connection to the realtime
service. A rate-limiter failure is treated as allow (availability over
strictness); authentication still applies behind it.

**Red-team tooling.** `tools/detection` may only transform data it generated
(`require_synthetic` refuses anything else), generates client addresses solely
from IANA-reserved ranges (RFC 5737/6598/3849, which cannot belong to a real
network), and has no default alert destination. It is for evaluating our own
detector, never for use against production.

---

## Licensing and compliance

**This repository contains software. Operating it for real-money gaming requires
licences and controls that are not implemented here.** The gaps below are
engineering work, not paperwork:

- **Gaming licence** in every jurisdiction where a player is served.
- **KYC/AML** at the level the regulator expects — customer identification,
  sanctions/PEP screening, transaction monitoring, suspicious-activity reporting.
  The detection harness supplies signals; it is not a reporting system and does
  not know who the regulator is.
- **Responsible gambling**: deposit limits, loss limits, session limits, reality
  checks, self-exclusion, and a tested age-verification path. **None of this is
  built.** The VIP tier ladder and rakeback are the opposite of the direction a
  responsible-gambling regime pushes.
- **Segregation of player funds** and a documented safeguarding policy.
- **Independent RNG certification** for the crash engine, plus a published
  fairness methodology.
- **Tax, accounting and audit** treatment of the rake.

If you are building this to operate rather than to study it, those are the
critical path, and they are larger than the platform itself.

---

## Store distribution

**Google Play prohibits real-money gambling applications**, other than narrow
licensed and country-limited programs, and Apple's App Store Review Guidelines
prohibit real-money gaming apps outright except in specific regional programs.

Consequences, stated plainly:

- The Android shell in `apps/mobile` is useful for a **free-play / social casino**
  or a demo configuration. It is not a route to publishing this as a real-money
  app.
- Ad networks enforce the same rules. An AdMob account serving a real-money
  gambling app risks suspension of the whole account.
- Adding card, e-wallet, and sports-betting rails moves the product *further*
  from store eligibility, not closer.

If store distribution is the goal, the pivot is a free-play model with no
withdrawable balance and no purchasable currency — a different backend, not a
configuration flag.

---

## Repository governance

- **Private repository**, owned by the account that created it.
- **Secret scanning and push protection are enabled.** Note: on this repository's
  plan they are reported as enabled by the API but are **not active** — private
  repositories on a free plan do not get them, and the API accepts the request
  while doing nothing. The `ci.yml` `secrets` job runs gitleaks across the full
  git history as the compensating control. **Verify push protection really
  triggers before relying on it.**
- **Branch protection is not enabled** and cannot be on this plan: GitHub returns
  *"Upgrade to GitHub Pro or make this repository public to enable this
  feature."* Rulesets are gated identically. Until that is resolved, nothing
  prevents a force-push to `main`, and CI is advisory rather than required.
  The scheduled `sync-gaming-branches.yml` job does **not** push: it verifies
  pinned, signed upstream commits and publishes a review report; a human opens
  the PR. `PUSH=1` is rejected by the script.
- To fix: upgrade the account to GitHub Pro, then apply the settings in
  `docs/BRANCH-PROTECTION.md`, which contains the exact API calls used here.

---

## Known limitations

Honest list of what is missing or unproven:

- **No integration test runs the services together.** Every service is tested in
  isolation against fakes and an in-memory bus. A wiring bug *between* services
  would not be caught by anything in this repository.
- **The socket path is proven over loopback**, with real socket.io clients and
  servers, but not from a browser or the Capacitor shell.
- **Money is credited in-app and by webhook only.** No card, e-wallet, or bank
  transfer rail is implemented; `payment` handles a crypto rail and a fiat
  adapter shape.
- **Rakeback is a VIP-tier feature only.** No bonus, promotion, or campaign
  engine exists.
- **No customer support surface** — no tickets, no escalation, no audit of
  support access to player accounts.
- **The game catalogue is a single crash game.** The engine is hardcoded to one
  game code; a second game is a schema and engine change, not a config change.
- **No monitoring, alerting, or on-call integration** beyond the local detection
  harness.
- **`tools/detection` is not a compliance reporting system.**

---

Copyright (c) 2026 GP Platform. All rights reserved. See `LICENSE`.

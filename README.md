# Aviator Platform

Real-money crash game platform: 21 Fastify services, a React web client, a
Capacitor Android shell, and a red-team detection harness.

**Status: deployable as a local stack, not licensed for real-money operation.**
All declared services have source code and `docker compose -f
infra/docker-compose.stack.yml up -d --build` brings the whole platform up after
`pnpm migrate`. It is **not** licensed to operate, and it has not been through
the regulatory work that real-money gaming requires. See
[Licensing and compliance](#licensing-and-compliance) — that section is not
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

### Services (21)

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
| `responsible-gaming` | 3012 | Deposit/loss/session limits, cooling-off and self-exclusion |
| `rewards` | 3013 | Loyalty rewards and rakeback claims |
| `tournaments` | 3014 | Tournament entry, settlement and prize rules |
| `chat` | 3016 | Moderated player chat |
| `codenames` | 3017 | Codenames game state and seating |
| `game-engine` | 3018 | Shared game-engine primitives |
| `gin-rummy` | 3019 | Gin rummy game state and seating |
| `leaderboard` | 3020 | Masked leaderboard aggregation |
| `pictionary` | 3021 | Pictionary game state and seating |
| `promotions` | 3022 | Promotion catalogue, claims and wagering progress |

### Apps

- `apps/web` — React 18 + Vite + PixiJS crash client, Redux, Tailwind
- `apps/mobile` — Capacitor 6 Android shell (min SDK 26, cleartext disabled)
- `apps/landing` — Python/Flask APK download page with resumable transfers
- `apps/aviator-crash` — legacy protocol compatibility fixture; not a separate runtime or deployment
- `apps/win2x` — optional Laravel extension, Dockerized with its own MySQL database

The public website, player platform and Aviator crash game are served together
by `apps/web` as one NeonVegas SPA with shared branding and navigation.
`/aviator` and `/games/aviator` resolve to the canonical `/crash` screen, which
uses platform authentication, wallet, REST and realtime services. The legacy
client remains in-repo only for protocol compatibility tests; it is not built
into the platform stack or deployed.

### Optional external extensions

The bot and Win2x extension remain mirrored from standalone repositories:

| Upstream repo | Platform location | Branch |
|---|---|---|
| `Aviator-Automated-Betika-Bot` | `tools/aviator-bot` | `gaming/betika-bot` |
| `Win2x` | `apps/win2x` | `gaming/win2x` |

The `sync-gaming-branches` workflow refreshes those extension branches daily
and replays platform-specific fixes. The Aviator compatibility source is no
longer synchronized from a separate repository.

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

One stack brings up Postgres, Redis, all 21 core services, the unified player
and admin SPAs, and the optional Win2x extension:

```bash
bash scripts/compose-generate.sh                       # regenerate if ports moved

# The core stack does NOT migrate on startup, so this has to come first. Skipping
# it does not fail loudly: most services come up fine and only the two that touch
# an absent relation crash-loop with `relation "..." does not exist`.
DATABASE_URL="postgres://gp:gp_dev_password@localhost:5432/gp" pnpm migrate

docker compose -f infra/docker-compose.stack.yml up -d --build
docker compose -f infra/docker-compose.stack.yml ps    # wait for "healthy"
```

| Component | URL | Notes |
|---|---|---|
| API gateway (only API entry point) | `http://localhost:8080` | Auth, wallet, game, realtime |
| Unified player app | `http://localhost:4173` | Aviator crash + platform SPA; `pnpm --filter @gp/web dev` uses `http://localhost:5173` |
| Win2x (imported) | `http://localhost:8100` | Laravel + its own MySQL container; schema imported once on first boot |
| aviator-bot (optional tool profile) | — | External-site tooling; start only with `--profile tools` |

Core-service env is derived from each service's **own** env schema, so the file
cannot drift from what a service requires. Extension env is overridable with
`BOT_STRATEGY`, `BOT_BASE_URL`, `WIN2X_APP_KEY`, `WIN2X_DB_*` and
`WIN2X_ADMINER_ENABLED`. Every default in the generated file is a local
development value.

`public/adminer.php` in Win2x is denied at the Apache layer by default. Only set
`WIN2X_ADMINER_ENABLED=true` on a port reachable from a trusted network.

### Run one service, against local datastores

```bash
docker run -d --name gp-postgres -e POSTGRES_USER=gp \
  -e POSTGRES_PASSWORD=gp_dev_password -e POSTGRES_DB=gp \
  -p 5432:5432 postgres:16-alpine
docker run -d --name gp-redis -p 6379:6379 redis:7-alpine

cp .env.example .env   # then fill in real values; never commit it

# pnpm migrate walks every service that owns a schema, including chat,
# codenames, game-engine, gin-rummy, leaderboard and pictionary. Each package
# uses its own --schema, so the directory name is not always the schema name.
pnpm migrate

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
| `ci.yml` `secrets` job | credentials in `main` push/PR commits or tracked files at HEAD |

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
handshake uses. Player access tokens are short-lived and carry a session ID
(`sid`); revoking the session invalidates them. They are **not** bound to an IP
or User-Agent. Only admin access tokens carry `SHA256(ip || user-agent)` binding,
so a stolen player token remains usable until the session is revoked or it
expires.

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
service. The limiter fails closed: if Redis is unavailable, REST requests get
429 and upgrades are rejected until it recovers.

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
  while doing nothing. The `ci.yml` `secrets` job runs gitleaks on commits in
  `main` pushes and pull requests, plus a tracked-file pattern scan at HEAD, as
  the compensating control. It does not scan older history. **Verify push
  protection really triggers before relying on it.**
- **Branch protection is not enabled** and cannot be on this plan: GitHub returns
  *"Upgrade to GitHub Pro or make this repository public to enable this
  feature."* Rulesets are gated identically. Until that is resolved, nothing
  prevents a force-push to `main`, and CI is advisory rather than required.
- To fix: upgrade the account to GitHub Pro, then apply the settings in
  `docs/BRANCH-PROTECTION.md`, which contains the exact API calls used here.

---

## Known limitations

Honest list of what is missing or unproven:

- **No integration test runs the services together in CI.** Every service is
  tested in isolation against fakes and an in-memory bus. `scripts/integration-test.sh`
  can start real Postgres and Redis locally, but it is opt-in and needs Docker;
  CI only provides Redis. A wiring bug *between* services would not be caught
  by the default gates.
- **The socket path is proven over loopback**, with real socket.io clients and
  servers, but not from a browser or the Capacitor shell.
- **Money is credited in-app and by webhook only.** No card, e-wallet, or bank
  transfer rail is implemented; `payment` handles a crypto rail and a fiat
  adapter shape.
- **Promotions are intentionally simple.** The catalogue/claims engine and VIP
  rakeback exist, but there is no general campaign or bonus builder.
- **No customer support surface** — no tickets, no escalation, no audit of
  support access to player accounts.
- **The game catalogue is a single crash game.** The engine is hardcoded to one
  game code; a second game is a schema and engine change, not a config change.
- **No monitoring, alerting, or on-call integration** beyond the local detection
  harness.
- **`tools/detection` is not a compliance reporting system.**

---

Copyright (c) 2026 GP Platform. All rights reserved. See `LICENSE`.

## Quick start — 1 or 2 commands

```bash
./setup.sh          # install dependencies
./setup.sh run      # start the project (when a run target exists)
```

`setup.sh` detects this repository's build system and installs the right toolchain
dependencies. Use `./setup.sh test` to run the available checks. If a project has no
standard run target, the script prints the correct command from the sections above.

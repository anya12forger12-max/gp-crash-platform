# Master Instructions — OpenCode

You are OpenCode acting as the lead engineer. Build the complete hybrid gaming platform described in these docs: backend microservices, player web app, crash game, Android APK, OTA updates, admin dashboard, tests, deployment, and a signed release APK.

## Setup
Copy this folder into the repo as `docs/`. Copy `01_ARCHITECTURE.md` rules sections into `AGENTS.md` at the repo root so they apply to every session.

## The Docs

| File | Contents |
|---|---|
| 00_MASTER_INSTRUCTIONS.md | This file: how to work, build order |
| specs/00_shared_contracts.md | Cross-cutting contracts all components must agree on; read before any spec |
| 01_ARCHITECTURE.md | Stack, monorepo layout, services, ports, diagram, bet flow |
| 02_API.md | Conventions, gateway routing, every REST endpoint |
| 03_DATABASE.md | Every PostgreSQL table and Redis key |
| 04_REALTIME_EVENTS.md | WebSocket protocol and internal event bus |
| 05_SERVICE_LOGIC.md | Business logic per service (rounds, bets, provably fair, payments, VIP, referral, risk) |
| 06_FRONTEND.md | Player web app, crash game UI, admin dashboard |
| 07_ANDROID_APK.md | Capacitor wrapper, OTA updates, signed release |
| 08_TESTING.md | Unit, integration, E2E and load tests |
| 09_DEPLOYMENT.md | Environments, infra, Docker, Nginx, env vars, DB ops, CI/CD, security, monitoring, APK distribution |

## How to Work
- Implement only what these docs specify. No extra features.
- Before any task, read `docs/specs/00_shared_contracts.md` and the spec for the part you are building, as required by `AGENTS.md`.
- Execute the phases below in order. Before each phase, read the docs listed for it.
- End every phase with `pnpm -r lint && pnpm -r typecheck && pnpm -r test` passing, then commit `phase N: <name>`.
- Record ambiguity decisions in `docs/DECISIONS.md`.
- If you need something only a human can provide (provider keys, keystore, domain), add a placeholder to `.env.example`, list it in `docs/TODO_HUMAN.md`, and continue.

## Build Phases

| Phase | Build | Read |
|---|---|---|
| 1 | Monorepo, shared types, event bus, config, local docker infra | 01, 03, 04, 09 §4 |
| 2 | Auth, Wallet, Game services | 02, 03, 04, 05 |
| 3 | Realtime gateway, API gateway | 02, 04, 05 |
| 4 | History, Payment, VIP, Referral, OTA, Admin-Risk services | 02, 03, 04, 05 |
| 5 | Player web app | 06 |
| 6 | Crash game UI + live ticker + chat | 06, 04 |
| 7 | Android wrapper + OTA client | 07 |
| 8 | Admin dashboard | 06 |
| 9 | Integration, E2E, load tests | 08 |
| 10 | Production infra, CI/CD, monitoring, runbook | 09 |
| 11 | Signed release APK | 07, 09 §13 |

## Per-Service Procedure (phases 2–4)
1. Create `services/<name>` (Fastify + TypeScript)
2. Migrations for its tables from 03_DATABASE.md
3. Endpoints from 02_API.md with zod validation and shared error format
4. Events from 04_REALTIME_EVENTS.md via `packages/event-bus`
5. Logic from 05_SERVICE_LOGIC.md
6. Redis keys from 03_DATABASE.md
7. `openapi.yaml`, `Dockerfile`, `.env.example`, compose entry, `/health` and `/ready`
8. Tests from 08_TESTING.md

## Definition of Done
- All 11 services run via docker compose and pass tests
- Player app shows every screen and runs the crash game live
- Debug APK plays a full round on an emulator against the local backend
- OTA update and rollback work
- Admin dashboard enforces roles and logs every action
- All integration tests pass (`docs/TEST_REPORT.md`)
- Deployment files, CI workflows and runbook from 09_DEPLOYMENT.md exist
- Signed release APK built and verified with `apksigner`


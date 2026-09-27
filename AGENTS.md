# Project Rules (OpenCode)

You are building a hybrid gaming platform: Android APK (native wrapper + WebView SPA) and a microservices backend. The full specs are in `docs/specs/`. Always read `docs/specs/00_shared_contracts.md` plus the spec for the part you are building before writing code.

## Governing Prompts
These files are authoritative workspace prompts that ALWAYS apply (read them during planning, not just at kickoff). Treat their content as prompt-level instructions on every session:
- `docs/OPENCODE_VERSION_CONTROL_PROMPT.md` — Git branching, Conventional Commits, SemVer, tags/CI triggers, OTA compat, DB migrations, changelog automation, and **Android QA gates** (testing/versioning/signing/build/distribution/security).
- `docs/OPENCODE_ADMIN_FINANCIAL_SECURITY_PROMPT.md` — admin RBAC matrix, MFA/TOTP, session security, ledger reconciliation, dual-control approvals, hash-chained audit logs, HA/stability.
- `docs/OPENCODE_FINANCIAL_INFRASTRUCTURE_PROMPT.md` — wallet/treasury infrastructure, payment rails, service boundaries.
- `docs/OPENCODE_APP_SECURITY_AND_P2P_HUBS_PROMPT.md` — P2P hubs, chat, anti-fraud, secure service boundaries.
- `docs/OPENCODE_MASTER_APK_PROMPT.md` — standalone APK build pipeline, Capacitor wrapper, provably-fair spec, release gates, DoD checklist.
- `docs/OPENCODE_REST_API_MASTER_PROMPT.md` — REST API design conventions, gateway routing contracts, OpenAPI/idempotency/error-code standards.


## Scope
- Implement only what the specs describe. Do not invent extra features.
- If a spec is ambiguous, pick the simplest option and note it in `docs/DECISIONS.md`.

## Monorepo Layout
```
/apps
  /mobile          # Capacitor Android wrapper
  /web             # React SPA (player app, loaded in WebView)
  /admin           # React admin dashboard
  /landing         # APK download page
/services
  /api-gateway  /auth  /wallet  /game  /realtime  /history
  /payment  /vip  /referral  /ota  /admin-risk
/packages
  /shared-types    # TS types for REST + WebSocket + events + multiplier formula
  /event-bus       # Redis Streams producer/consumer helpers
  /config          # env loading + validation (zod)
  /ui              # design tokens, Tailwind preset, base components
/infra
  docker-compose.yml  /migrations  /nginx
/docs             # these build docs (00-09)
```

## Tech
- Package manager: pnpm workspaces; TypeScript strict everywhere
- Services: Node.js 20, Fastify, Postgres (`pg` + node-pg-migrate), Redis (`ioredis`), zod validation, pino logging
- Money: `decimal.js`, never JS floats; DB `NUMERIC(20,8)`
- Web: React 18 + Vite + TypeScript, Redux Toolkit, React Router, Socket.io client, PixiJS v8, TanStack Virtual
- Mobile: Capacitor 6 (Android), Capacitor Preferences, Device, Network plugins
- Tests: Vitest; API tests with supertest; E2E with Playwright

## Coding Rules
- Every service: `src/`, `migrations/`, `test/`, `Dockerfile`, `openapi.yaml`, `.env.example`
- Only Wallet Service writes balances; others call its internal API
- Server is authoritative for game outcomes and timing
- No secrets in code; use env vars; `.env` is gitignored
- Each task ends with: `pnpm -r lint && pnpm -r typecheck && pnpm -r test` passing
- Commit after each completed command with a clear message

## Service Ports
| Service | Port |
|---|---|
| api-gateway | 8080 |
| auth | 3001 |
| wallet | 3002 |
| game | 3003 |
| realtime | 3004 |
| history | 3005 |
| payment | 3006 |
| vip | 3007 |
| referral | 3008 |
| ota | 3009 |
| admin-risk | 3010 |
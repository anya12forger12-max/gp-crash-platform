Architecture
Part of the OpenCode build docs. Read [`00_shared_contracts.md`](00_shared_contracts.md) and [`../00_MASTER_INSTRUCTIONS.md`](../00_MASTER_INSTRUCTIONS.md) first. System overview, services, and how a bet flows.
Stack
Runtime: Node.js (TypeScript) — Go or Python acceptable if consistent across services
Database: PostgreSQL (each service owns its own tables; no cross-service table writes)
Cache / live state / pub-sub: Redis
Internal communication: REST over private network + Redis Pub/Sub (or Redis Streams) for events
Auth between client and platform: JWT (access + refresh)
Auth between services: internal service token in header X-Service-Token
Scope
Implement only what these docs describe. Do not invent extra features.
If a doc is ambiguous, pick the simplest option and note it in docs/DECISIONS.md.
Monorepo Layout
/apps
  /mobile          # Capacitor Android wrapper
  /web             # React SPA (player app, loaded in WebView)
  /admin           # React admin dashboard
  /landing         # APK download page
/services
  /api-gateway  /auth  /wallet  /game  /realtime  /history
  /payment  /vip  /referral  /ota  /admin-risk
/packages
  /shared-types    # TS types for REST + WebSocket + events
  /event-bus       # Redis Streams producer/consumer helpers
  /config          # env loading + validation (zod)
  /ui              # design tokens, Tailwind preset, base components
/infra
  docker-compose.yml  /migrations  /nginx
/docs             # these build docs (00–09)
Tech
Package manager: pnpm workspaces; TypeScript strict everywhere
Services: Node.js 20, Fastify, Postgres (pg + node-pg-migrate), Redis (ioredis), zod validation, pino logging
Money: decimal.js, never JS floats; DB NUMERIC(20,8)
Web: React 18 + Vite + TypeScript, Redux Toolkit, React Router, Socket.io client, PixiJS v8, TanStack Virtual
Mobile: Capacitor 6 (Android), Capacitor Preferences, Device, Network plugins
Tests: Vitest; API tests with supertest; E2E with Playwright
System Diagram
[ Android APK: Capacitor wrapper ]
        └── WebView → React SPA (+ PixiJS games)
              │ HTTPS REST                │ WSS
              ▼                           ▼
      [ API Gateway ]            [ Realtime Gateway ]
              │                           ▲
   ┌──────────┼───────────┬──────────┐    │ Redis Streams / PubSub
   ▼          ▼           ▼          ▼    │
 Auth     Wallet       Game      Payment ─┤
 History  VIP          Referral  OTA      │
 Admin & Risk ────────────────────────────┘
              │
     [ PostgreSQL ]   [ Redis ]   [ Object Storage/CDN (OTA bundles, APK) ]
Services
| Service | Port | Responsibility |
|---|---|---|
| api-gateway | 8080 | Public REST entry, JWT, rate limits, routing |
| auth | 3001 | Users, sessions, devices, profile/settings |
| wallet | 3002 | Balances, ACID ledger (only writer of balances) |
| game | 3003 | Crash rounds, bets, provably fair |
| realtime | 3004 | WebSocket, live ticker, lobby chat |
| history | 3005 | Bet ledger read model |
| payment | 3006 | Crypto + fiat deposits, withdrawals, webhooks |
| vip | 3007 | Wager tracking, tiers, rakeback, loyalty coins |
| referral | 3008 | Codes, relations, commissions |
| ota | 3009 | Bundle versions for hot updates |
| admin-risk | 3010 | Dashboard backend, exposure, approvals, flags, config |
| promotions | 3022 | Durable promotion catalogue, claims, wagering progress |
Bet Flow
App sends bet:place over WebSocket → Realtime Gateway
Gateway → Game /internal/bets/place
Game → Wallet /internal/wallet/debit (ACID, idempotent)
Game stores bet, updates Redis exposure, publishes bet.placed
Round runs; Game publishes round.tick → Gateway broadcasts to all clients
Cash-out or crash → Game settles → Wallet credits payout → bet.settled
History, VIP, Referral, Admin-Risk consume bet.settled

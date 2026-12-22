# Aviator Crash Platform

An Aviator-style crash game platform built from the specification PDFs in
`~/rudra/Aviator-Style Crash Game *.pdf`:

> Players bet before a round starts. A plane takes off and a multiplier rises.
> Each player decides when to cash out. If they cash out before the plane flies
> away, they win stake × multiplier. If not, they lose the stake. The crash point
> is decided before the round begins using a provably fair method, and the
> server enforces every rule.

Play-money / demo platform only: no deposits, withdrawals or real-money payment
rails are included.

## Layout

```
aviator-crash-platform/
├── backend/
│   ├── src/
│   │   ├── types.ts      # shared contracts: money, state machine, frames, errors
│   │   ├── fairness.ts   # provably fair crash point (HMAC-SHA256 + 52 bits)
│   │   ├── db.ts         # SQLite schema mirroring the Database Design PDF
│   │   ├── wallet.ts     # idempotent debit/credit/rollback + append-only ledger
│   │   ├── engine.ts     # authoritative round state machine
│   │   ├── ws.ts         # realtime protocol (WebSocket)
│   │   ├── api.ts        # player REST API
│   │   └── index.ts      # wiring + entry point
│   └── test/             # node:test suites (fairness, wallet)
├── frontend/
│   └── src/
│       ├── lib/          # protocol types, store, socket, multiplier, verifier
│       └── components/   # canvas, history, bet panels, feed, chat, modals
└── docker-compose.yml
```

## Quick start

```bash
# Backend (port 3000)
cd backend
npm install
npm run build
npm start                    # or: npm run dev

# Frontend (port 5173, proxies /v1 + /ws to :3000)
cd frontend
npm install
npm run dev
```

Open http://localhost:5173. The demo session connects as `demo_player` with a
10,000.00 starting balance.

Environment variables for the backend: `PORT` (3000), `DB_PATH`
(`./data/aviator.db`), `OPERATOR_ID`, `ROOM_ID`, `CURRENCY`,
`OPERATOR_WEBHOOK_SECRET`, `HOUSE_EDGE`, and the sandbox round timings
`BETTING_WINDOW_MS`, `PAUSE_BETWEEN_ROUNDS_MS`, `TICK_INTERVAL_MS`, `CRASH_MAX`
(useful for fast rounds in tests).

## Production deployment (Docker Compose)

The production stack runs the backend on Node.js 22 LTS (non-root, SQLite data in a
named volume) and serves the built frontend through nginx, which proxies `/v1`,
`/healthz` and `/ws` to the backend.

```bash
# From the repository root
./scripts/deploy.sh
```

`deploy.sh` generates `.env` with strong random `ADMIN_API_KEY` and
`OPERATOR_WEBHOOK_SECRET` values on first run (mode 600), validates the Compose
file, builds both images, starts them with health-checked dependencies, and
waits until `http://localhost:8088/healthz` is healthy.

- Default URL: `http://localhost:8088` (port 8088 avoids clashing with the
  local GP runtime on 8080; override with `APP_PORT` in `.env`).
- `docker compose ps` — status and health checks
- `docker compose logs -f` — logs
- `docker compose down` — stop (data stays in the `crash-data` volume)
- `docker compose down -v` — stop and delete data

Configuration lives in `.env` (see `.env.example`). Required secrets:

- `ADMIN_API_KEY` — admin console/API key (`X-Admin-Key`)
- `OPERATOR_WEBHOOK_SECRET` — HMAC secret for the signed operator wallet API

When `NODE_ENV=production`, the backend refuses to start if either secret is
missing, too short, or a dev placeholder. Other useful settings:

| Variable | Default | Purpose |
| --- | --- | --- |
| `APP_BIND` / `APP_PORT` | `0.0.0.0` / `8088` | Published edge listener |
| `OPERATOR_ID` / `ROOM_ID` / `CURRENCY` | `op_default` / `room_default` / `INR` | Game tenancy |
| `HOUSE_EDGE` | `0.01` | House edge (1% = 99% RTP) |
| `BETTING_WINDOW_MS` / `PAUSE_BETWEEN_ROUNDS_MS` / `TICK_INTERVAL_MS` | `5000` / `3000` / `100` | Round timings |
| `FIREBASE_PROJECT_ID`, `FIREBASE_REQUIRED` | unset / `0` | Firebase token identity; set `FIREBASE_REQUIRED=1` to reject anonymous sockets. Once Firebase is configured, anonymous sockets are rejected unless `FIREBASE_ALLOW_ANONYMOUS=1` |
| `TRUST_PROXY` | unset | Number of proxy hops whose `X-Forwarded-For`/`-Proto` are trusted (the bundled nginx = `1`) |
| `ALLOWED_ORIGINS` | unset | Extra browser origins allowed to call the API/WebSocket, comma separated (same-origin is always allowed) |
| `VITE_FIREBASE_*` | unset | Frontend Firebase config, baked in at image build time |

Container images include health checks, non-root runtime for the backend,
restart policies, log rotation, and persistent SQLite storage in the
`crash-data` volume. The frontend nginx config adds security headers, gzip,
immutable caching for hashed assets, and WebSocket proxy settings.

For a manual start without the script:

```bash
cp .env.example .env   # then set strong ADMIN_API_KEY and OPERATOR_WEBHOOK_SECRET
docker compose up -d --build
```

The backend health endpoint is `/healthz` and also verifies the service is up;
through the frontend edge use `curl http://localhost:8088/healthz`.

### HTTPS

The default stack speaks plain HTTP on port 8088 (put it behind a TLS
terminator for production). A ready-made TLS edge is included:

```bash
./scripts/gen-self-signed-cert.sh        # local testing only, or put real
                                        # fullchain.pem + privkey.pem in ./certs/
docker compose -f docker-compose.yml -f docker-compose.tls.yml up -d --build
```

HTTPS is then served on `https://localhost` (443; override with `TLS_PORT` if
needed), while the HTTP port keeps `/healthz` and redirects everything else
to HTTPS.

## How it maps to the specification PDFs

### Round state machine (Reference Architecture §4, Features §4)

```
WAITING → BETTING → FLYING → CRASHED → SETTLING → WAITING
```

- The crash point is fixed **before** betting closes (`engine.startRound`).
- The server is the only clock. Cash-outs are claims: they are valid only if
  received before the crash instant, and pay the server's multiplier at
  processing time, never the client's displayed value.
- Every transition persists to the database.

### Provably fair (Reference Architecture §5, Features §5)

```
digest = HMAC_SHA256(serverSeed, `${clientSeed}:${nonce}`)
h      = first 52 bits of digest
crash  = floor(100 * (1 - houseEdge) / (1 - h/2^52)) / 100
```

- `SHA256(serverSeed)` is published before betting opens (commitment).
- The server seed is revealed only after the crash.
- **Pre-committed seed chain**: the next round's server seed is generated and
  committed (`nextSeedHash`) during the current round, and the next round's
  client seed is `SHA256(current server seed)` once it is revealed. The
  operator therefore cannot grind seeds for a favorable crash point after
  seeing the client seed. Verify a chain link with
  `seedHash(next round) == nextSeedHash(this round)` and
  `clientSeed(next round) == SHA256(serverSeed(this round))`.
- `POST /v1/fairness/verify` recomputes any round from a revealed seed.
- The frontend Fairness dialog does the same in-browser with Web Crypto +
  BigInt, checks the commitment against the published hash, and shows both the
  current and the next round commitment.

### Money handling (Database Design §4.6, Feature Backend Design §8)

- `ledger_entries` is append-only; the ledger is the source of truth.
- Every movement has a unique `tx_id` written **before** the call.
- A repeated `tx_id` returns the original result, never a second movement.
- Credits keep their entry until confirmed; rollbacks refund voided rounds.
- All arithmetic uses `decimal.js`; the database stores money as text.

### Realtime protocol (API Design §4)

Client → server: `bet`, `cancel_bet`, `cashout`, `auto_start`, `auto_stop`,
`chat`, `ping`, `auth`.
Server → client: `snapshot`, `round_start`, `betting_closed`, `tick`, `crash`,
`bet_ok`, `bet_err`, `cashout_ok`, `cashout_err`, `balance`, `feed`, `chat_msg`,
`error`, `pong`, `ok`.

- A `snapshot` is sent on every connect/reconnect.
- Ticks are lightweight; the client interpolates with the same multiplier
  formula, and the server stays authoritative.
- Reconnect uses exponential backoff and always restores from a snapshot.
- `cancel_bet` voids the bet and refunds the stake through a ledger rollback.
- `auto_start` sessions place their stake through the normal bet path at the
  start of each betting phase and stop on round count or `balanceBelow`.

### Player protection, demo mode and back office (Features §Modes/Protection/Operator tools)

- Blocks and self-exclusion are enforced in the bet path before any money
  moves (`PLAYER_BLOCKED`); per-player `max_stake` and `daily_loss` limits are
  enforced the same way (`BET_LIMIT_EXCEEDED`).
- Reality checks: the socket sends periodic `reality_check` frames based on the
  player's `session_minutes` limit (or `REALITY_CHECK_MS` for sandbox runs).
- Demo mode: `auth` with `mode: "demo"` uses a provider-internal play wallet
  namespace (`demo_op`) with play credits in a dedicated demo room. Demo bets
  are stored with `is_demo = 1` and excluded from reports and leaderboards.
  Demo never touches the operator wallet surface.
- Admin API (guarded by `X-Admin-Key`, default `dev-admin-key`, every action
  audited) and an operator console in the web client (Admin button):
  live report dashboard, player lookup, block/unblock, limit editing.
  - `GET  /v1/admin/reports` — turnover, payout, GGR, observed vs declared RTP
  - `GET  /v1/admin/players/:id` — player, limits, recent bets
  - `POST /v1/admin/players/:id/block` / `unblock`
  - `POST /v1/admin/players/:id/limits`

### Signed operator wallet surface (API Design §6-7)

`POST /v1/operator/wallet/{balance,debit,credit,rollback}` with

```
X-Timestamp: <epoch ms>
X-Signature: hex HMAC-SHA256(secret, `${timestamp}.${rawBody}`)
```

The signature covers the exact raw bytes (re-serialising JSON invalidates it);
requests older than 5 minutes are rejected. Movements are idempotent by `txId`;
a replay returns the original result. The shared secret is
`OPERATOR_WEBHOOK_SECRET` (default `dev-operator-secret` for local sandbox use).
A rollback of an unknown original is recorded as success so a late debit can
never be applied afterwards.

### Frontend (Frontend Design Specification)

- React + TypeScript + Vite, Zustand store, Canvas 2D renderer.
- Two independent bet panels (double bet), auto cash-out, history strip,
  live bets / my bets / top tabs, chat, fairness and rules dialogs.
- Multiplier bands: <2x blue, 2x–10x purple, ≥10x pink.
- Responsive: left feed/chat column on desktop, stacked on mobile.
- Reduced motion and keyboard/Escape dialog behaviour respected.
- Languages: English, Hindi and Telugu (`lib/i18n.ts`), switchable in the
  header and remembered; all core game strings are translated with English as
  fallback. Long-form explainer dialogs and the operator console stay in
  English by design.
- Sound: synthesized Web Audio cues for bet, cash-out, crash and round start
  (`lib/sound.ts`). Off until the player opts in, then remembered; no audio
  assets are shipped.

## Notifications

Four channels share one service (`backend/src/notifications.ts`):

- **In-app**: the `notification` WS frame feeds the bell/unread center in the
  header; the snapshot carries the latest 20 and the unread count, and
  `GET /v1/notifications` / `POST /v1/notifications/read` page and persist
  read state.
- **Web Push**: browser subscriptions stored by the backend and delivered with
  VAPID keys. Run `./scripts/gen-vapid-keys.sh` and set `VAPID_PUBLIC_KEY`,
  `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT`; `frontend/public/sw.js` shows the OS
  notification. Cleanly disabled when the keys are absent.
- **Android (FCM)**: `@capacitor/push-notifications` registers the device token
  (`POST /v1/push/device`) and the backend sends through Firebase Cloud
  Messaging. A `google-services.json` for the Firebase project is required in
  `android/app/` (gitignored) for real device delivery.
- **Operator alerts**: persisted in `admin_alerts` (admin console or
  `GET /v1/admin/alerts`) and POSTed to `OPERATOR_ALERT_WEBHOOK_URL` with the
  same HMAC scheme as the wallet API when a secret is configured.

Android (FCM) is restricted to exactly two categories, each with its own
fixed, PII-free template and Android notification channel:

- `app_updates` (channel id `app_updates`) — admin-triggered app version
  broadcasts via `POST /v1/admin/push/app-update`.
- `account_security` (channel id `account_security`) — block/unblock,
  self-exclusion and limit changes, plus admin-triggered fixed security
  alerts via `POST /v1/admin/push/security-alert`.

Deliveries go through a durable outbox
(`push_outbox`): dedupe keys prevent duplicate messages for the same event,
temporary failures retry with exponential backoff (bounded jitter), and
invalid tokens are removed from `device_tokens` (and their pending rows are
cancelled). Only admin callers can send push messages.

Device registration stores the FCM token against the authenticated player
and keeps two per-category switches (`appUpdates`, `accountSecurity`). The
same player can update them via `POST /v1/push/device/preferences`, remove a
token via `POST /v1/push/device/unregister` (logout/account deletion), and
account deletion (`POST /v1/account/delete`) removes tokens,
subscriptions, pending outbox rows and in-app notifications.

Events notified: cash-out wins, auto-bet stops, reality checks, account
block/unblock and limit changes (mapped to fixed `account_security`
templates). Big wins, player blocks and push failures raise operator alerts.
Win/auto-stop/reality-check events stay in-app only.

## Firebase identity

Firebase is the identity provider; the game server remains authoritative for
rounds and money.

- **Client** (`frontend/src/lib/firebase.ts`): initialises the Firebase app
  from `VITE_FIREBASE_*` env vars, signs in anonymously (or reuses the current
  user), and sends the ID token in the socket `auth` frame. Optional Analytics
  starts only when `VITE_FIREBASE_MEASUREMENT_ID` is set and the browser
  supports it. Without config the app runs in sandbox mode with the demo
  identity.
- **Server** (`backend/src/firebase.ts`): verifies the ID token with
  `firebase-admin` before trusting any player id. The verified `uid` decides
  the player namespace; a client-supplied `playerId` is ignored when a token
  is present. `FIREBASE_REQUIRED=1` refuses unauthenticated sockets.
- **Modes**: production uses `FIREBASE_PROJECT_ID` + application-default
  credentials; development can point at the Auth emulator
  (`FIREBASE_AUTH_EMULATOR_HOST`), where the emulator's unsigned tokens are
  validated locally with the documented claim checks. Firestore/RTDB are
  intentionally not used for game state.

See `backend/.env.example` and `frontend/.env.example`.

## Android app

The Capacitor shell in `android/` loads the built web bundle from `www/`.
Because the WebView runs on `https://localhost`, build the bundle with
`VITE_API_BASE` set to the deployed backend origin (and add
`https://localhost,capacitor://localhost` to the backend `ALLOWED_ORIGINS`).

```bash
# From the repository root (Capacitor CLI 9 requires Node >= 24)
npm ci
cd frontend && npm ci && npm run build && cd ..
rm -rf www && cp -r frontend/dist www
npx cap sync android
cd android && ./gradlew :app:assembleRelease
```

The build needs JDK 21 (configured in `android/gradle.properties`). Release
signing reads `android/keystore.properties` (gitignored, mode 600):

```properties
storeFile=/absolute/path/outside/the/repo/release.jks
storePassword=...
keyAlias=...
keyPassword=...
```

Verify the result with `apksigner verify --print-certs
app/build/outputs/apk/release/app-release.apk`. See [SECURITY.md](SECURITY.md)
for the Android hardening notes.

## Tests

```bash
cd backend && npm test
```

Covers the PDF quality gates:

- **Determinism** — one seed always yields one crash point.
- **RTP simulation** — 200k rounds cash-out-at-2x converges to ~99%.
- **Distribution** — `P(crash ≥ m) ≈ edge / m`.
- **Commitment** — SHA-256 seed hash verifies.
- **Wallet contract** — duplicate/late/out-of-order calls never change totals
  twice; insufficient funds moves nothing; rollback refunds exactly once.
- **Protection** — blocked/self-excluded players cannot bet; stake and daily
  loss limits enforced.
- **Firebase identity** — valid emulator tokens resolve to their uid; expired,
  wrong-project, future-issued and unsigned-with-alg-none-mismatch tokens are
  rejected.
- **Demo isolation & reporting** — demo bets never reach report totals;
  turnover/payout/RTP aggregation is exact.
- **Security gates** (`test/security.test.ts`) — admin key auth and
  brute-force lockout, operator HMAC (missing/tampered/stale signatures),
  REST rate limiting, `X-Forwarded-For` trust semantics, CORS allowlist,
  defensive response headers, WebSocket origin enforcement and WS auth
  throttling.

See [SECURITY.md](SECURITY.md) for the threat model, the audit findings and
the production security checklist.

An end-to-end run against a real server process (Node >= 22):

```bash
cd backend
npm run build
node e2e.mjs     # boots its own server on E2E_PORT (default 3979)
```

It covers bet/cash-out money math, idempotent replays, cancel refunds, seed
secrecy before the crash, fairness verification, operator wallet HMAC,
admin enforcement, malformed input, rate limiting, restart persistence and
crash recovery.

## House edge / RTP

Default house edge is 1% (`DEFAULT_CONFIG.houseEdge = "0.01"`), so the declared
RTP is 99%. It is configuration, not a magic constant.

## Legal note

Gambling carries financial risk and crash games have a built-in house edge.
Real-money operation requires licensing in permitted jurisdictions; in some
markets (including India under the 2025 online gaming framework described in
the Legal and Compliance Phasing PDF) it is not lawful. This repository is a
play-money reference implementation, not legal advice.

---

## Merged source: aviator-crash (legacy CRA frontend)

# Aviator Crash — client UI

A polished React + TypeScript front end for a real-time crash-style game client. This repository contains the browser UI only: it connects to an external API and Socket.IO server through configuration, renders flight/betting state, and hosts the Unity WebGL presentation assets.

> **Scope note:** There is no backend, wallet, payment processor, or game server in this repository. The UI is intended for a simulated/demo environment. Do not connect it to real-money services.

## What is here

- **Real-time game surface** driven by Socket.IO events.
- **Betting panels** for placing bets, tracking active rounds, and cashing out.
- **History views** for all bets, your bets, and top results.
- **Unity WebGL integration** via `react-unity-webgl`, with bundled Unity assets under `public/unity`.
- **Responsive interface** built with React, TypeScript, Tailwind CSS, and SCSS.
- **User feedback** through toasts, spinners, and a loading/progress screen.
- **Smoke test** that verifies the app shell renders.
- **Dependency hardening** through npm overrides, including a patched `elliptic` tarball in `security-patches/`.

## Architecture

```
src/
├── app.tsx              # Root layout, loading/recharge overlays, header + game panels
├── context.tsx          # Shared client state/provider
├── config.ts            # API and WebSocket base URL from REACT_APP_API_URL
├── components/
│   ├── bet-users/       # All bets, my bets, top history tables
│   ├── crash/           # Crash/flight presentation
│   ├── Main/            # Bet controls and round history
│   ├── header.tsx       # Top navigation/balance area
│   └── cTelegram.tsx    # Telegram-related UI helper
└── assets/              # Images and static UI assets
public/unity/            # Unity WebGL build served by this client
```

The client expects a backend that exposes REST endpoints under `/api` and a Socket.IO endpoint at the same origin configured by `REACT_APP_API_URL`.

## Requirements

- Node.js 18 or newer
- npm 9 or newer
- A compatible backend providing the REST + Socket.IO contract expected by the UI

## Configuration

Create a `.env` file in the project root:

```dotenv
REACT_APP_API_URL=https://your-api.example
```

`src/config.ts` derives:

- `api` → `${REACT_APP_API_URL}/api`
- `wss` → `REACT_APP_API_URL`

## Install and run

```bash
npm install
```

Start the development server on port 4000:

```bash
PORT=4000 npx react-app-rewired start
```

Build for production without source maps:

```bash
GENERATE_SOURCEMAP=false npx react-app-rewired build
```

Run the test suite:

```bash
npm test
```

> The scripts in `package.json` use Windows `set PORT=...` syntax. The commands above are cross-platform equivalents for POSIX shells. `npm run start1` and `npm run build1` use plain `react-scripts` without the rewired config.

## Security and responsible use

- This client must **not** receive session tokens through URL query strings; recent hardening captures and scrubs such parameters after load.
- The client must **not** submit a client-computed cash-out target. The authoritative server derives payout from its own game state.
- The patched `elliptic` dependency is vendored in `security-patches/` and pinned through npm `overrides`. Do not remove that override without reviewing the advisory it addresses.
- No real-money functionality is included. Keep this UI in demo/simulation environments unless a licensed operator integration and appropriate controls are added outside this repo.

## Project status

This snapshot is a front-end client with a small smoke test. It does not include a game-server implementation, database models, operator/admin tooling, or documentation for the upstream API contract.

## License

No `LICENSE` file is present in this repository. Unless otherwise stated, all rights are reserved by the repository owner. Contact information from earlier revisions: Discord `cashblaze129`, Telegram `@cashblaze129`, LinkedIn [Keyvel Bitcoin Solana](https://www.linkedin.com/in/keyvel-bitcoin-solana).

---

## Merged source: Aviator-Automated-Betika-Bot

# Aviator Automated Betika Bot

A Node.js + Puppeteer **browser-automation research project** for an Aviator-style demo game. It watches the round multiplier, applies configurable betting strategies, tracks results, and can optionally log observations to MySQL.

> **Scope and legal note:** This repository contains automation code only — no wallet, payments, or payout rails. Automating a third-party gaming site may violate its terms of use and may be illegal in some jurisdictions. Use it only in environments you control or where automation is explicitly permitted. Nothing here guarantees or implies profitable outcomes.

## What is in this snapshot

- **`index.js`** — interactive CLI: pick a strategy, launch a visible Puppeteer browser, navigate the configured demo URL, attach a `targetcreated` handler for the game tab, and shut down after the configured run duration.
- **`game/gameMonitor.js`** — polls the multiplier, detects round changes, and coordinates betting decisions.
- **`game/betManager.js`** — locates the bet/cashout controls inside page frames and places bets through the selected strategy.
- **`game/strategies.js`** — implements initial-bet, Martingale-style progression after losses, stop-loss, take-profit, and max/min bet caps.
- **`game/statsTracker.js`** — in-memory trade, win/loss, streak, and profit/loss statistics.
- **`util/config.js`** — all URLs, CSS selectors, timings, database settings, and the three preset strategies.
- **`util/frameHelper.js`**, **`util/logger.js`** — frame traversal helpers and structured logging.
- **`database/database.js`** — MySQL insertion of observed multiplier values. In `index.js` the `connect()`/`disconnect()` calls are currently commented out, so this is opt-in.
- **`public/`** — a small static page and script included in the snapshot. No Express/Socket.IO server is actually started here, even though those packages are declared as dependencies.
- **`test/syntax.test.js`** — a Node built-in test that checks JavaScript syntax across all source files.

## Built-in strategies

| Preset | Initial bet | Target multiplier | Stop loss | Take profit | Martingale factor |
| --- | ---: | ---: | ---: | ---: | ---: |
| Conservative | 1.00 | 1.20 | 20.00 | 40.00 | 1.5 |
| Moderate | 2.00 | 1.50 | 50.00 | 100.00 | 2 |
| Aggressive | 5.00 | 2.00 | 100.00 | 300.00 | 2.5 |

A fourth "Custom" option prompts for each parameter interactively. Values are defined in `util/config.js`; the browser defaults to a non-headless window and a 24-hour run duration.

## Requirements

- Node.js 18 or newer and npm
- A network-reachable demo URL and a locally installed Chromium/Chrome that Puppeteer can drive
- MySQL only if you deliberately enable the database module

---

## Merged source: gp-city-of-lights-demo

# City of Lights — static demo

A backend-free, browser-only build of the **City of Lights** frontend, hosted on GitHub Pages at a stable HTTPS address. It shares the landing, legal, and simulated-auth surfaces of the main app, but makes **no gateway, account, wallet, or payment requests**.

> **Simulated play only.** No real money, deposits, withdrawals, or bets are processed anywhere in this build. It is a front-end demonstration, not a production deployment.

## Live demo

**<https://anya12forger12-max.github.io/gp-city-of-lights-demo/>**

## What this repository contains

This is a **publishing target, not the project source**. It holds only the generated static assets needed to serve the demo:

| Path | Purpose |
| --- | --- |
| `index.html`, `static-demo.html` | Identical demo entry points |
| `assets/` | Hashed JavaScript and CSS build output |
| `manifest.json` | Web app metadata |
| `favicon.svg`, `icon.svg`, `icon-192.png`, `icon-512.png` | Browser and home-screen icons |

The application source, build tooling, and tests live in a private repository. Only built assets are mirrored here.

## Design notes

- **No backend dependency:** the demo runs entirely from these static files, so it does not rely on the rotating tunnel used by the live-backend build.
- **Stable URL:** GitHub Pages provides a durable HTTPS link that does not change when free tunnels rotate.
- **No credentials required:** there is nothing to configure — opening the URL is enough.

## Publishing and verification

From the private source tree:

```bash
pnpm static-demo:publish   # build, mirror assets here, enable GitHub Pages
pnpm static-demo:qa        # browser checks against the published URL
```

The last recorded QA run passed **15/15 browser checks**. The publish step force-pushes generated assets to `main`, so any manual edits to this repository are replaced on the next publish.

## Responsible use

This demo is for interface evaluation only. Do not attach it to a live backend, payment processor, or real-money service. Any future deployment with real accounts or funds requires separate licensing, security review, and regulatory compliance outside this repository.

## License

No `LICENSE` file is present here because this repository contains build output only. Licensing for the application source is documented in the private source repository.

## Quick start — 1 or 2 commands

No install is needed — this repository contains published build assets only. Open the demo at
<https://anya12forger12-max.github.io/gp-city-of-lights-demo/>.

---

## Merged source: Win2x

# Win2x — Laravel gaming platform snapshot

A Laravel application implementing a suite of casino-style mini-games — jackpot, wheel, crash, coin flip, battle, dice, and bomb — together with user accounts, social login, chat, promotions, an affiliate area, and an admin console.

> **Scope and legal note:** The codebase contains deposit and withdrawal routes and admin payout controls. This snapshot is for code study only. Do **not** deploy it for real money without the required licensing, KYC/AML controls, security review, and regulatory approval. No production deployment is implied or endorsed.

## Stack

- PHP `^8.3`, Laravel `^13.43`, Composer
- MySQL for persistence; Redis via `predis/predis` for cache/session/broadcasting
- Laravel Socialite with Facebook, Google, and VK providers
- `yajra/laravel-datatables-oracle` for admin tables, `anhskohbo/no-captcha` for verification
- PHPUnit and Mockery for tests

## Games and routes

`routes/web.php` is the best map of the app. Public game pages include:

| Page | Route | Controller |
| --- | --- | --- |
| Jackpot | `/` | `JackpotController@index` |
| Wheel | `/wheel` | `WheelController@index` |
| Crash | `/crash` | `CrashController@index` |
| Coin flip | `/coinflip` | `CoinFlipController@index` |
| Battle | `/battle` | `BattleController@index` |
| Dice | `/dice` | `DiceController@index` |
| Bomb | `/bomb` | `BombController@index` |

Authenticated users get betting endpoints (`/jackpot/newBet`, `/crash/newBet`, `/crash/cashout`, `/dice/play`, `/wheel/newBet`, `/battle/newBet`, and the bomb/coin-flip room flows), profile history, affiliate tools, promo activation, chat, exchange, deposit (`/pay`), and withdrawal (`/withdraw`).

An `/admin` group guarded by `auth` and an `access:admin` middleware covers users, settings, bonuses, promos, filters, withdrawals, fake-user controls, and chat moderation.

Social login is handled under `/auth/{provider}` and `/auth/callback/{provider}`.

## Quick start — 1 or 2 commands

```bash
./setup.sh          # install dependencies
./setup.sh run      # start the project (when a run target exists)
```

`setup.sh` detects this repository's build system and installs the right toolchain
dependencies. Use `./setup.sh test` to run the available checks. If a project has no
standard run target, the script prints the correct command from the sections above.

For this Laravel app, `setup.sh` runs `composer install` and `./setup.sh run` starts `php artisan serve`. To boot it manually:

```bash
cp .env.example .env
php artisan key:generate
php artisan migrate
php artisan serve
```

Configure `DB_*`, `REDIS_*`, and any mail/provider credentials in `.env` first. Never commit real credentials.

## Tests

`composer test` runs the PHPUnit suite under `tests/`. The included tests are a small smoke set (`ExampleTest`) plus `SocialProfileTest`; they do not require external services.

## Project layout

```
app/                Eloquent models (games, bets, users, payments) and service classes
app/Http/           controllers, middleware, requests
config/             Laravel configuration
database/           migrations, factories, seeds, and data.sql
public/             front-end assets and entry point
resources/          Blade views and front-end sources
routes/             web.php, api.php, channels.php, console.php
tests/              PHPUnit smoke tests
```

## Security notes

- `data.sql` no longer seeds an administrator account. The upstream dump contained a known bcrypt admin hash; that seed was removed. Register the first account and promote it explicitly by setting `is_admin = 1` on its `users` row.
- `.env.example` contains placeholders only. Replace all secrets locally and keep `.env` out of version control.
- The withdrawal and admin routes are privileged surfaces; review authorization middleware before exposing this app anywhere.

## License

There is no `LICENSE` file in this repository. `composer.json` declares `MIT` (the Laravel framework default), but no project-specific copyright or license notice is present, so confirm terms with the original authors before reuse.

## Historical notes

The original installation instructions (written in Russian, targeting PHP 7.2 and `betbase.gg`) are retained in the git history of `README.md`. They are outdated relative to this snapshot, which requires PHP 8.3 and Laravel 13, and they contain example passwords that must never be reused.
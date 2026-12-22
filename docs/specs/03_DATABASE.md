Database
Part of the OpenCode build docs. Read 00_MASTER_INSTRUCTIONS.md first. PostgreSQL schema per service and all Redis keys.
Rules
Each service owns its tables in its own Postgres schema (e.g. auth.users, wallet.wallets). No cross-service writes or joins.
Cross-service references are plain UUID columns (no foreign keys across schemas).
Money: NUMERIC(20,8). IDs: UUID v4. Timestamps: TIMESTAMPTZ UTC. Every table has created_at TIMESTAMPTZ DEFAULT now().
Migrations: node-pg-migrate, one folder per service, run automatically on deploy.
Balance changes: single transaction, SELECT ... FOR UPDATE, unique idempotency_key.
PostgreSQL Tables
Auth Service
users (
  id UUID PK,
  username VARCHAR UNIQUE,
  email VARCHAR UNIQUE NULL,
  phone VARCHAR UNIQUE NULL,
  password_hash VARCHAR,
  status VARCHAR,          -- active | suspended
  language VARCHAR,
  theme VARCHAR,
  avatar_url VARCHAR NULL,
  updated_at TIMESTAMPTZ
)

devices (
  id UUID PK,
  user_id UUID FK -> users.id,
  device_id VARCHAR,
  app_version VARCHAR,
  ip_address INET,
  last_seen_at TIMESTAMPTZ
)
INDEX devices(device_id)

sessions (
  id UUID PK,
  user_id UUID FK,
  device_id UUID FK -> devices.id,
  refresh_token_hash VARCHAR,
  expires_at TIMESTAMPTZ,
  revoked BOOLEAN DEFAULT false
)
Wallet Service
wallets (
  id UUID PK,
  user_id UUID UNIQUE,
  balance NUMERIC(20,8) CHECK (balance >= 0),
  currency VARCHAR,
  version INT
)

wallet_transactions (
  id UUID PK,
  wallet_id UUID FK -> wallets.id,
  type VARCHAR,   -- deposit | withdrawal | withdrawal_reversal | bet | bet_refund | payout | rakeback | referral_commission | adjustment
  amount NUMERIC(20,8),         -- signed: negative = debit
  balance_after NUMERIC(20,8),
  reference_type VARCHAR,       -- bet | payment | vip | referral | admin
  reference_id UUID,
  idempotency_key VARCHAR UNIQUE
)
INDEX wallet_transactions(wallet_id, created_at)
Game Service (Crash Engine + Provably Fair)
games (
  id SERIAL PK,
  code VARCHAR UNIQUE,   -- crash
  name VARCHAR,
  enabled BOOLEAN
)

server_seeds (
  id UUID PK,
  seed VARCHAR,          -- secret until revealed
  seed_hash VARCHAR,     -- SHA256(seed)
  revealed BOOLEAN DEFAULT false,
  revealed_at TIMESTAMPTZ NULL
)

user_seeds (
  id UUID PK,
  user_id UUID,
  server_seed_id UUID FK -> server_seeds.id,
  client_seed VARCHAR,
  nonce BIGINT DEFAULT 0,
  active BOOLEAN
)

game_rounds (
  id UUID PK,
  game_id INT FK -> games.id,
  round_number BIGINT,
  server_seed_id UUID FK -> server_seeds.id,
  seed_hash VARCHAR,
  crash_point NUMERIC(10,2),
  status VARCHAR,        -- waiting | running | crashed | settled
  started_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ
)
INDEX game_rounds(game_id, round_number)

bets (
  id UUID PK,
  user_id UUID,
  round_id UUID FK -> game_rounds.id,
  game_id INT FK -> games.id,
  amount NUMERIC(20,8),
  auto_cashout NUMERIC(10,2) NULL,
  cashout_multiplier NUMERIC(10,2) NULL,
  payout NUMERIC(20,8) DEFAULT 0,
  status VARCHAR,        -- placed | cashed_out | lost | cancelled
  client_seed VARCHAR,
  nonce BIGINT,
  idempotency_key VARCHAR UNIQUE,
  settled_at TIMESTAMPTZ
)
INDEX bets(user_id, created_at)
INDEX bets(round_id)
History Service (Game History & Bet Ledger)
bet_history (
  bet_id UUID PK,
  user_id UUID,
  round_id UUID,
  game VARCHAR,
  amount NUMERIC(20,8),
  multiplier NUMERIC(10,2) NULL,
  payout NUMERIC(20,8),
  status VARCHAR,          -- cashed_out | lost | cancelled
  placed_at TIMESTAMPTZ,
  settled_at TIMESTAMPTZ
)
INDEX bet_history(user_id, placed_at DESC)
Payment Service (Financial Integration Modules)
payments (
  id UUID PK,
  user_id UUID,
  direction VARCHAR,       -- deposit | withdrawal
  method VARCHAR,          -- crypto | fiat
  currency VARCHAR,
  amount NUMERIC(20,8),
  status VARCHAR,          -- pending | confirmed | awaiting_approval | approved | rejected | failed | completed
  provider VARCHAR,
  provider_ref VARCHAR,
  crypto_address VARCHAR NULL,
  tx_hash VARCHAR NULL,
  confirmations INT DEFAULT 0,
  destination JSONB NULL,  -- withdrawal destination details
  reviewed_by UUID NULL,
  updated_at TIMESTAMPTZ
)
INDEX payments(user_id, created_at)

crypto_addresses (
  id UUID PK,
  user_id UUID,
  coin VARCHAR,
  network VARCHAR,
  address VARCHAR UNIQUE
)

webhook_events (
  id UUID PK,
  provider VARCHAR,
  event_id VARCHAR UNIQUE,  -- dedupe provider retries
  payload JSONB,
  processed BOOLEAN DEFAULT false
)
VIP Club & Loyalty Service
vip_tiers (
  id SERIAL PK,
  name VARCHAR,
  level INT UNIQUE,
  min_wager NUMERIC(20,8),
  rakeback_percent NUMERIC(5,2),
  loyalty_coin_rate NUMERIC(5,2)
)

vip_progress (
  user_id UUID PK,
  tier_id INT FK -> vip_tiers.id,
  total_wagered NUMERIC(20,8) DEFAULT 0,
  rakeback_accrued NUMERIC(20,8) DEFAULT 0,
  loyalty_coins NUMERIC(20,8) DEFAULT 0,
  updated_at TIMESTAMPTZ
)

vip_tier_history (
  id UUID PK,
  user_id UUID,
  from_tier_id INT,
  to_tier_id INT
)

rakeback_claims (
  id UUID PK,
  user_id UUID,
  amount NUMERIC(20,8),
  idempotency_key VARCHAR UNIQUE
)
Refer & Earn Service
referral_codes (
  user_id UUID PK,
  code VARCHAR UNIQUE
)

referral_relations (
  id UUID PK,
  referrer_id UUID,
  referred_id UUID UNIQUE,
  tier_level INT,                -- 1 = direct, 2 = second level, ...
  commission_percent NUMERIC(5,2)
)
INDEX referral_relations(referrer_id)

referral_commissions (
  id UUID PK,
  referrer_id UUID,
  referred_id UUID,
  bet_id UUID,
  tier_level INT,
  amount NUMERIC(20,8),
  credited BOOLEAN DEFAULT false,
  UNIQUE(bet_id, referrer_id)
)
Asset / OTA Update Service
app_bundles (
  id SERIAL PK,
  version VARCHAR UNIQUE,     -- semver
  bundle_url VARCHAR,         -- CDN/object storage URL of zip
  checksum VARCHAR,           -- SHA-256 of zip
  min_native_version VARCHAR, -- minimum wrapper version required
  mandatory BOOLEAN,
  active BOOLEAN
)
Operator Risk & Admin Dashboard Service
admins (
  id UUID PK,
  email VARCHAR UNIQUE,
  password_hash VARCHAR,
  role VARCHAR,          -- superadmin | finance | risk | support
  totp_secret VARCHAR,   -- 2FA
  active BOOLEAN
)

risk_flags (
  id UUID PK,
  user_id UUID,
  type VARCHAR,          -- multi_account | shared_device | shared_ip | abnormal_win
  details JSONB,
  status VARCHAR,        -- open | reviewed | dismissed
  reviewed_by UUID FK -> admins.id NULL
)
INDEX risk_flags(status, created_at)

platform_config (
  key VARCHAR PK,        -- min_bet, max_bet, max_payout, house_edge, betting_window_ms,
                         -- withdrawal_approval_threshold, deposit_confirmations,
                         -- referral_depth, referral_percents, game_enabled.*
  value JSONB,
  updated_by UUID FK -> admins.id,
  updated_at TIMESTAMPTZ
)

admin_audit_log (
  id UUID PK,
  admin_id UUID FK -> admins.id,
  action VARCHAR,
  target_type VARCHAR,
  target_id UUID,
  details JSONB
)
Personalization Service
user_preferences (
  user_id UUID PK,                 -- gateway-injected identity; never a body field
  theme VARCHAR CHECK (dark|light|system),
  language VARCHAR CHECK (en|hi|te),
  region VARCHAR NULL,
  theme_intensity VARCHAR,
  animation_intensity VARCHAR,
  dashboard_density VARCHAR,
  accent VARCHAR,
  favorite_games JSONB,            -- array of catalog game codes
  favorite_categories JSONB,       -- explicit interests only
  muted_categories JSONB,
  notification_types JSONB,
  accessibility JSONB,             -- reducedMotion, highContrast, fontSize only
  personalization_enabled BOOLEAN DEFAULT true,
  recommendations_enabled BOOLEAN DEFAULT true,
  dashboard_layout JSONB,          -- widget id/visible/order only
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
)

activity_events (
  id UUID PK,
  user_id UUID,                    -- plain cross-schema UUID; no FK
  event_type VARCHAR CHECK (page_view|game_view|favorite_change|dashboard_change|search|preference_update|feature_engagement),
  path VARCHAR NULL,               -- path only: no query string or fragment
  game_code VARCHAR NULL,
  category VARCHAR NULL,
  result_count INT NULL,           -- search result count; never the search text
  feature_id VARCHAR NULL,
  created_at TIMESTAMPTZ DEFAULT now()
)
INDEX activity_events(user_id, created_at)
INDEX activity_events(created_at)
Redis Keys
API Gateway
| Key | Type | Purpose |
|---|---|---|
| ratelimit:{id} | String (TTL) | Request counter |
Auth Service
| Key | Type | Purpose |
|---|---|---|
| session:{sessionId} | String (TTL) | Active session → userId |
Game Service (Crash Engine + Provably Fair)
| Key | Type | Purpose |
|---|---|---|
| round:current:{game} | Hash | roundId, status, startedAt, seedHash |
| round:{id}:bets | Hash | betId → amount, autoCashout |
| round:{id}:exposure | String | Running liability |
| lock:round-leader | String (TTL) | Single round-runner election |
Realtime Gateway (WebSocket + Live Activity Ticker)
| Key | Type | Purpose |
|---|---|---|
| feed:all_bets | List (capped) | Recent bets snapshot |
| feed:live_wins | List (capped) | Recent wins snapshot |
| chat:lobby | List (capped, TTL) | Temporary lobby chat |
| Socket.io adapter keys | — | Cross-instance broadcast |
Shared
| Key | Type | Purpose |
|---|---|---|
| Redis Streams (one per event name) | Stream | Internal event bus (see 04_REALTIME_EVENTS.md) |
| Socket.io adapter keys | Pub/Sub | Cross-instance WebSocket broadcast |
Additions (required for a complete working app)
Auth Service — extra table
password_resets (
  id UUID PK,
  user_id UUID FK -> users.id,
  otp_hash VARCHAR,
  attempts INT DEFAULT 0,
  expires_at TIMESTAMPTZ,      -- 10 minutes
  used BOOLEAN DEFAULT false
)
History Service — denormalized username
Add username VARCHAR to bet_history (from event payload) for leaderboard and feed.
Extra Redis Keys
| Key | Type | Owner | Purpose |
|---|---|---|---|
| leaderboard:daily:{yyyymmdd} | Sorted Set (TTL 8d) | History | userId → total payout |
| leaderboard:weekly:{yyyyww} | Sorted Set (TTL 5w) | History | userId → total payout |
| user:name:{userId} | String (TTL 1d) | Realtime | Username cache for feed |
| chat:ratelimit:{userId} | String (TTL 3s) | Realtime | 1 message per 3s |
| otp:ratelimit:{login} | String (TTL 60s) | Auth | 1 OTP per minute |
| ws:online | Set | Realtime | Online userIds for stats |
| dlq:{event} | Stream | event-bus | Dead-letter events |
Seed Data (pnpm seed)
games: { code: 'crash', name: 'Crash', enabled: true }
vip_tiers: Bronze (0), Silver, Gold, Platinum, Diamond with thresholds/rates from config
platform_config: min_bet, max_bet, max_payout, house_edge (0.01), betting_window_ms (5000), tick_interval_ms (100), withdrawal_min, withdrawal_max, withdrawal_approval_threshold, deposit_confirmations, referral_depth, referral_percents, abnormal_win thresholds, shared_ip threshold
One superadmin from env SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD / SEED_ADMIN_TOTP_SECRET (operator-enrolled)
FILE: 04_REALTIME_EVENTS.md
Real-Time & Events
Part of the OpenCode build docs. Read 00_MASTER_INSTRUCTIONS.md first. The WebSocket protocol between app and server, and the internal event bus between services.
Part 1 — WebSocket (App ↔ Realtime Gateway)
Connection
- `wss://<host>/ws?token=<JWT>` — validate JWT on handshake, bind socket to `userId`
Socket.io with Redis adapter for horizontal scaling
Rooms: game:crash (all players), user:{userId} (private)
Heartbeat/ping every 25s; disconnect stale sockets
Client → Server Events
| Event | Payload | Action |
|---|---|---|
| bet:place | { roundId, amount, autoCashout?, idempotencyKey } | Forward to Game /internal/bets/place |
| bet:cashout | { betId } | Forward to Game /internal/bets/:id/cashout |
| bet:cancel | { betId } | Forward to Game /internal/bets/:id/cancel |
Server → Client Events
| Event | Room | Payload | Source |
|---|---|---|---|
| round:waiting | game:crash | { roundId, serverSeedHash, startsAt } | round.waiting |
| round:start | game:crash | { roundId, startedAt } | round.started |
| round:tick | game:crash | { roundId, multiplier, elapsedMs } | round.tick |
| round:crash | game:crash | { roundId, crashPoint } | round.crashed |
| bet:accepted | user | { betId, amount, balance } | Game response |
| bet:rejected | user | { reason } | Game response |
| bet:cashed_out | user | { betId, multiplier, payout, balance } | Game response |
| wallet:update | user | { balance } | wallet.updated |
| feed:all_bets | game:crash | { username, amount, multiplier?, payout? } | bet.placed / bet.settled |
| feed:live_wins | game:crash | { username, game, payout, multiplier } | bet.settled where payout > 0 |
Added Server → Client Events (required)
| Event | Room | Payload | Purpose |
|---|---|---|---|
| round:snapshot | socket (on connect/reconnect) | { roundId, status, serverSeedHash, startsAt?, startedAt?, multiplier?, myBets[] } | Join mid-round correctly |
| time:sync | socket | { serverTime } | Reply to client time:ping; client computes clock offset |
| feed:snapshot | socket (on connect) | { allBets[], liveWins[] } | Initial ticker rows |
| chat:snapshot | socket (on connect) | { messages[] } | Last 50 chat messages |
| chat:message | game:crash | { username, message, ts } | New chat message |
| server:reconnect | all (on shutdown) | {} | Client should reconnect now |
| session:revoked | user | {} | Force logout on client |
| error | socket | { code, message } | Uses API error codes |
Added Client → Server Events
| Event | Payload |
|---|---|
| time:ping | { clientTime } |
| chat:send | { message } (1–200 chars, trimmed, rate limited, HTML stripped) |
Acknowledgements
All client → server bet events use Socket.io acks: socket.emit('bet:place', payload, (res) => ...) where res = { ok: true, data } | { ok: false, error: { code, message } }. bet:accepted / bet:rejected are also emitted for other tabs/devices of the same user.
Admin Namespace /admin
Auth: admin JWT; roles risk/superadmin
exposure:update every 500ms during RUNNING: { roundId, multiplier, activeBets, totalStaked, liabilityNow, maxLiability }
stats:update every 5s: { onlineUsers, liveBets, depositsToday, withdrawalsToday }
risk:flag on new flag: { flagId, userId, type }
withdrawal:pending on new withdrawal awaiting approval
Transport Rules
Force transports: ['websocket'] on client and server (no polling)
round.tick goes through Redis Pub/Sub (not Streams) — high frequency, no persistence needed
All other events go through Redis Streams
Part 2 — Internal Event Bus (Service ↔ Service)
| Event | Publisher | Payload |
|---|---|---|
| user.registered | Auth | { userId, referralCode?, deviceId } |
| user.login | Auth | { userId, deviceId, ip } |
| round.waiting | Game | { roundId, game, serverSeedHash, startsAt } |
| round.started | Game | { roundId, startedAt } |
| round.tick | Game | { roundId, multiplier, elapsedMs } |
| round.crashed | Game | { roundId, crashPoint } |
| bet.placed | Game | { betId, userId, roundId, game, amount } |
| bet.settled | Game | { betId, userId, roundId, game, amount, multiplier, payout, status } |
| wallet.updated | Wallet | { userId, balance } |
| payment.confirmed | Payment | { paymentId, userId, direction, amount, currency } |
| withdrawal.reviewed | Admin | { paymentId, decision, adminId } |
| config.updated | Admin | { key, value } |
Producers & Consumers by Service
Auth Service — Events Published
user.registered, user.login
Wallet Service — Events
Consumes: user.registered
Publishes: wallet.updated
Game Service (Crash Engine + Provably Fair) — Events
Publishes: round.waiting, round.started, round.tick, round.crashed, bet.placed, bet.settled
Consumes: config.updated
Realtime Gateway (WebSocket + Live Activity Ticker) — Events Consumed
round.*, bet.placed, bet.settled, wallet.updated
History Service (Game History & Bet Ledger) — Events Consumed
bet.placed, bet.settled
Payment Service (Financial Integration Modules) — Events
Publishes: payment.confirmed
Consumes: withdrawal.reviewed, config.updated
VIP Club & Loyalty Service — Events
Consumes: user.registered (create progress row at base tier), bet.settled
Refer & Earn Service — Events
Consumes: user.registered, bet.settled, config.updated (depth, percentages)
Operator Risk & Admin Dashboard Service — Events
Consumes: user.registered, user.login, bet.placed, bet.settled, payment.confirmed
Publishes: withdrawal.reviewed, config.updated
Event Payload Additions
bet.placed and bet.settled include username
user.registered includes username
New event session.revoked { userId } published by Auth on suspend/logout-all/password reset; Realtime disconnects that user's sockets and emits session:revoked
Event Bus Rules
Redis Streams with one consumer group per service
Handlers are idempotent (dedupe by event id / business id)
Failed events retried 5 times, then moved to dlq:{event}
FILE: 05_SERVICE_LOGIC.md
Service Business Logic
Part of the OpenCode build docs. Read 00_MASTER_INSTRUCTIONS.md first. How each service behaves internally.
API Gateway
Functions
Route /v1/* to the correct internal service:
| Prefix | Target |
|---|---|
| /v1/auth, /v1/user | Auth Service |
| /v1/wallet | Wallet Service |
| /v1/payments | Payment Service |
| /v1/games | Game Service |
| /v1/history | History Service |
| /v1/vip | VIP Service |
| /v1/referral | Referral Service |
| /v1/app | Asset/OTA Service |
| /v1/admin | Admin & Risk Service |
Validate JWT on authenticated routes; inject X-User-Id and X-Device-Id headers downstream
Public routes (no JWT): /v1/auth/register, /v1/auth/login, /v1/auth/refresh, /v1/app/version, /v1/payments/webhook/*
Admin routes validate admin JWT with role claim
Rate limiting per user and per IP using Redis key ratelimit:{userId|ip} (TTL window)
Attach request ID to every request for tracing
CORS restricted to the SPA origin
Auth Service
Logic
Passwords hashed with bcrypt/argon2
Access token TTL 15 min, refresh token TTL 30 days, refresh tokens stored hashed and rotated on use
On register/login: upsert devices row, update last_seen_at, store IP
Suspended users cannot log in; existing sessions revoked on suspension
Store active session in Redis for fast validation
Wallet Service
Logic
Create wallet on user.registered
Every debit/credit in one DB transaction:
Check idempotency_key — if exists, return the original result
SELECT ... FROM wallets WHERE user_id = $1 FOR UPDATE
For debit: reject with INSUFFICIENT_FUNDS if balance < amount
Update balance, increment version
Insert wallet_transactions row with balance_after
Commit
After commit publish wallet.updated
No endpoint lets a client change balance directly
Game Service (Crash Engine + Provably Fair)
Round Lifecycle (single leader instance; use Redis lock lock:round-leader)
WAITING (betting window, configurable, e.g. 5s): create round, compute crash point, publish round.waiting with seed hash
RUNNING: publish round.started; emit round.tick every 100ms with multiplier = f(elapsedMs) (e.g. e^(k·t))
Process auto-cashouts when multiplier reaches each bet's auto_cashout
CRASHED: when multiplier ≥ crash point, publish round.crashed; mark remaining bets lost
SETTLED: credit payouts via Wallet, publish bet.settled for every bet
Bet Logic
Place: only in WAITING; call Wallet /internal/wallet/debit (type bet); on success insert bet, add to Redis round hash, update exposure, publish bet.placed
Cancel: only in WAITING; refund via Wallet (type bet_refund)
Cashout: only in RUNNING; use server time to compute multiplier; reject if round already crashed; payout = amount × multiplier; credit via Wallet (type payout)
Enforce min/max bet and max payout from platform_config (read via config.updated events)
Provably Fair
Before round: publish SHA256(serverSeed)
Outcome: HMAC_SHA256(serverSeed, clientSeed + ":" + nonce) → first 52 bits → crash point formula with configured house edge
Rotation reveals the previous server seed and creates a new one
Verify endpoint returns everything needed to recompute the result
Realtime Gateway (WebSocket + Live Activity Ticker)
Live Activity Ticker
Maintain capped Redis lists (e.g. last 50) for new clients joining
On connect, send snapshot of feed:all_bets and feed:live_wins
Batch feed broadcasts every 200–500ms to avoid flooding clients
Usernames masked partially (e.g. an***12)
Frontend renders with virtualized lists (render only visible rows)
Lobby Chat
Client event chat:send { message } → store in chat:lobby (capped, TTL) → broadcast chat:message { username, message, ts }
History Service (Game History & Bet Ledger)
Response Fields
timestamp, game type, bet amount, multiplier achieved, final payout, status, roundId
Logic
Consume bet.placed → insert row (status placed)
Consume bet.settled → update multiplier, payout, status, settled_at
Users can only read their own bets
Payment Service (Financial Integration Modules)
Crypto Layer
Provider adapter interface: createAddress(userId, coin, network), getTransaction(txHash), sendPayout(address, amount)
Implementation via Web3.js/ethers or external processing API
Reuse existing address per user+coin+network
Deposit confirmed when confirmations ≥ configured threshold → Wallet credit (type deposit)
Fiat Layer
Provider adapter interface: createCheckout(amount, currency, userId), verifyCallback(headers, body), sendPayout(destination, amount)
Redirect user to provider checkout URL
Credit wallet only after verified callback with status success
Withdrawal Flow
Validate amount against min/max from config
Debit Wallet immediately (type withdrawal) to lock funds
If amount ≥ manual-approval threshold → status awaiting_approval; else auto-process
Approved → provider payout → completed
Rejected/failed → Wallet credit (type withdrawal_reversal)
Security Rules
Verify webhook signatures (HMAC / provider public key); reject unsigned
Dedupe webhooks by event_id
Never trust amounts from the client for deposits; use provider-confirmed amount
All status transitions in DB transactions
VIP Club & Loyalty Service
Rule Engine
On every bet.settled (status not cancelled):
total_wagered += amount
rakeback_accrued += amount × house_edge × tier.rakeback_percent
loyalty_coins += amount × tier.loyalty_coin_rate
If total_wagered ≥ next tier min_wager → upgrade tier, insert vip_tier_history
Process in a DB transaction; make consumer idempotent by betId
Refer & Earn Service
Logic
On user.registered: generate unique code; if referralCode present, map relations:
Level 1: code owner → new user
Level 2..N: walk up referrer chain up to configured depth
Self-referral rejected (same user or same device ID)
Mapping is permanent; never updated after creation
On bet.settled: for each referrer in chain, commission = amount × commission_percent; insert row; batch-credit via Wallet (type referral_commission) on interval; mark credited
Asset / OTA Update Service
Logic
Return latest active bundle compatible with client's native version
Client flow: check → download zip → verify SHA-256 → extract → swap → reload
Only one active bundle per native-version range
Bundles served from object storage/CDN, not the service itself
Operator Risk & Admin Dashboard Service
Exposure Monitoring
Read round:{id}:exposure and round:{id}:bets from Redis
Compute potential liability at current multiplier
Push live updates to dashboard via admin WebSocket channel
Multi-Account Detection
On user.registered / user.login: query Auth /internal/devices/:deviceId/users
If >1 user on same device → flag shared_device
If >N users on same IP within window → flag shared_ip
On bet.settled: flag abnormal_win when win rate/payout exceeds configured thresholds
Rules
Every admin action writes admin_audit_log
Role-based access on every endpoint
Dashboard accessible only from internal network/VPN
Additions (required for a complete working app)
Auth — Password Reset
OTP: 6 digits, stored hashed, 10 min expiry, max 5 attempts, 1 request/min per login
Delivery via adapter interface sendOtp(destination, code) with a console/mock implementation for local
Reset revokes all sessions and publishes session.revoked
History — Leaderboard
On bet.settled with payout > 0: ZINCRBY leaderboard:daily:{date} payout userId and weekly equivalent
Endpoint reads top 50, joins usernames from bet_history, masks names
Realtime — Connection Lifecycle
Handshake: verify JWT, reject suspended, join user:{id} and game:crash, add to ws:online
Emit round:snapshot (from Redis round:current:crash + user's bets in round:{id}:bets), feed:snapshot, chat:snapshot
Batch feed events every 300ms
On disconnect: remove from ws:online when user has no other sockets
On SIGTERM: emit server:reconnect, stop accepting, drain 30s
Game — Timing
Tick interval from tick_interval_ms config
Multiplier formula m(t) = floor(100 * e^(0.00006 * t)) / 100 (t in ms) — same function implemented in packages/shared-types so the client can interpolate identically
Cash-out accepted if server-computed m(now) < crashPoint; the multiplier used is m(now) at server receipt time
Admin — User Detail Aggregation
GET /v1/admin/users/:id calls in parallel: Auth /internal/users/:id, Auth devices, Wallet balance + transactions, History bets, Payment payments, VIP status, open risk flags → one combined response. Partial failures return the section as null with an errors list.
Admin — Dashboard Stats
GET /v1/admin/dashboard aggregates Realtime /internal/stats, Game /internal/stats/live, Payment /internal/stats/today.

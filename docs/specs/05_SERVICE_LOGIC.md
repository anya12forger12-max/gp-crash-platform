# Service Business Logic

Part of the OpenCode build docs. Read [`00_shared_contracts.md`](00_shared_contracts.md) and [`../00_MASTER_INSTRUCTIONS.md`](../00_MASTER_INSTRUCTIONS.md) first. How each service behaves internally.


# API Gateway

## Functions

- Route `/v1/*` to the correct internal service:
  | Prefix | Target |
  |---|---|
  | `/v1/auth`, `/v1/user` | Auth Service |
  | `/v1/wallet` | Wallet Service |
  | `/v1/payments` | Payment Service |
  | `/v1/games` | Game Service |
  | `/v1/history` | History Service |
  | `/v1/vip` | VIP Service |
  | `/v1/referral` | Referral Service |
  | `/v1/app` | Asset/OTA Service |
  | `/v1/admin` | Admin & Risk Service |
- Validate JWT on authenticated routes; inject `X-User-Id` and `X-Device-Id` headers downstream
- Public routes (no JWT): `/v1/auth/register`, `/v1/auth/login`, `/v1/auth/refresh`, `/v1/app/version`, `/v1/payments/webhook/*`
- Admin routes validate admin JWT with role claim
- Rate limiting per user and per IP using Redis key `ratelimit:{userId|ip}` (TTL window)
- Attach request ID to every request for tracing
- CORS restricted to the SPA origin


# Auth Service

## Logic

- Passwords hashed with bcrypt/argon2
- Access token TTL 15 min, refresh token TTL 30 days, refresh tokens stored hashed and rotated on use
- On register/login: upsert `devices` row, update `last_seen_at`, store IP
- Suspended users cannot log in; existing sessions revoked on suspension
- Store active session in Redis for fast validation


# Wallet Service

## Logic

- Create wallet on `user.registered`
- Every debit/credit in one DB transaction:
  1. Check `idempotency_key` — if exists, return the original result
  2. `SELECT ... FROM wallets WHERE user_id = $1 FOR UPDATE`
  3. For debit: reject with `INSUFFICIENT_FUNDS` if balance < amount
  4. Update balance, increment version
  5. Insert `wallet_transactions` row with `balance_after`
  6. Commit
- After commit publish `wallet.updated`
- No endpoint lets a client change balance directly


# Game Service (Crash Engine + Provably Fair)

## Round Lifecycle (single leader instance; use Redis lock `lock:round-leader`)

1. **WAITING** (betting window, configurable, e.g. 5s): create round, compute crash point, publish `round.waiting` with seed hash
2. **RUNNING**: publish `round.started`; emit `round.tick` every 100ms with `multiplier = f(elapsedMs)` (e.g. `e^(k·t)`)
3. Process auto-cashouts when multiplier reaches each bet's `auto_cashout`
4. **CRASHED**: when multiplier ≥ crash point, publish `round.crashed`; mark remaining bets `lost`
5. **SETTLED**: credit payouts via Wallet, publish `bet.settled` for every bet

## Bet Logic

- Place: only in WAITING; call Wallet `/internal/wallet/debit` (type `bet`); on success insert bet, add to Redis round hash, update exposure, publish `bet.placed`
- Cancel: only in WAITING; refund via Wallet (type `bet_refund`)
- Cashout: only in RUNNING; use server time to compute multiplier; reject if round already crashed; payout = amount × multiplier; credit via Wallet (type `payout`)
- Enforce min/max bet and max payout from `platform_config` (read via `config.updated` events)

## Provably Fair

- Before round: publish `SHA256(serverSeed)`
- Outcome: `HMAC_SHA256(serverSeed, clientSeed + ":" + nonce)` → first 52 bits → crash point formula with configured house edge
- Rotation reveals the previous server seed and creates a new one
- Verify endpoint returns everything needed to recompute the result


# Realtime Gateway (WebSocket + Live Activity Ticker)

## Live Activity Ticker

- Maintain capped Redis lists (e.g. last 50) for new clients joining
- On connect, send snapshot of `feed:all_bets` and `feed:live_wins`
- Batch feed broadcasts every 200–500ms to avoid flooding clients
- Usernames masked partially (e.g. `an***12`)
- Frontend renders with virtualized lists (render only visible rows)

## Lobby Chat

- Client event `chat:send { message }` → store in `chat:lobby` (capped, TTL) → broadcast `chat:message { username, message, ts }`


# History Service (Game History & Bet Ledger)

## Response Fields

timestamp, game type, bet amount, multiplier achieved, final payout, status, roundId

## Logic

- Consume `bet.placed` → insert row (status placed)
- Consume `bet.settled` → update multiplier, payout, status, settled_at
- Users can only read their own bets


# Payment Service (Financial Integration Modules)

## Crypto Layer

- Provider adapter interface: `createAddress(userId, coin, network)`, `getTransaction(txHash)`, `sendPayout(address, amount)`
- Implementation via Web3.js/ethers or external processing API
- Reuse existing address per user+coin+network
- Deposit confirmed when confirmations ≥ configured threshold → Wallet credit (type `deposit`)

## Fiat Layer

- Provider adapter interface: `createCheckout(amount, currency, userId)`, `verifyCallback(headers, body)`, `sendPayout(destination, amount)`
- Redirect user to provider checkout URL
- Credit wallet only after verified callback with status success

## Withdrawal Flow

1. Validate amount against min/max from config
2. Debit Wallet immediately (type `withdrawal`) to lock funds
3. If amount ≥ manual-approval threshold → status `awaiting_approval`; else auto-process
4. Approved → provider payout → `completed`
5. Rejected/failed → Wallet credit (type `withdrawal_reversal`)

## Security Rules

- Verify webhook signatures (HMAC / provider public key); reject unsigned
- Dedupe webhooks by `event_id`
- Never trust amounts from the client for deposits; use provider-confirmed amount
- All status transitions in DB transactions


# VIP Club & Loyalty Service

## Rule Engine

On every `bet.settled` (status not cancelled):
1. `total_wagered += amount`
2. `rakeback_accrued += amount × house_edge × tier.rakeback_percent`
3. `loyalty_coins += amount × tier.loyalty_coin_rate`
4. If `total_wagered` ≥ next tier `min_wager` → upgrade tier, insert `vip_tier_history`
- Process in a DB transaction; make consumer idempotent by betId


# Refer & Earn Service

## Logic

- On `user.registered`: generate unique code; if `referralCode` present, map relations:
  - Level 1: code owner → new user
  - Level 2..N: walk up referrer chain up to configured depth
- Self-referral rejected (same user or same device ID)
- Mapping is permanent; never updated after creation
- On `bet.settled`: for each referrer in chain, `commission = amount × commission_percent`; insert row; batch-credit via Wallet (type `referral_commission`) on interval; mark `credited`


# Asset / OTA Update Service

## Logic

- Return latest active bundle compatible with client's native version
- Client flow: check → download zip → verify SHA-256 → extract → swap → reload
- Only one active bundle per native-version range
- Bundles served from object storage/CDN, not the service itself


# Operator Risk & Admin Dashboard Service

## Exposure Monitoring

- Read `round:{id}:exposure` and `round:{id}:bets` from Redis
- Compute potential liability at current multiplier
- Push live updates to dashboard via admin WebSocket channel

## Multi-Account Detection

- On `user.registered` / `user.login`: query Auth `/internal/devices/:deviceId/users`
- If >1 user on same device → flag `shared_device`
- If >N users on same IP within window → flag `shared_ip`
- On `bet.settled`: flag `abnormal_win` when win rate/payout exceeds configured thresholds

## Rules

- Every admin action writes `admin_audit_log`
- Role-based access on every endpoint
- Dashboard accessible only from internal network/VPN

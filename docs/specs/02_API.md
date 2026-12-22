API Reference
Part of the OpenCode build docs. Read 00_MASTER_INSTRUCTIONS.md first. Every REST endpoint in the platform.
Conventions
REST base path: /v1
Money columns: NUMERIC(20,8); never floats in code (use decimal library)
IDs: UUID v4
Timestamps: TIMESTAMPTZ, UTC
Every table: created_at TIMESTAMPTZ DEFAULT now()
Error format:
{ "error": { "code": "INSUFFICIENT_FUNDS", "message": "Balance too low" } }
- Pagination: `?cursor=<id>&limit=<n>` → `{ "items": [], "nextCursor": "..." }`
Idempotency: all balance-changing requests carry idempotencyKey
Gateway Routing & Auth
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
| /v1/support | Support Service |
| /v1/promotions | Promotions Service |
| /v1/personalization | Personalization Service |
| /v1/admin | Admin & Risk Service |
Validate JWT on authenticated routes; inject X-User-Id and X-Device-Id headers downstream
Public routes (no JWT): /v1/auth/register, /v1/auth/login, /v1/auth/refresh, /v1/auth/password/forgot, /v1/auth/password/reset, /v1/app/version, /v1/payments/webhook/*
The gateway forwards provider signature headers and the exact request bytes to `/v1/payments/webhook/*` so Payment can verify the HMAC over what the provider sent.
Admin routes validate admin JWT with role claim
Rate limiting per user **and** source IP using Redis key `ratelimit:{userId}:{ip}` (or `ratelimit:{ip}` when anonymous), with a fixed TTL window. Failed authentications are counted in a separate per-IP bucket so invalid-token floods cannot bypass budgets keyed on a verified user.
Attach request ID to every request for tracing
CORS restricted to the SPA origin
Endpoints by Service
Auth Service — Public Endpoints
| Method | Endpoint | Purpose |
|---|---|---|
| POST | /v1/auth/register | { username, email?/phone?, password, deviceId, appVersion, referralCode? } |
| POST | /v1/auth/login | { login, password, deviceId, appVersion } → access + refresh token |
| POST | /v1/auth/refresh | { refreshToken } → new token pair |
| POST | /v1/auth/logout | Revoke current session |
| GET | /v1/auth/me | Current user |
| GET | /v1/user/profile | Profile info |
| PATCH | /v1/user/profile | Update username/avatar |
| PATCH | /v1/user/settings | Update language/theme |
Auth Service — Internal Endpoints
| Method | Endpoint | Purpose |
|---|---|---|
| GET | /internal/users/:id | User lookup for other services |
| GET | /internal/devices/:deviceId/users | All users seen on a device (for Risk) |
| PATCH | /internal/users/:id/status | Suspend/activate (called by Admin) |
Wallet Service — Public Endpoints
| Method | Endpoint | Purpose |
|---|---|---|
| GET | /v1/wallet/balance | { balance, currency } |
| GET | /v1/wallet/transactions | Paginated list, filter by type |
Wallet Service — Internal Endpoints (service token required)
| Method | Endpoint | Body | Purpose |
|---|---|---|---|
| POST | /internal/wallet/debit | { userId, amount, type, referenceType, referenceId, idempotencyKey } | Debit (bet, withdrawal) |
| POST | /internal/wallet/credit | same | Credit (payout, deposit, rakeback, commission, refund) |
| GET | /internal/wallet/:userId | — | Balance lookup |
Game Service (Crash Engine + Provably Fair) — Public Endpoints
| Method | Endpoint | Purpose |
|---|---|---|
| GET | /v1/games | List enabled games |
| GET | /v1/games/instant | List registered engines with mode + auto-cashout support |
| POST | /v1/games/instant/:code/bets | Place and settle a casino instant-game bet (`slot`, `roulette`) |
| GET | /v1/games/crash/current | Current round state |
| GET | /v1/games/crash/rounds | Recent rounds with crash points |
| GET | /v1/games/fairness/seeds | Active client seed, server seed hash, nonce |
| POST | /v1/games/fairness/client-seed | Set new client seed |
| POST | /v1/games/fairness/rotate | Rotate server seed, reveal previous |
| GET | /v1/games/fairness/verify/:roundId | Seeds, nonce, result for verification |
Game Service (Crash Engine + Provably Fair) — Internal Endpoints (called by Realtime Gateway)
| Method | Endpoint | Body |
|---|---|---|
| POST | /internal/bets/place | { userId, roundId, amount, autoCashout?, idempotencyKey } |
| POST | /internal/bets/:id/cashout | { userId } |
| POST | /internal/bets/:id/cancel | { userId } |
History Service (Game History & Bet Ledger) — Public Endpoints
| Method | Endpoint | Purpose |
|---|---|---|
| GET | /v1/history/bets | Paginated ledger; filters game, status, from, to |
| GET | /v1/history/bets/:id | Single bet detail incl. round seed hash and link to verify |
Payment Service (Financial Integration Modules) — Public Endpoints
| Method | Endpoint | Purpose |
|---|---|---|
| POST | /v1/payments/deposit/crypto | { coin, network } → { address, qrData, paymentId } |
| POST | /v1/payments/deposit/fiat | { amount, currency, provider } → { redirectUrl, paymentId } |
| POST | /v1/payments/withdraw | { method, amount, currency, destination } → { paymentId, status } |
| GET | /v1/payments/:id | Payment status |
| GET | /v1/payments | User's payment list |
| POST | /v1/payments/webhook/crypto | Crypto provider callback |
| POST | /v1/payments/webhook/fiat | Fiat gateway callback |
Payment Service (Financial Integration Modules) — Internal Endpoints (called by Admin)
| Method | Endpoint | Purpose |
|---|---|---|
| GET | /internal/payments?status=awaiting_approval | Pending withdrawals |
| POST | /internal/payments/:id/approve | Execute payout via provider |
| POST | /internal/payments/:id/reject | Reject, refund balance |
VIP Club & Loyalty Service — Public Endpoints
| Method | Endpoint | Purpose |
|---|---|---|
| GET | /v1/vip/status | Tier, total wagered, progress % to next tier, rakeback accrued, loyalty coins |
| GET | /v1/vip/tiers | All tiers and benefits |
| POST | /v1/vip/rakeback/claim | Claim accrued rakeback → Wallet credit (type rakeback) |
Refer & Earn Service — Public Endpoints
| Method | Endpoint | Purpose |
|---|---|---|
| GET | /v1/referral/code | { code, link } (link carries code as tracking parameter for APK download) |
| GET | /v1/referral/stats | Referred count per tier, total commission earned |
| GET | /v1/referral/commissions | Paginated commission history |
Asset / OTA Update Service — Public Endpoints
| Method | Endpoint | Purpose |
|---|---|---|
| GET | /v1/app/version?current=<ver>&native=<ver> | { updateAvailable, version, bundleUrl, checksum, mandatory } |
Asset / OTA Update Service — Admin Endpoints (via Admin Service)
| Method | Endpoint | Purpose |
|---|---|---|
| POST | /internal/bundles | Register new bundle (upload zip to storage, store checksum) |
| PATCH | /internal/bundles/:id | Activate/deactivate (rollback) |
Operator Risk & Admin Dashboard Service — Endpoints (admin JWT + role check)
| Method | Endpoint | Role | Purpose |
|---|---|---|---|
| POST | /v1/admin/auth/login | — | Email + password + TOTP |
| GET | /v1/admin/dashboard | all | Active users, online sockets, live bets, deposits/withdrawals today |
| GET | /v1/admin/exposure | risk | Current round liability if all active bets cash out now |
| GET | /v1/admin/withdrawals?status=pending | finance | Pending withdrawals |
| POST | /v1/admin/withdrawals/:id/approve | finance | Approve → Payment internal approve |
| POST | /v1/admin/withdrawals/:id/reject | finance | Reject → Payment internal reject |
| GET | /v1/admin/risk/flags | risk | List flags |
| PATCH | /v1/admin/risk/flags/:id | risk | Mark reviewed/dismissed |
| GET | /v1/admin/users/:id | support | User detail: devices, bets, payments, wallet |
| PATCH | /v1/admin/users/:id/status | risk | Suspend/activate → Auth internal |
| GET | /v1/admin/config | superadmin | All config |
| PATCH | /v1/admin/config/:key | superadmin | Update value → publish config.updated |

Support Service — Public Endpoints (player; JWT via gateway, caller identity injected downstream)
| Method | Endpoint | Purpose |
|---|---|---|
| POST | /v1/support/tickets | Open a ticket: `{ subject, category, priority?, body }` → `{ ticket, messages }` (201) |
| GET | /v1/support/tickets | List the caller's own tickets → `{ tickets }` |
| GET | /v1/support/tickets/:id | Read one of the caller's own tickets with messages → `{ ticket, messages }` (404, not 403, for another user's ticket) |
| POST | /v1/support/tickets/:id/messages | Reply `{ body }` → `{ message }` (201); refused 422 once resolved/closed |

Support Service — Internal Endpoints (called by Admin & Risk via service token; agent RBAC family `support`/`risk`/`superadmin` enforced in admin-risk before forwarding)
| Method | Endpoint | Purpose |
|---|---|---|
| GET | /internal/tickets | Agent queue: `?status=&priority=&limit=` → `{ tickets }` |
| POST | /internal/tickets/:id/view | Record agent view + justification `{ justification }` → `{ ticket, messages }` |
| POST | /internal/tickets/:id/reply | Agent reply `{ body }` → `{ message }` (201); refuses 422 when resolved/closed; moves open → pending |
| POST | /internal/tickets/:id/assign | Assign `{ adminId }` → `{ ticket }` |
| PATCH | /internal/tickets/:id/status | `{ status, resolutionNote? }` → `{ ticket }`; resolve requires resolutionNote (400) |
| POST | /internal/tickets/:id/escalate | `{ note? }` → `{ ticket }`; ladder low→normal→high→urgent, past urgent refused 422 |

Personalization Service — Player Endpoints (JWT via gateway; identity injected downstream)
| Method | Endpoint | Purpose |
|---|---|---|
| GET | /v1/personalization/preferences | The caller's validated preferences, or documented defaults when no row exists |
| PATCH | /v1/personalization/preferences | Strict allowlist: theme, language, region, intensity/density/accent, favourite games/categories, muted notification types, accessibility flags, recommendation switches, dashboard layout |
| DELETE | /v1/personalization/preferences | Reset the caller's preferences to defaults |
| POST | /v1/personalization/events | Minimal allowlisted event: type, optional path (no query string), game code, category, result count, feature id; 120/hour per player by default |
| DELETE | /v1/personalization/data | Erase this service's preferences and events for the caller |
Strict schemas reject unknown fields. Search terms, credentials, authentication codes, payment data, bet amounts/outcomes, device fingerprints and sensitive attributes are never accepted. No route accepts a target user id; ownership comes only from the gateway's `X-User-Id`.

Personalization Service — Internal Endpoints (service token required)
| Method | Endpoint | Purpose |
|---|---|---|
| GET | /internal/analytics?days= | Aggregate counts only; 1–90 day window, default 30 |
| POST | /internal/retention | Purge events older than the configured retention window |

Added Endpoints (required for a complete working app)
All Services — Health
| Method | Endpoint | Purpose |
|---|---|---|
| GET | /health | Process alive (200) |
| GET | /ready | DB + Redis reachable (200/503) |
Auth Service — Account Recovery & Security
| Method | Endpoint | Purpose |
|---|---|---|
| POST | /v1/auth/password/forgot | { login } → sends 6-digit OTP via email/SMS provider adapter (always returns 200) |
| POST | /v1/auth/password/reset | { login, otp, newPassword } → revokes all sessions |
| POST | /v1/auth/password/change | { currentPassword, newPassword } (authenticated) |
| POST | /v1/auth/logout-all | Revoke all sessions of current user |
| GET | /v1/auth/sessions | List active sessions/devices |
History Service — Leaderboard
| Method | Endpoint | Purpose |  |
|---|---|---|---|
| GET | /v1/leaderboard?period=daily | weekly | Top 50 winners (masked username, total payout, best multiplier) |
| GET | /v1/leaderboard/top-wins?period=day | month | year | Top 50 individual settled crash wins in a rolling 1/30/365-day window (masked username, amount, multiplier, gross win, settledAt). Closed enums: an unknown period or non-integer `limit` outside 1–100 is `400 VALIDATION_ERROR`. Names are always masked and no `userId` is returned. Distinct from the aggregated leaderboard above. |
Internal Aggregation Endpoints (for Admin user detail + dashboard)
| Service | Endpoint | Returns |
|---|---|---|
| History | GET /internal/users/:id/bets?limit= | User's recent bets |
| Payment | GET /internal/users/:id/payments?limit= | User's payments |
| Wallet | GET /internal/wallet/:userId/transactions?limit= | User's ledger |
| Realtime | GET /internal/stats | { onlineSockets, onlineUsers } |
| Payment | GET /internal/stats/today | Deposits/withdrawals totals today |
| Game | GET /internal/stats/live | Current round, active bets count, total staked |
| OTA | GET /internal/bundles | List bundles |
Admin — OTA Bundles & Leaderboard
| Method | Endpoint | Role | Purpose |
|---|---|---|---|
| GET | /v1/admin/bundles | superadmin | List bundles → OTA internal |
| POST | /v1/admin/bundles | superadmin | Upload zip (multipart) → OTA internal |
| PATCH | /v1/admin/bundles/:id | superadmin | Activate/deactivate |
| GET | /v1/admin/audit-log | superadmin | Paginated audit log |
| GET | /v1/admin/personalization/analytics?days= | superadmin | Aggregate personalization counts from the service's internal analytics endpoint; writes a `PERSONALIZATION_ANALYTICS_VIEW` audit entry |
| GET | /v1/admin/operator/outbox | finance, superadmin | Read-only operator settlement outbox; 503 when bridge disabled |
| POST | /v1/admin/users/:id/logout-all | risk | Force logout (Auth internal) |

Optional operator bridge (17_OPERATOR_INTEGRATION.md) — service token, not a player JWT. This is the one service-token route under `/v1`; it is called directly on admin-risk by the operator/platform integration and is fail-closed unless `OPERATOR_INTEGRATION_ENABLED=true`:
| Method | Endpoint | Auth | Purpose |
|---|---|---|---|
| POST | /v1/operator/launch | `X-Service-Token` | Signed, short-lived launch assertion; `503 SERVICE_UNAVAILABLE` when disabled |

Gateway: add route /v1/leaderboard → History Service.
Error Codes (use exactly these)
| HTTP | Code | When |
|---|---|---|
| 400 | VALIDATION_ERROR | zod validation failed (include details) |
| 401 | UNAUTHORIZED | Missing/invalid/expired token |
| 401 | INVALID_CREDENTIALS | Wrong login/password |
| 403 | FORBIDDEN | Role not allowed |
| 403 | ACCOUNT_SUSPENDED | User suspended |
| 404 | NOT_FOUND | Resource missing |
| 409 | DUPLICATE | Username/email/phone taken |
| 409 | IDEMPOTENCY_CONFLICT | Same key, different payload |
| 422 | INSUFFICIENT_FUNDS | Balance too low |
| 422 | BET_WINDOW_CLOSED | Bet/cancel outside WAITING |
| 422 | ROUND_CRASHED | Cash-out after crash |
| 422 | BET_LIMIT | Outside min/max bet |
| 422 | WITHDRAWAL_LIMIT | Outside min/max withdrawal |
| 422 | INVALID_OTP | Wrong/expired/replayed OTP |
| 422 | MFA_REQUIRED | Account has TOTP enabled; resubmit login with a `code` |
| 429 | RATE_LIMITED | Too many requests (include retryAfter) |
| 503 | SERVICE_UNAVAILABLE | Downstream unavailable |

## Aviator Reference REST adapter (prompt 1)

The additional root-level `/v1` routes below are implemented by the API Gateway
and the Game/Wallet adapters. They use the same JWT/session checks and envelope
as the canonical routes, and are specified in `11_AVIATOR_REFERENCE_API.md`.

| Method | Endpoint | Purpose |
|---|---|---|
| GET | /v1/me | Player profile, currency, limits and settings |
| GET | /v1/rounds | Recent rounds, cursor-paginated |
| GET | /v1/rounds/:roundId | One settled round with revealed seed |
| GET | /v1/bets | Caller's bets, cursor-paginated |
| GET | /v1/bets/:betId | Caller's single bet (404 for another player) |
| GET | /v1/stats/top | Top wins by day/month/year |
| POST | /v1/fairness/verify | Recompute a crash point from seeds |
| GET | /v1/rules | Rules text, RTP and limits |
| PUT | /v1/settings | Sound, language, theme |
| POST | /v1/operator/launch | Signed operator session launch (sandbox) |
| GET | /v1/operator/rounds | Signed operator round report |
| GET | /v1/operator/players/:playerId/bets | Signed operator player report |
| GET/PUT | /v1/operator/limits | Signed per-player/currency limits |
| POST | /v1/operator/players/:playerId/block | Signed block/self-exclusion signal |
| GET/PUT | /v1/operator/config | Signed currencies/limits/RTP/features |
| POST | /v1/operator/freebets | Signed promotional free bet |
| POST | /v1/operator/wallet/balance | Signed sandbox wallet balance |
| POST | /v1/operator/wallet/debit | Signed sandbox wallet debit |
| POST | /v1/operator/wallet/credit | Signed sandbox wallet credit |
| POST | /v1/operator/wallet/rollback | Signed sandbox debit rollback |

Operator calls use `X-API-Key` or the prompt's `Authorization: Bearer` key,
plus `X-Timestamp` and a signature over the exact raw body. They fail closed
with `503` until `OPERATOR_API_KEY` and `OPERATOR_WEBHOOK_SECRET` are configured.
`mode: "real"` in a launch request is translated to the platform's play-money
`play` mode; no real-money path exists.

Deliverables
openapi.yaml per service, merged into docs/openapi.yaml served by the gateway at /docs

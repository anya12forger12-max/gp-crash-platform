# MASTER OPENCODE PROMPT: REST API CONTRACTS & GATEWAY ARCHITECTURE

> **Purpose:** Comprehensive OpenAPI 3.0 REST API specification, API Gateway routing contracts, error code standards, idempotency controls, and Fastify implementation rules across all platform microservices.

---

## 1. REST API DESIGN CONVENTIONS & RULES

```
Path Prefix: /v1
Data Formats: JSON (UTF-8)
Data Types:
  - Currency/Balance: NUMERIC(20,8) strings (e.g. "100.50000000"); NEVER JavaScript numbers/floats.
  - Identifiers: UUID v4 (e.g. "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d").
  - Timestamps: ISO 8601 UTC strings (`TIMESTAMPTZ`, e.g. "2026-09-23T15:00:00.000Z").
Idempotency:
  - All balance-changing POST/PATCH requests (`/bets/place`, `/withdraw`, `/deposit`) MUST send header:
    `Idempotency-Key: <UUIDv4>`
```

### Standard Error Envelope Format
All non-2xx HTTP responses must strictly adhere to the standardized error schema:

```json
{
  "error": {
    "code": "INSUFFICIENT_FUNDS",
    "message": "User wallet balance is insufficient to place this bet.",
    "details": [
      { "field": "amount", "issue": "Requested 100.00000000 exceeds available 45.50000000" }
    ]
  }
}
```

---

## 2. API GATEWAY ROUTING & AUTHENTICATION (`services/api-gateway`)

The API Gateway listens on **Port 8080** and routes incoming requests to downstream microservices based on URL prefix:

| Route Prefix | Target Service | Internal Port | Auth Required |
|---|---|---|---|
| `/v1/auth`, `/v1/user` | Auth Service | 3001 | Public / JWT |
| `/v1/wallet` | Wallet Service | 3002 | JWT |
| `/v1/games` | Game Service | 3003 | Public / JWT |
| `/v1/history`, `/v1/leaderboard` | History Service | 3005 | JWT |
| `/v1/payments` | Payment Service | 3006 | JWT / Public Webhook |
| `/v1/vip` | VIP Service | 3007 | JWT |
| `/v1/referral` | Referral Service | 3008 | JWT |
| `/v1/app` | OTA Update Service | 3009 | Public |
| `/v1/admin` | Admin & Risk Service | 3010 | Admin JWT + Role |

### Header Injection Rules
1. Gateway validates Bearer JWT on authenticated routes (`/v1/*`).
2. Gateway injects downstream headers:
   - `X-User-Id: <UUID>`
   - `X-Device-Id: <string>`
   - `X-User-Role: <player|admin|superadmin>`
   - `X-Request-Id: <UUID>` (generated if not present)

---

## 3. MASTER ENDPOINT REFERENCE PER SERVICE

### A. Auth Service (Port 3001)
- `POST /v1/auth/register`: `{ username, email?, phone?, password, deviceId, referralCode? }` → `{ user, accessToken, refreshToken }`
- `POST /v1/auth/login`: `{ login, password, deviceId }` → `{ user, accessToken, refreshToken }`
- `POST /v1/auth/refresh`: `{ refreshToken }` → `{ accessToken, refreshToken }`
- `POST /v1/auth/logout`: Revoke active session.
- `GET /v1/auth/me`: Fetch authenticated user profile.
- `POST /v1/auth/password/forgot`: `{ login }` → Send recovery OTP (returns 200).
- `POST /v1/auth/password/reset`: `{ login, otp, newPassword }` → Revokes all active sessions.

### B. Wallet Service (Port 3002)
- `GET /v1/wallet/balance`: Returns `{ balance: "100.50000000", bonus: "0.00000000", escrow: "0.00000000", currency: "COIN" }`.
- `GET /v1/wallet/transactions`: Paginated list of ledger transactions (`?cursor=<id>&limit=20&type=BET|WIN|DEPOSIT`).
- `POST /internal/wallet/debit` *(Service Token Required)*: `{ userId, amount, type, referenceType, referenceId, idempotencyKey }`
- `POST /internal/wallet/credit` *(Service Token Required)*: `{ userId, amount, type, referenceType, referenceId, idempotencyKey }`

### C. Game Service (Port 3003)
- `GET /v1/games/crash/current`: State of current round (`WAITING`, `RUNNING`, `CRASHED`), active multiplier, `serverSeedHash`.
- `GET /v1/games/crash/rounds`: Recent crash points history.
- `GET /v1/games/fairness/seeds`: Returns client seed, server seed hash, and nonce.
- `POST /v1/games/fairness/client-seed`: Set custom client seed string.
- `POST /v1/games/fairness/rotate`: Rotate server seed and reveal previous seed string.
- `GET /v1/games/fairness/verify/:roundId`: Returns exact seeds, nonce, and recalculated crash point for verification.

### D. Payment Service (Port 3006)
- `POST /v1/payments/deposit/crypto`: `{ coin: "USDT", network: "TRC20" }` → `{ address, qrCodeData, paymentId }`
- `POST /v1/payments/deposit/fiat`: `{ amount: "50.00", currency: "USD", provider: "p2p" }` → `{ paymentId, p2pOrder }`
- `POST /v1/payments/withdraw`: `{ method: "CRYPTO|P2P", amount: "100.00", destination: "..." }` → `{ paymentId, status: "PENDING" }`
- `POST /v1/payments/webhook/crypto`: Provider deposit callback handler (HMAC signature validated).
- `POST /v1/payments/webhook/fiat`: Provider fiat callback handler.

### E. History & Leaderboard Service (Port 3005)
- `GET /v1/history/bets`: Paginated list of user's past wagers and cashout outcomes.
- `GET /v1/leaderboard?period=daily|weekly`: Top 50 winners (`username`, `totalPayout`, `maxMultiplier`).

### F. VIP & Referral Services (Ports 3007 & 3008)
- `GET /v1/vip/status`: Returns current tier, total wagered, next tier progress %, and claimable rakeback.
- `POST /v1/vip/rakeback/claim`: Claims accrued rakeback into `USER_MAIN` wallet balance.
- `GET /v1/referral/code`: Returns referral code and direct tracking URL.
- `GET /v1/referral/stats`: Multi-tier referral count, total commissions earned, and active earnings pool.

### G. Asset & OTA Update Service (Port 3009)
- `GET /v1/app/version?current=<ver>&native=<ver>`: `{ updateAvailable: boolean, version: "1.2.5", bundleUrl: "...", checksum: "sha256...", mandatory: boolean }`

---

## 4. STANDARD HTTP STATUS & ERROR CODES MATRIX

| HTTP Status | Code | Trigger Scenario |
|---|---|---|
| `400` | `VALIDATION_ERROR` | Request body failed Zod schema validation. |
| `401` | `UNAUTHORIZED` | Missing, invalid, or expired JWT access token. |
| `401` | `INVALID_CREDENTIALS` | Login password or TOTP verification failed. |
| `403` | `FORBIDDEN` | Admin role insufficient for requested operation. |
| `403` | `ACCOUNT_SUSPENDED` | User account frozen by risk/compliance engine. |
| `404` | `NOT_FOUND` | Requested resource ID does not exist. |
| `409` | `DUPLICATE` | Username, email, or device ID already registered. |
| `409` | `IDEMPOTENCY_CONFLICT` | Same `Idempotency-Key` re-sent with different payload. |
| `422` | `INSUFFICIENT_FUNDS` | Wallet balance lower than requested debit/bet amount. |
| `422` | `BET_WINDOW_CLOSED` | Bet submitted outside the `WAITING` round state window. |
| `422` | `ROUND_CRASHED` | Cash-out requested after crash multiplier was reached. |
| `429` | `RATE_LIMITED` | Request rate limit exceeded (includes `Retry-After` header). |
| `503` | `SERVICE_UNAVAILABLE` | Downstream microservice or database connection down. |

---

## 5. DEFINITION OF DONE FOR API SYSTEM

1. **Schema Validation**: Fastify plugins validate every input body and query param with Zod schemas, returning `400 VALIDATION_ERROR` on mismatch.
2. **Gateway Verification**: `services/api-gateway` correctly blocks unauthenticated requests, handles rate-limiting windows in Redis, and passes `X-User-Id` downstream.
3. **Idempotency Enforcement**: Re-submitting a debit or payout request with the same `Idempotency-Key` returns the cached response without duplicate execution.
4. **OpenAPI Generation**: Consolidated OpenAPI 3.0 JSON is generated and accessible at `http://localhost:8080/docs`.

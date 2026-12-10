# 11 — Aviator Reference API adapter

This spec implements prompt 1 (`Aviator-Style Crash Game API Design.pdf`) as an
**adapter** over the existing platform. It never replaces the canonical
colon-delimited socket contract in `04_REALTIME_EVENTS.md`, and it never touches
`apps/aviator-crash` (see `00_shared_contracts.md` §Compatibility boundary).
The executable contract lives in `packages/shared-types/src/aviator.ts`.

## Four interfaces

| Interface | Surface | Owner | Notes |
|---|---|---|---|
| Player realtime | Socket.IO with opt-in `?v=1` and `t`-typed frames | `services/realtime` | Canonical `round:*`/`bet:*` frames stay on for existing clients. |
| Player REST | `/v1/me`, `/v1/rounds`, `/v1/bets`, `/v1/stats/top`, `/v1/fairness/verify`, `/v1/rules`, `/v1/settings` | `services/api-gateway` → `services/game` adapter | Gateway keeps JWT/session/rate-limit checks and wraps results in the platform envelope. |
| Operator wallet (provider → operator) | Signed `/v1/operator/wallet/{balance,debit,credit,rollback}` sandbox | `services/api-gateway` → `services/wallet` adapter | Settles the fictional internal ledger only. No external provider is contacted. |
| Operator integration (operator → provider) | Signed `/v1/operator/{launch,rounds,players/:id/bets,limits,players/:id/block,config,freebets}` | `services/api-gateway` | API key + HMAC + timestamp + IP allowlist where configured. |

A fifth, internal admin API already exists under `/v1/admin/*`.

## Versioning and compatibility

- REST uses `/v1`; sockets opt in with `?v=1` and may also send `v: 1` in a frame.
- Additive optional fields and new frame types remain within v1. Unknown fields
  and unknown `t` values are ignored by clients.
- Breaking changes require `/v2`; no `/v2` route exists yet.
- The prompt's two-decimal money examples are projected onto the platform's
  8-decimal string form (`"100.00"` → `"100.00000000"`). No JS float is used.

## Socket frames

Client: `bet`, `cancel_bet`, `cashout`, `auto_start`, `auto_stop`, `chat`,
`ping`. Every request carries `reqId`; `ping` carries `ts`. The server echoes
`reqId` in `bet_ok`/`bet_err`, `cashout_ok`/`cashout_err`, and `ok` (the additive
ack for cancel/auto/chat).

Server: `snapshot`, `round_start`, `betting_closed`, `tick`, `crash`, `bet_ok`,
`bet_err`, `cashout_ok`, `cashout_err`, `balance`, `feed`, `chat_msg`, `error`,
`pong`, `ok`, `auto_stopped`.

- `snapshot` is sent on every connect/reconnect, before any other v1 frame. It
  contains the current round, server time, balance, live bets, recent history
  and limits. An in-flight `crashPoint` is never disclosed.
- `cashout_ok.mult` is the multiplier the server actually paid, which may be
  lower than the last tick the client displayed.
- A repeated `reqId` returns the cached original frame, per socket/user.
- `snapshot.myBets[].status` and every settlement fold use the reference
  vocabulary `placed | won | lost | void`, never the internal
  `cashed_out`/`cancelled` names.
- `ping` every 15 s; a connection silent for 45 s is closed (`STALE_SOCKET_MS`
  stays 60s for canonical sockets only). `pong` echoes `ts` and adds
  `serverTime` for clock offset estimation.
- A `crash` frame carries `seed` only when the engine published one; the settled
  round REST view is the authoritative source for verification. V1 sockets use
  their own per-connection intent budget, and `cancel_bet` calls the same Game
  cancellation path as a canonical socket before acknowledging.
- Reconnect uses client backoff and always ends with a fresh `snapshot`.

## Engine phase mapping

The platform engine stores `waiting | running | crashed | settled`. Its
`waiting` phase is the betting window, so it is exposed as `BETTING`; `running`
is `FLYING`, `crashed` is `CRASHED`, and the brief post-crash settle step is
`SETTLING`. No active round is exposed as `WAITING`; a gap with no current round
is `WAITING`. This mapping is centralised in `aviatorStateFromPlatform`.

## REST details

- Cursors are opaque base64url JSON bound to a collection:
  `{ v: 1, kind: "rounds"|"bets"|"top", id, createdAt? }`. A cursor from a
  different collection is rejected rather than silently misapplied. `limit`
  defaults to `50` and is capped at `100`, matching `00_shared_contracts.md`.
- `GET /v1/rounds` accepts optional `from`/`to` bounds. Both are inclusive
  ISO-8601 instants with a timezone (`2026-01-01T00:00:00.000Z`); date-only,
  impossible calendar dates and `from > to` are `422`, never a database error.
- `GET /v1/rounds/{roundId}` reveals `serverSeed` and `crashPoint` only for a
  settled round. Never for an active one.
- `GET /v1/bets/{betId}` is bound to the JWT subject. Another player's bet is
  `404 NOT_FOUND`, not `403`.
- `POST /v1/fairness/verify` uses `hmac-sha256-v1`, the platform's existing
  `computeCrashPoint` formula, and returns the recomputed 2dp crash point plus
  the seed hash. Prompt 1's illustrative `edge = 0.03` is not adopted; the
  platform house edge is configuration, default `0.01`.
- `PUT /v1/settings` accepts `{ sound, language, theme }`. It is stored by the
  Game adapter's Redis-backed reference settings surface, not the auth service:
  auth's settings schema has no `sound` field, and adding one would change the
  canonical `/v1/user/settings` contract. See `DECISIONS.md`.

## Signed operator calls

- Headers: `X-API-Key` (or the prompt's `Authorization: Bearer <operator_api_key>`),
  `X-Timestamp` (epoch ms), `X-Signature` (hex HMAC-SHA256).
- The signature covers the exact raw request bytes and the timestamp:
  `HMAC_SHA256(secret, `${timestamp}.${rawBody}`)`. Re-serialising JSON invalidates
  it. Requests outside a 5-minute clock window are rejected.
- Balance-changing calls carry `txId` (or the socket `reqId` translated to a
  stable tx id) and are idempotent. A replay returns the original result, never
  a second ledger movement. A differing payload on the same key is
  `IDEMPOTENCY_CONFLICT`.
- `rollback` of an unknown debit is recorded as success so a late debit cannot
  be applied afterwards.
- `demo` mode never reaches the wallet. `PLAYER_BLOCKED` is enforced before any
  money movement.
- Secrets come from env (`OPERATOR_API_KEY`, `OPERATOR_WEBHOOK_SECRET`), are
  never logged, and are compared in constant time. `OPERATOR_IP_ALLOWLIST` is
  empty by default; it adds source restriction without changing the separately
  fail-closed admin edge allowlist.
- `POST /v1/operator/launch` returns an opaque, Redis-backed 5-minute ticket as
  `launch` (the same 32-hex value is carried in `launchUrl` and returned in
  `expiresAt`). The prompt's illustrative short-lived JWT would create a second credential
  type with no redemption path here; the SPA redeems the ticket through its
  normal auth flow instead. `mode: "real"` is translated to `play` and never
  enables a real-money path.

## Error model

Aviator REST/socket responses use the prompt's codes (`NOT_IN_BETTING_PHASE`,
`BET_LIMIT_EXCEEDED`, `WALLET_UNAVAILABLE`, …). The platform envelope keeps
`request_id`/`success`; `error.details.platformCode` carries the canonical
`ERROR_CODES` value from `02_API.md` so downstream metrics keep one vocabulary.
Every error also carries `error.requestId`, the same value as `request_id`; a
direct service call without the gateway header mints one rather than sending
an empty string. Status codes follow the shared matrix in `02_API.md`, with the
Aviator reference matrix taking precedence on this adapter surface — a low
balance is `402`. Socket errors use the same codes inside `bet_err`,
`cashout_err` or `error`.

## Rate limits

| Surface | Budget |
|---|---|
| Socket connect | few per minute per player |
| Bet messages | a few per second per player |
| Chat | one message every 1–2 s |
| REST reads | tens per minute per player |
| Operator calls | per-operator quota with burst allowance |

The gateway's existing Redis limiter enforces HTTP budgets; the realtime
service enforces socket budgets with the same canonical `RATE_LIMITED` code and
a `retryAfter` hint. Repeated violations produce a temporary block.

## Sandbox and verification

- Deterministic seeds, accelerated rounds and a fake operator wallet are
  available in tests without touching a live stack.
- Contract tests cover debit/credit/rollback idempotency, stale signatures and
  reqId replay.
- A recorded round can be replayed from its seed through `computeCrashPoint` to
  confirm the published crash point.

## End-to-end bet sequence

1. Client sends `bet` with a fresh `reqId`.
2. Realtime authenticates and forwards to Game `/internal/bets/place`.
3. Game validates phase, limits and panel, then debits via Wallet.
4. Wallet applies the movement idempotently and returns the new balance.
5. Game records the bet and emits `bet_ok` + `balance`.
6. Betting closes (`betting_closed`) and flight ticks stream to all clients.
7. Client sends `cashout`; Game applies the server ordering rule and credits via
   Wallet, then emits `cashout_ok` + `balance`.
8. After the crash the seed is revealed (`crash`) and the round appears in
   `/v1/rounds/{roundId}` for independent verification.

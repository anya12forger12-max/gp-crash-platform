# 17 — Operator Integration Bridge

Part of the OpenCode build docs. Read `00_shared_contracts.md`, `02_API.md`,
`05_SERVICE_LOGIC.md` and `AGENTS.md` first. This spec is the *only* source of
truth for the provider→operator surface; the five Aviator PDFs in the workspace
are illustrative reference designs, not executable contracts.

## 1. Scope and invariants

The platform acts as **provider**. The internal Wallet Service remains the
only writer of player balances (`AGENTS.md`). The bridge is an **opt-in
settlement notification rail**: it reports bet debits, credit settlements and
rollbacks to an operator, but it never mutates a wallet, never decides a game
outcome, and never grants or removes session access.

Hard invariants:

- `OPERATOR_INTEGRATION_ENABLED=true` is required for every bridge route and
  for outbox enqueueing. Any other value is fail-closed: launch returns the
  canonical `SERVICE_UNAVAILABLE` envelope and no row is written.
- All money is an 8-decimal **string** validated by `decimal.js`. Identifiers
  are UUIDv4. All HTTP bodies use the canonical `/v1` success and error
  envelopes from `02_API.md` and `packages/shared-types`.
- No provider integer round ids, real-money rails, `/media`, `/videos` or
  `/audio` assets are introduced.
- The bridge is additive: removing it entirely leaves gameplay, wallet, auth,
  realtime and history byte-identical.
- External inputs are listed in `docs/TODO_HUMAN.md` §G. Missing secrets, URLs
  or policy decisions keep the bridge disabled; they are never guessed.

## 2. Configuration

Validated by `packages/config` with zod, defaulting to disabled:

| Env | Default | Meaning |
|---|---|---|
| `OPERATOR_INTEGRATION_ENABLED` | `false` | Master switch; exact string `true` enables |
| `OPERATOR_ID` | — | Operator identifier in launch tokens |
| `OPERATOR_CALLBACK_BASE_URL` | — | HTTPS base for settlement callbacks |
| `OPERATOR_LAUNCH_SECRET` | — | HMAC secret for launch token signature |
| `OPERATOR_CALLBACK_SECRET` | — | HMAC secret for outbound callback signature |
| `OPERATOR_LAUNCH_TTL_SECONDS` | `60` | Launch token lifetime |
| `OPERATOR_CALLBACK_MAX_ATTEMPTS` | `5` | Outbox retry ceiling |
| `OPERATOR_CALLBACK_BACKOFF_MS` | `1000` | Base exponential backoff |
| `OPERATOR_LAUNCH_RETURN_URL` | — | Allowed post-session return URL |
| `OPERATOR_LAUNCH_URL` | — | HTTPS operator page that receives the launch token |
| `OPERATOR_AUDIT_ADMIN_ID` | — | Existing UUID admin id used for dispatcher-failure audit rows |

Enabling requires both URLs, both secrets, `OPERATOR_ID` and
`OPERATOR_AUDIT_ADMIN_ID`; a partial configuration is a startup error, never a
partially enabled bridge. Production requires HTTPS for both the callback base
and the launch URL. The audit id is an existing admin account chosen by finance
for the bridge's system-generated failure entries; it grants no new role.

## 3. Signed launch

`POST /v1/operator/launch` — service-to-service, using the existing
`SERVICE_TOKEN` header (the same trust boundary as other internal routes).

Request: `{ userId: UUID, returnUrl?: string, sessionId?: UUID }`.
Response: `{ launchToken: string, expiresAt: ISO8601, launchUrl: string }`.

`launchToken` is `base64url(payload).base64url(HMAC-SHA256(payload, OPERATOR_LAUNCH_SECRET))`
where payload is `{ sub, operatorId, iat, exp, jti, nonce }`. `jti` is a UUIDv4
single-use nonce enforced with a Redis `SET NX EX` key equal to the token TTL.
`returnUrl` must match `OPERATOR_LAUNCH_RETURN_URL` exactly; an unmatched or
missing value is rejected with `VALIDATION_ERROR`. `launchUrl` is
`OPERATOR_LAUNCH_URL` with the token in the URL **fragment**
(`#launch=<token>`), not the query string, so a short-lived single-use token is
not copied into server access logs or referrers. This is a deliberate
ambiguity resolution: the PDFs do not define the launch transport and an iframe
`postMessage` bridge is explicitly out of scope.

The token carries no money, role or game-state claims. It is a launch
assertion only and does not replace the player's JWT.

## 4. Settlement callbacks (outbound)

Events are enqueued after the authoritative wallet/game transaction commits,
never before. Ordering per `betId` is guaranteed by the outbox primary key.

| Event | Trigger | Amount |
|---|---|---|
| `debit` | bet accepted | `amount`, 8dp string |
| `credit` | cash-out or win settlement | payout, 8dp string |
| `rollback` | bet cancelled/voided | original `amount`, 8dp string |

Callback body:

```json
{
  "type": "debit|credit|rollback",
  "eventId": "<UUIDv4>",
  "betId": "<UUIDv4>",
  "roundId": "<UUIDv4>",
  "userId": "<UUIDv4>",
  "amount": "10.00000000",
  "occurredAt": "2026-11-28T00:00:00.000Z"
}
```

`POST {OPERATOR_CALLBACK_BASE_URL}/wallet/{type}` headers:

- `Idempotency-Key: <eventId>` (also the outbox idempotency key)
- `X-Operator-Event-Id: <eventId>`
- `X-Operator-Signature: t=<unix seconds>,v1=<hex HMAC>`
- Signature base is `${t}.${raw JSON body}`, using `OPERATOR_CALLBACK_SECRET`.

Any 2xx is success. 408/429/5xx and network errors are retryable; 4xx other
than 408/429 is terminal and dead-letters the row. Attempts are capped at
`OPERATOR_CALLBACK_MAX_ATTEMPTS` with exponential backoff from
`OPERATOR_CALLBACK_BACKOFF_MS`. Replays reuse the same `eventId`, so a
duplicate delivery is a no-op at the operator.

## 5. Outbox and reconciliation

Migration `XXXX_operator_outbox` creates `operator_outbox`:

- `id UUID PRIMARY KEY` (also `eventId`)
- `bet_id UUID NOT NULL`, `round_id UUID NOT NULL`, `user_id UUID NOT NULL`
- `type TEXT NOT NULL CHECK (type IN ('debit','credit','rollback'))`
- `amount NUMERIC(20,8) NOT NULL`
- `payload JSONB NOT NULL`
- `idempotency_key TEXT NOT NULL UNIQUE`
- `status TEXT NOT NULL CHECK (status IN ('pending','delivered','dead'))`
- `attempts INT NOT NULL DEFAULT 0`
- `next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- `last_error TEXT`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`

Admin read-only surface (existing admin JWT + role guard):
`GET /v1/admin/operator/outbox?status=&cursor=` returns the canonical
paginated envelope with amount strings. There is no admin retry/replay action;
recovery is an operator-side idempotent replay or a human-run job.

Dispatcher failures append to the existing hash-chained audit log with action
`OPERATOR_CALLBACK_FAILED`, attributed to `OPERATOR_AUDIT_ADMIN_ID`; no separate
audit chain is introduced. Enqueueing is driven by the existing internal
`bet.placed` / `bet.settled` events after the game/wallet commit. A re-delivered
event reuses a deterministic UUIDv4-shaped `eventId`, so the outbox's unique
idempotency key prevents a second notification.

## 6. Testing

- Sign/verify round trip and tamper rejection for launch tokens and callbacks.
- TTL expiry, `jti` replay rejection, `returnUrl` mismatch.
- Fail-closed with the bridge disabled: no token, no outbox row, no network.
- Retry classification, attempt cap, idempotency-key stability and dead-letter.
- Amount remains an 8dp string end to end; no float enters `payload`.
- Disabled/unconfigured bridge never changes wallet, auth or game state.

Tests use injected clock, Redis and HTTP fakes; no external network or real
operator endpoint is contacted. See `08_TESTING.md` for the gate chain.

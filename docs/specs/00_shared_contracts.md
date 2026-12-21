# 00 — Shared Contracts

This is the index of cross-cutting contracts every service and client must obey.
It exists so `AGENTS.md` has a single stable file to point at; the numbered
specs remain authoritative for the details of their own domain, and
`packages/shared-types` is the executable form of everything below. When code
and prose disagree, change the prose in the same commit as the code.

## Source of truth

| Contract | Executable definition | Detailed prose |
|---|---|---|
| Money, decimal validation | `packages/shared-types/src/money.ts`, `money-validation.ts` | `02_API.md`, `03_DATABASE.md` |
| Error codes and envelopes | `packages/shared-types/src/errors.ts` | `02_API.md` §Conventions |
| REST request/response shapes | `packages/shared-types/src/api.ts` | `02_API.md` |
| Socket frames | `packages/shared-types/src/ws.ts` | `04_REALTIME_EVENTS.md` |
| Internal event stream | `packages/shared-types/src/events.ts` | `04_REALTIME_EVENTS.md` |
| Fairness and multiplier | `packages/shared-types/src/fairness.ts` | `05_SERVICE_LOGIC.md` |
| Reference Aviator adapter (prompt 1) | `packages/shared-types/src/aviator.ts` | `11_AVIATOR_REFERENCE_API.md` |
| Aviator-style frontend design (prompt 4) | `apps/web/src/features/crash/`, `packages/ui/src/tokens.css` | `14_FRONTEND_DESIGN.md` |
| Reference architecture (prompt 5) | `packages/shared-types/src/{aviator,ws,fairness}.ts`, service owners in §3 | `15_REFERENCE_ARCHITECTURE.md` |
| Cinematic motion engine | `packages/ui/src/motion.ts`, `packages/ui/src/motion.css`, `apps/web/src/motion/` | `16_MOTION_ENGINE.md` |
| Admin RBAC / audit | `packages/shared-types/src/admin.ts` | `10_AUDIT.md`, admin security prompt |
| Env validation | `packages/config/src` | `09_DEPLOYMENT.md` |
| Operator settlement bridge | `packages/shared-types/src/operator.ts` | `17_OPERATOR_INTEGRATION.md` |
| PDF-compatible additive UX | `apps/web/src` (existing components only) | `18_PDF_COMPAT_UX.md` |

## Identifier and time rules

- Entity ids are UUID v4 (`idSchema`); the one exception is the legacy Aviator
  compatibility surface, whose ids and display names are opaque strings owned
  by the adapter.
- All persisted timestamps are `TIMESTAMPTZ`, stored in UTC, and serialised as
  ISO-8601 strings on the wire.
- Every table carries `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.

## Money

- Money is an 8-decimal string on the wire and `NUMERIC(20,8)` in Postgres.
  Never use a JS `float` for an amount; use `Decimal` from `shared-types`.
- The canonical regex is strictly positive, at most 12 integer digits and 8
  fractional digits. Use `moneySchema` (or `nonNegativeMoneySchema` where zero
  is meaningful) at every ingress rather than writing a new validator.
- Only Wallet Service writes balances. Every other service debits/credits via
  its internal API and passes a stable `idempotencyKey`.
- The crash multiplier is `floor(100 * e^(0.00006 * elapsedMs)) / 100`, computed
  server-side; `target`/`endTarget` from a client is a preference, never the
  authoritative payout.

## HTTP contract

- REST base path is `/v1`; gateway routes by the first path segment (see
  `ROUTE_MAP` in `services/api-gateway/src/app.ts`). `/api/*` and `/socket.io`
  are the fixed legacy Aviator compatibility surface, not a wildcard proxy.
- Success: `{ request_id, success: true, data }`. Failure:
  `{ request_id, error: { code, message, details?, retryAfter? } }`. Use the
  constants in `ERROR_CODES`; do not invent a synonym for an existing code.
- Pagination is `?cursor=<id>&limit=<n>` (max 100, default 50) returning
  `{ items, nextCursor }`.
- All balance-changing requests require an idempotency key. A replay must
  return the original result, not a second ledger movement.
- The gateway attaches a request id, validates the JWT, and forwards
  `X-User-Id`, `X-Device-Id` and `X-Session-Id` downstream. Admin routes use a
  separate admin JWT and keep the bearer token intact for IP binding. Service
  tokens are for machine-to-machine `/internal/*` routes only.
- A signed token is not a live session: the gateway checks `session:{sid}`
  existence, and Auth refuses non-active users. Revocation (logout-all,
  suspension, password reset) also emits `session.revoked` so realtime drops
  that user's sockets.
- Client IPs are resolved from `X-Forwarded-For` only when the immediate peer
  is in `TRUSTED_PROXY_IPS`; never trust a chain supplied by an untrusted peer.
- Critical admin financial actions (withdrawal decisions, config writes, OTA
  bundle publish/activation) require a fresh TOTP step-up via `X-Totp`.
- Per-player history reads are bound to the JWT subject, never to a public
  display name.

## Event contract

- Internal events use dot-separated past-tense names (`bet.placed`,
  `bet.settled`, `wallet.updated`, `session.revoked`, `payment.confirmed`) and
  are published through `packages/event-bus` on Redis Streams.
- Client socket events use colon-separated names (`round:start`, `bet:accepted`,
  `wallet:update`, `session:revoked`) as enumerated in `ws.ts`.
- Events are notifications, not commands. The receiving service re-reads
  authoritative state before acting; a duplicated or reordered delivery must
  not double-credit a wallet or settle a bet twice.
- Consumers validate the envelope structure (`id`, `type`, `publishedAt`, object
  `payload`) before dispatch. Malformed entries are dead-lettered under their
  stream's type, never handed to a handler; non-object channel messages are
  dropped. A corrupt event must not become an exception inside a settlement
  path or a garbage broadcast to every socket.
- Audit entries hash the canonical JSON of the entire stored row plus the
  previous hash. `admin.audit_logs` rejects UPDATE/DELETE/TRUNCATE in the
  database; maintenance access is an explicit session flag for fixtures and
  archival tooling only.

## Compatibility boundary

The legacy Aviator client is retained unchanged as an in-repo protocol
compatibility fixture, not as a separate deployed player application.
`apps/web` is the unified player SPA; its Aviator crash screen uses the
platform's canonical authenticated REST and realtime contracts. The
`createAviatorAdapter` and the gateway's fixed legacy `/api/*` and Socket.IO
surfaces remain for compatibility. New behaviour belongs in `apps/web`, the
adapter or its service, never in a fork of the old frontend.

# Shared Contracts

Part of the OpenCode build docs. This is the cross-cutting entry point referenced by `AGENTS.md`: every component must agree on the contracts below, while the numbered specs remain authoritative for their own areas. Build order and phase sequencing live in [`../00_MASTER_INSTRUCTIONS.md`](../00_MASTER_INSTRUCTIONS.md).

## Sources of truth

| Concern | Authoritative file |
|---|---|
| Scope, stack, monorepo layout, core service ports, bet flow | [`01_ARCHITECTURE.md`](01_ARCHITECTURE.md) and `AGENTS.md` |
| REST paths, error codes, pagination, idempotency headers | [`02_API.md`](02_API.md), `docs/OPENCODE_REST_API_MASTER_PROMPT.md` |
| Tables, schemas, Redis keys, migration conventions | [`03_DATABASE.md`](03_DATABASE.md) |
| WebSocket frames and internal event envelopes | [`04_REALTIME_EVENTS.md`](04_REALTIME_EVENTS.md) |
| Service behaviour | [`05_SERVICE_LOGIC.md`](05_SERVICE_LOGIC.md) |
| Web/admin UI contracts | [`06_FRONTEND.md`](06_FRONTEND.md) |
| APK, OTA, signing | [`07_ANDROID_APK.md`](07_ANDROID_APK.md), `docs/OPENCODE_MASTER_APK_PROMPT.md` |
| Test gates | [`08_TESTING.md`](08_TESTING.md) |
| Deployment, environment, CI/CD, distribution | [`09_DEPLOYMENT.md`](09_DEPLOYMENT.md) |
| Audit and admin controls | [`10_AUDIT.md`](10_AUDIT.md), `docs/OPENCODE_ADMIN_FINANCIAL_SECURITY_PROMPT.md` |
| Versioning, tags, changelog, OTA compatibility | `docs/OPENCODE_VERSION_CONTROL_PROMPT.md` |
| Intentional deviations and ambiguities | [`../DECISIONS.md`](../DECISIONS.md) |

If two documents disagree, the governing prompt in `AGENTS.md` wins; record the resolution in `docs/DECISIONS.md` rather than silently choosing one.

## Runtime and repository

- pnpm workspaces, TypeScript strict everywhere, Node.js 20.
- Services are Fastify apps with `src/`, `migrations/`, `test/`, `Dockerfile`, `openapi.yaml` and `.env.example`.
- Every service exposes `GET /health` (process alive) and `GET /ready` (datastore reachability).
- No secrets in source: `.env`, `*.pem`, `*.jks`, keystore properties and passwords are gitignored; configuration comes from validated environment variables (zod).
- Each service owns its PostgreSQL schema. Cross-service references are plain UUID columns; no cross-service writes or joins. Only Wallet Service writes balances.
- The server is authoritative for game outcomes and timing. Clients never submit money amounts that determine a credit without provider/game confirmation.

## Data contracts

- IDs are UUID v4.
- Timestamps are `TIMESTAMPTZ`, UTC. Every table has `created_at TIMESTAMPTZ DEFAULT now()`.
- Money is `NUMERIC(20,8)` in the database and `decimal.js` in code — never JavaScript floats. The canonical string form is unpadded with up to eight decimal places.
- Balance changes run in one database transaction: check the idempotency key, lock the wallet row with `SELECT … FOR UPDATE`, validate, update the balance and version, insert the ledger row, commit, then publish `wallet.updated`.
- Migrations are timestamp-prefixed (`YYYYMMDDHHMMSS_description.sql` for SQL; the legacy `.cjs` format remains only where node-pg-migrate ordering requires it), one folder per service, non-destructive, with a down step.

## REST contracts

- Base path is `/v1`. Public routes are `/v1/auth/register`, `/v1/auth/login`, `/v1/auth/refresh`, `/v1/app/version` and `/v1/payments/webhook/*`; admin routes require an admin JWT and role check.
- Canonical error envelope: `{ "error": { "code": "ERROR_CODE", "message": "..." } }`. Use the exact codes in [`02_API.md`](02_API.md).
- Pagination: `?cursor=<id>&limit=<n>` → `{ "items": [], "nextCursor": "..." }`.
- Every balance-changing request carries `idempotencyKey`. A replay returns the original result; reuse with a different payload or owner is `409 IDEMPOTENCY_CONFLICT`.
- Rate-limit keys are `ratelimit:{userId|ip}` in Redis. `429 RATE_LIMITED` responses include the retry interval.
- The gateway validates JWTs, injects `x-user-id` / `x-device-id` downstream, attaches a request id, restricts CORS to the SPA origin, and forwards caller IP details for audit and per-IP limits.

## Identity and trust

- Player access tokens: `iss: gp-auth`, `type: access`, `sub` = account id, 15-minute expiry. Auth does not mint a `userId` claim or a required `username` claim; consumers derive identity from `sub` and clamp display names to their stored column width.
- Refresh tokens are separate, 30-day, hashed at rest and rotated on use. Session liveness is keyed by session id.
- Admin tokens use a separate secret and issuer (`gp-admin`), carry `role`, and are bound to an IP/User-Agent fingerprint. The gateway authenticates them; admin-risk enforces the per-endpoint role matrix.
- Service-to-service calls require `X-Service-Token`; internal money routes never trust a caller-supplied user id.
- WebSocket handshakes validate the same access token and bind the socket to the verified `userId`.

## Realtime and event contracts

- Public socket: `wss://<host>/ws?token=<JWT>`, Socket.io with a Redis adapter, rooms `game:crash` and `user:{userId}`, heartbeat every 25 s.
- Internal events use Redis Streams with one consumer group per service. Every envelope has a stable `id`; delivery is at-least-once, so handlers dedupe by event id or business id.
- Producers publish fixed-size payloads from [`04_REALTIME_EVENTS.md`](04_REALTIME_EVENTS.md). Failed handlers retry up to five times, then move to `dlq:{event}`.
- A bet is placed only during `WAITING`, settled by the server, and credited through Wallet. `bet.placed` / `bet.settled` carry ids and amounts; username enrichment is a read-model concern.

## OTA and release contracts

- OTA bundles declare `bundle_version`, `min_native_version` and `sha256_checksum` of the zip archive.
- `GET /v1/app/version?current=<ver>&native=<ver>` returns `updateAvailable`, `version`, `bundleUrl`, `checksum`, `mandatory`, plus `nativeUpdateRequired` and an HTTPS-only `apkUrl` when the bundle needs a newer APK.
- The client downloads, verifies SHA-256, swaps and reloads. Rollback is deactivating the bundle in admin.
- `v*` / `apk-v*` tags own signed APK releases; `web-v*` tags own OTA bundle releases. Release notes are structured (Features, Bug Fixes, Performance, Security & Refactoring) and include a SHA-256 table. Root `CHANGELOG.md` is updated by a best-effort PR because `main` is protected.

## Definition of done

Every task ends with `pnpm -r lint`, `pnpm -r typecheck`, `pnpm -r test`, the static predeploy gates, and the cross-service integration suite passing. A deployment-facing change also checks HTTPS health. See [`08_TESTING.md`](08_TESTING.md) and [`../TEST_REPORT.md`](../TEST_REPORT.md).

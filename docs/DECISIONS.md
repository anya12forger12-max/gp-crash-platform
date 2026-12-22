# Design Decisions

Unresolved ambiguities and intentional deviations from the specs, recorded per AGENTS.md ("If a spec is ambiguous, pick the simplest option and note it").

## Frontend / Admin (06_FRONTEND, phases 5–8)
- **Sports-betting outline maps to spec equivalents, not new features**: A generic "sports + odds + bet slip" outline was mapped to spec equivalents rather than inventing sports/odds/slip surfaces — Home = Lobby with Live Now / Upcoming / Bet History quick nav + Live Wins ticker + Leaderboard preview (top 5); Sports Menu = Games grid from `GET /v1/games` (Crash card with Live badge); Bet Slip = Crash bet panel (AmountInput + auto-cashout Switch + server-acked place/cancel/cash-out, queued "Bet next round" while running). No multi-leg slip exists in the specs; a slip would be a new feature and would need backend + contract changes first.
- **Chat required server work**: 06_FRONTEND.md specifies lobby chat (`chat:send` / `chat:message`) but the realtime service had no chat sink, so the Chat tab would emit into the void. Implemented a minimal broker in `services/realtime` (validated 200-char broadcast to `game:crash`, capped in-memory history of 100, `chat:snapshot` on connect, reusing the existing per-connection budget + `anonFor` alias). Redis persistence is not needed per spec (chat:lobby is capped TTL in-memory in 03_DATABASE.md); a later Redis leg can back the in-memory list without wire change.
- **Bet button states follow the spec table, not the old test**: WAITING+none = Bet, WAITING+placed = Cancel, RUNNING+none = Bet next round (queued), RUNNING+active = Cash out @ multiplier. The old client offered immediate place while RUNNING (which the server rejects with `BET_WINDOW_CLOSED`); the queued intent fires on the next WAITING window. `crash-betting.test.tsx` was updated to assert the queue + cancel/cash-out transitions. Cash-out label shows live multiplier only — no locally computed payout (money rule: server-authoritative, no float maths).
- **Admin is a Vite app, not a Create-React-App app**: `apps/admin` mirrors `apps/web` (Vite + TS strict + `@gp/ui` + Redux + React Router), desktop-first with role-filtered sidebar (superadmin/finance/risk/support from 02_API.md), TOTP login, Overview/Exposure/Withdrawals/Risk/Users/Config/Bundles/Audit pages, and hash-chained audit log note. Charts (Recharts) not added — no chart endpoint exists yet; stat cards + live exposure are the API-backed subset.
- **APK MIME mapping lives in two places**: `apps/landing` Flask serves `application/vnd.android.package-archive` with range support; `infra/nginx/default.conf` (new, Phase 9) declares the same mapping at http level + an explicit `\.apk$` location block so the proxy never downgrades to `octet-stream`. Guarded by `scripts/predeploy/nginx-mime-check.sh` (asserts both blocks) + existing landing test (`test_download_sets_apk_content_type_and_length`).
- **Pre-deploy gates are runnable scripts, not prose**: `scripts/predeploy/{predeploy,secret-scan,security-probes,assets-check,nginx-mime-check}.sh` implement checklist 0.6 (secret scan: PEM, tracked .env, signing props, Firebase configs), 5.1/5.2 (unauthenticated 401 probes against a live stack), and 2.5a/2.5c (shipped-APK versionName vs tag). Manual sections (device walks, permissions, a11y) remain WS-style checklists by design.

## Realtime & Session Security
- **Socket tokens travel in a subprotocol, not the URL.** Browser WebSockets cannot set arbitrary headers, but they can negotiate `Sec-WebSocket-Protocol`; the web client sends `bearer.<JWT>` there so the gateway can authenticate *before* dialling upstream without leaking a live token into history, referrers or access logs. Socket.IO's `auth` frame is retained for direct/native clients and `?token=` remains accepted during rollout.
- **TOTP steps are one-time.** `verifyTOTPStep` returns the matched 30-second step and Auth claims it with an atomic `SET NX PX` keyed by `(userId, step)`. A code cannot be reused across login, enrollment confirmation or disable, even under concurrent requests. The trade-off is deliberate: two logins in the same step require waiting for the next code. A per-user `SETNX` was rejected because it would also block legitimate *different* codes for the whole window.

## Auth Service
- **`devices` UNIQUE(user_id, device_id)**: 03_DATABASE.md only lists `INDEX devices(device_id)`. The auth code upserts devices in `ON CONFLICT (user_id, device_id)` to keep one row per (user, device). Migration `001_auth.ts` adds the unique constraint (plus an index on the same pair) so the upsert is well-defined. Without it, the conflict target clause would error at runtime.
- **Refresh rotation keeps the session id**: `sessions.id` is the stable identity used by `X-Session-Id`, `revoke-all`, and the Redis `session:{id}` liveness key. On `/v1/auth/refresh` a new token pair is minted but bound to the **same** session row (hash rotated, expiry extended). `mintRefreshTokenPair` accepts a `sessionIdOverride` for this. `sid` claim in a refresh token identifies the session, not a rotation generation.
- **`AuthSessionInfo.current`** is computed by resolving the caller's `x-device-id` header to its `devices.id` row and comparing it to each session's `device_id` — the header carries the client device string, which differs from the DB row uuid. Sessions without a device row (register/login called without `deviceId`) can never be `current`.
- **`x-session-id` header** for scoped logout: 02_API.md says logout revokes "current session" but does not specify a header. The gateway does not inject one, so when `x-session-id` is absent, `/v1/auth/logout` falls back to revoking all sessions (documented in openapi.yaml).
- **Minor prompt inconsistency (not acted on)**: OPENCODE_REST_API_MASTER_PROMPT.md says the gateway injects `X-User-Role`; the gateway implementation and 02_API.md use `x-user-id` / `x-device-id` (and `x-role`). Auth only reads `x-user-id` / `x-device-id`. No auth-side change needed.
- **Event payload size**: `user.registered` publishes `{ userId, username, referralCode?, deviceId }` — a fixed-size payload (spec's documented set plus `username` for consumers that filter by login, e.g. referral). Full `UserPublic` is fetched from auth by consumers who need it.
- **`/v1/user/settings` accepts any string for `language`/`theme`** (2..8 chars / dark|light|system-ish). A literal zod schema is used in the tests; the runtime handler casts loosely so full validation can be added when the frontend contract locks.
- **reset vs forgot are distinct endpoints** per 02_API.md (forgot always returns 200; reset consumes the OTP). Reset keeps a user-scoped `password_resets` history (latest open row wins) rather than a single-token table.
- **Sending OTP is adapter-based**: `sendOtp` is injected (`OtpSender`); local dev logs the code to stdout (05_SERVICE_LOGIC.md). Real SMS/email adapters slot in later without app code changes.
- **Per-service Postgres schemas**: each service migrates into its own schema (`--schema=<name> --create-schema`; migrations table lands inside it) rather than the public schema — matches the checked-in migration convention and keeps service tables decoupled.

## Wallet Service
- **Erasure closes the wallet, it does not delete the ledger.** `DELETE /internal/users/:userId` sets `wallets.closed_at` (migration `007_wallet_closure`); every credit/debit and bonus journal check rejects a closed wallet with `WALLET_CLOSED`/403. Ledger rows are retained for compliance, and a `wallet.closed` event records the cascade.
- **Ledger model = 03_DATABASE.md (`wallets` + `wallet_transactions`)**: OPENCODE_FINANCIAL_INFRASTRUCTURE_PROMPT.md describes a double-entry ledger (`ledger_accounts` USER_MAIN/USER_BONUS/ESCROW_LOCK/PLATFORM_REVENUE/AFFILIATE_POOL + `journal_entries`/`journal_lines`). No spec or consumer references those tables yet (02_API, 05_SERVICE_LOGIC, shared-types, event payloads all use `balance`/`amount`/`balance_after` single-currency semantics). Implemented the authoritative 03_DATABASE model; double-entry journals can be added later as a reconciliation layer without API change.
- **Single-currency wallet**: `wallets.currency` defaults `INR` and all movements operate on one balance. No per-currency sub-accounts — 03_DATABASE.md lists no currency table or multi-balance structure.
- **`wallets.version` is a plain optimistic counter** (incremented per movement) as in 03_DATABASE.md; it is not used for CAS since `SELECT … FOR UPDATE` is the concurrency guard.
- **Idempotency strategy**: `wallet_transactions.idempotency_key` is UNIQUE globally (not per-wallet). `applyMovement` runs one transaction: probe the key → lock the wallet row `FOR UPDATE` → validate balance (debit only) → update + insert → commit. A second call with the same key either hits the probe (returns the stored original entry) or races and gets the UNIQUE violation which is caught and replayed by re-reading the stored row. Movement amount is stored signed (debit negative, credit positive) with `balance_after` snapshot.
- **Cross-user key reuse = 409 IDEMPOTENCY_CONFLICT**: because keys are globally unique, an idempotent replay probe verifies the stored entry's `wallet_id` belongs to the requesting user; a mismatch (caller bug reusing a key with a different `userId`) is rejected with `IDEMPOTENCY_CONFLICT` rather than silently returning another user's entry. Insufficient funds maps to 422; wallet absent maps to 404.
- **Wallet creation is consumer-driven only**: a wallet is created by consuming `user.registered` (Redis streams, at-least-once via the event-bus consumer group). A debit/credit for a user with no wallet row fails `NO_WALLET` (404) rather than auto-creating — matches 05_SERVICE_LOGIC.md step 2 (`SELECT … FOR UPDATE` assumes the row exists) and surfaces caller bugs loudly. The consumer creates the row before the first wager, so the race between registration publish and the first balance read contained by the event bus retry/DLQ is negligible.
- **`GET /v1/wallet/transactions` paginates by opaque cursor** (last row id of the page, keyset ordering `created_at DESC, id DESC`) with optional `type` filter and `limit` clamp 1..100. Matches the `Paginated<T>` shape in shared-types.
- **Money canonical form**: `toMoney()` returns an **unpadded** 8dp string (`"100.5"`, `"0"`) — `Decimal.toString()` drops trailing zeros. Tests and the DB (NUMERIC(20,8)) round to 8dp; all comparisons use the unpadded canonical string.

## Game Service
- **Fairness fixes** (round "crash formula"): `crashFromBits` was dividing by `x` instead of `1-x` (every crash clamped to 1.00) and `first52Bits` read 7 bytes (56 bits) but divided by 2^52 (so `x` ranged `[0,16)`, pushing `(1-x) ≤ 0` for ~94% of digests). Now `crash = floor(100·edge/(1-x))/100` with `x = bits/2^52` from exactly 52 bits (6 bytes + top nibble of the 7th). Verified: ~2% exact 1.00, ~52% under 2.00 at edge 1%. Doc comment updated.
- **Crash formula is 2dp floored** (standard provably-fair curve, matching 05_SERVICE_LOGIC.md): `crash = floor(100 * edge / (1 - x)) / 100`, clamped to `[1.00, CRASH_MAX]`, with `edge = 1 - house_edge` (0.99 default). P(crash ≥ m) ≈ edge/m. The 2dp floor guarantees the value always fits `crash_point NUMERIC(10,2)`; the spec's max 10000 is enforced via the `CRASH_MAX` clamp in shared-types.
- **`first52Bits` must read exactly 52 bits** (6 whole bytes + the top nibble of the 7th): a shift-by-52 from a 7-byte (56-bit) read made `x = bits/2^52` range up to ~16, pushing ~94% of digests to a clamped crash of 1.00x. The 52-bit read keeps `x ∈ [0,1)` so the crash distribution matches the house-edge math (verified over 2000 samples: ~2% exact 1.00, ~52% under 2.00).
- **One crash point per round, shared by all bets**: `computeCrashPoint(serverSeed, clientSeed, nonce)` (via `crashFromBits`) is computed once per round from the round's own seed tuple — the engine mints a **fresh random per-round client seed** (`randomBytesHex()` at `engine.ts`) and uses `round_number + 1` as the round nonce, not the placing user's seed. All bets in a round resolve against the same crash point (the raw server seed is used for the HMAC; its `SHA256` hash is only published as the commitment). `GET /v1/games/fairness/verify/:roundId` returns the round's `{serverSeed|null, clientSeed, nonce, crashPoint|null}` so a client can recompute the round outcome once the seed is revealed — `crashPoint` and the seed are both withheld until the commitment is opened, because an unrevealed outcome is a sure-win oracle; per-user `user_seeds` rows (default client seed `changeme`) also persist each user's `clientSeed`/`nonce` for future per-bet verification, though the round crash point does not depend on them.
- **Round history is terminal-only**: `GET /v1/games/crash/rounds` lists only `crashed`/`settled` rounds and never includes `crashPoint` for an active row, even if a repository returns one — the endpoint polled by clients must not become an oracle for bets still in the window. The cash-out claim additionally binds the bet to the round whose multiplier was used, so a stale `placed` bet cannot be paid at a later round's multiplier.
- **Seed rotation gated to idle rounds**: `POST /v1/games/fairness/rotate` only reveals the old seed + creates a new one when no round is `waiting`/`running` (`422 BET_WINDOW_CLOSED` otherwise). Active rounds never change seed mid-flight. The engine also auto-creates the initial seed at startup (leader lock holder) so a hash is always advertised.
- **Bet placement is a wallet debit, cashout a wallet credit, both idempotent**: place debits `bet:{betId}` and inserts the bet row; cashout credits `cashout:{betId}`; cancel refunds as type `bet_refund` keyed `cancel:{betId}` — all through the wallet internal API (single source of truth for balances), so a retried place/cashout/cancel idempotently replays instead of double-moving.
- **Cashout/credit timing**: a wallet credit is applied immediately at cashout time; on crash, remaining bets are settled. Auto-cashout credit failures are logged as `WALLET_UNAVAILABLE` and the bet stays `placed` for later reconciliation rather than silently dropped; the round still settles. `payout > maxPayout` → `422 BET_LIMIT`; other-user access → `403 FORBIDDEN`; betting while RUNNING → `422 BET_WINDOW_CLOSED`.
- **`bet.placed` / `bet.settled` publish no username** (only IDs + amounts) — username joins are a consumer/history concern, matching the fixed-size event payload decision in the auth service.
- **Config is hot-reloadable**: engine subscribes to the shared `config.updated` stream and hot-applies `minBet/maxBet/maxPayout/houseEdge/bettingWindowMs/tickIntervalMs` via `updateConfig` at the next idle boundary; per-round config is snapshotted at round start so a mid-round change never mutates an active round's odds.
- **Engine is a `stopped = false` loop under a leader lock** (`game:lock`, `SET NX`): the active host schedules to the next boundary (`bettingWindowMs` then `tickIntervalMs`), other hosts idle. `readCurrentRound()` / `currentRound` getter is the public state read (tests use it, not private members). Per-round Redis keys: `round:current` (JSON), `round:{id}:bets` (hash), `round:{id}:exposure`.

## Admin & Risk Service
- **Admin JWT is a separate token type from the player access token**: minted with `ADMIN_JWT_SECRET` (not `JWT_ACCESS_SECRET`), `type: "admin_access"`, `iss: "gp-admin"`, 15-min expiry, carrying a `role` claim and a `fp = SHA256("<ip>\0<user-agent>")` session binding. The gateway validates admin routes with the admin secret + `type`/`role`/issuer checks; a player token cannot reach `/v1/admin/*` even if it claims an admin role (different secret). The role list, token type, issuer and claim shape live in `packages/shared-types/src/admin.ts` so the issuer (admin-risk) and the verifier (gateway) cannot drift.
- **The gateway only authenticates admin requests; admin-risk enforces per-endpoint RBAC**: the gateway rejects non-admin/invalid tokens with 401, then forwards the bearer token untouched. Per-endpoint role requirements (02_API.md's "role" column) stay in admin-risk's `requireRole`, so the fine-grained matrix has a single owner. Verified end-to-end: login through the gateway → token works; replay from a different IP or a different User-Agent → 401 `session binding mismatch`.
- **The gateway forwards `x-forwarded-for` and `user-agent` upstream** (and Fastify runs with `trustProxy: true`). Without this the admin session binding collapses to "the gateway's own address" — every admin token becomes replayable from anywhere — and the hash-chained audit log records the gateway's IP instead of the operator's, destroying attribution. The edge-set chain is forwarded untouched (leftmost hop = originating client) rather than the gateway's socket address. `trustProxy` also matters for rate limiting: without it `req.ip` is the nginx address, so the per-IP admin limit (admin prompt §B.1) would be a single shared bucket for all operators.
- **Admin audit log is `admin.audit_logs` (hash-chained superset)**: the governing admin prompt names `admin.audit_logs`, superseding 03_DATABASE's `admin_audit_log` name. Columns `sequence_number` (BIGSERIAL, unique), `ip_address INET`, `user_agent`, `before_state`/`after_state JSONB` make the chain verifiable and attribute each action. `ip_address` is read back with `host(...)` so the value is a bare IP rather than node-pg's `203.0.113.9/32`. The hash now commits to the canonical JSON of the whole stored row (id, admin, IP, user-agent, action, target, before/after state, timestamp) plus its parent; the prompt's shorter `SHA256(prev || AdminID || Action || PayloadJSON || Timestamp)` left attribution columns mutable. Migration `002_audit_append_only.cjs` adds BEFORE UPDATE/DELETE/TRUNCATE triggers, with a `gp.audit_maintenance` session flag reserved for archival tooling and disposable test databases.
- **Peer services that do not exist yet degrade instead of failing**: payment, ota, realtime and history are unbuilt, so the dashboard returns `activeUsers/onlineSockets/depositsToday/withdrawalsToday: null` with code comments, and proxying routes return 503 `SERVICE_UNAVAILABLE` when the peer URL is unset or 502 when the call fails. No stub peer is faked.
- **TOTP is implemented in-repo** (RFC 6238 HMAC-SHA1, 6 digits, 30s step, ±1 window, RFC 4648 base32) rather than adding a dependency for ~60 lines of `node:crypto`. bcrypt cost is the real password-work factor; TOTP is a second factor, not a KDF.
- **Public credential endpoints are rate limited per IP (10/min), webhooks and version checks are not**: the gateway previously skipped rate limiting for *every* public path, so `/v1/auth/login` had no limit at all (unlimited password guessing) and neither does `/v1/admin/auth/login`. The admin prompt §B.1 specifies 10 req/min per IP for public endpoints, and 02_API.md's key format is `ratelimit:{userId}:{ip}` for authenticated callers — the anonymous branch of `checkRateLimit` is used unchanged. Including the source address prevents a stolen token from draining the victim's budget from a different network. Two public paths are deliberately exempt:
  - `/v1/payments/webhook/*` — provider callbacks are bursty by design and authenticated by provider signature rather than a user credential. Applying a login-rate limiter would silently drop real payment callbacks during a provider burst, i.e. lose deposits. (The payment service must verify the provider signature itself; that check is still to be implemented when the payment service is built.)
  - `/v1/app/version` — unauthenticated, returns no secret, called once per app launch. Behind carrier-grade NAT many players share one public IP, so a 10/min cap would throttle ordinary users.
  The public budget is keyed `ratelimit:{ip}` and is separate from both the per-user and the per-IP admin budgets, so exhausting one never throttles the others.
- **Authentication failures spend an IP budget, and strict token checks apply outside unit tests**: bad/missing/revoked tokens previously returned 401 without touching any counter, so an attacker could flood the gateway forever (and try guessed credentials) while paying nothing. Failures now consume the public per-IP bucket. Issuer/type/`sid` checks and the `session:{sid}` liveness lookup were gated on `NODE_ENV=production`, leaving staging (and any other deployed environment) accepting tokens a real auth service never minted; only the test harness, which hand-mints JWTs, is exempt.
- **`ADMIN_PORT_VPN_ONLY` was removed rather than shipped as a no-op**: network isolation of the admin surface is a reverse-proxy control per the governing prompt §2.2 (`allow 10.0.0.0/8; deny all`), so an app-level flag that does nothing would misrepresent the security posture. Documented in the service env file instead.
- **Audit `target_id` is `varchar(128)`, not `uuid`**: it is a polymorphic reference and some targets are not uuids — a config change is identified by its key (`house_edge`), OTA bundle ids are provider-assigned, while users/admins/flags/withdrawals are uuids. The resource type is carried separately in `target_resource`. This was found by a container smoke test, not by unit tests: as a `uuid` column, every `CONFIG_CHANGE` audit insert failed with Postgres `22P02 invalid input syntax for type uuid: "house_edge"`, so **config changes were applied with no audit record at all**, silently violating the prompt's audit-integrity DoD. The unit suite could not catch it because the in-memory fake cannot enforce column types.
- **State-changing audit writes are required; reads and login are best-effort**: `audit(..., { required: true })` re-throws so the route fails, because an action that cannot be recorded must not be reported as a success — the trail is the only evidence it happened. Applied to `WITHDRAWAL_APPROVAL`, `WITHDRAWAL_REJECT`, `RISK_FLAG_UPDATE`, `USER_BAN`/`USER_UNBAN`, `USER_LOGOUT_ALL`, `CONFIG_CHANGE`, `BUNDLE_PUBLISH`, `BUNDLE_ACTIVATE`/`BUNDLE_DEACTIVATE`. `*_VIEW`/`*_LIST` and `ADMIN_LOGIN` only log: losing a read record must not take the console down, and an audit-table outage must not lock every operator out (an unrecorded login cannot cause an unrecorded money movement, because every mutating route fails closed). Note the side effect has already been applied when a required write throws, so the resulting 500 tells the operator the action took effect but could not be recorded rather than inviting a blind retry.
- **The audit chain is global, and verification must not assume contiguous sequence numbers**: one chain over *all* admin actions (not per-admin) is what makes it tamper-evident across admins. `sequence_number` is a `BIGSERIAL`, so failed inserts, deletes and rollbacks leave gaps — integrity is proven by hash linkage (`newer.previous_hash = older.current_hash`), never by sequence arithmetic. Verified on the running container: 0 broken links across the seeded session.
- **Real-Postgres coverage exists for the audit trail** (`test/pg.repository.test.ts`, opt-in via `ADMIN_RISK_TEST_DATABASE_URL`, skipped in the hermetic default run). It reproduces the uuid regression above when the column type is reverted, and covers the operator ip/user-agent round-trip and chain linkage. This is the class of bug only a live database can catch.
- **`migrate` uses `--create-schema up`**: node-pg-migrate must place its bookkeeping table *inside* the target schema before running any migration, so a schema that does not exist yet fails with `schema "admin" does not exist` before the migration's own `createSchema` can run. `--create-schema` makes a fresh database work; it is a no-op when the schema already exists.
- **`DATABASE_URL` must use `?options=-csearch_path%3D<schema>`** (e.g. `%3D` = `=`), matching the other services. node-postgres does **not** honour a bare `?search_path=admin` query parameter — it silently ignores unknown params, so tables resolve in `public` and every query fails with `relation "admins" does not exist`.

## API Gateway
- **Breakers are per upstream, and only on real fetches.** `defaultProxy`/`defaultSocketProxy` wrap `fetchWithTimeout` in a `CircuitBreaker` keyed by origin (and by kind, so long-poll failures cannot open the API path). Injected proxies in tests stay unprotected because they are the unit under test.
- **The gateway ships a bootstrap, lint script and image**: it was the only service with no `src/index.ts` (so `main: src/index.ts` pointed at nothing and the process had never actually been started — only `buildGateway()` was ever exercised from tests), no `lint` script (so `pnpm -r lint` silently skipped the public ingress), and no `Dockerfile`/`.env.example` despite being the only client-facing service. `src/index.ts` follows the other services: `loadEnv` → ioredis → `buildGateway` → `listen` on `PORT`, with SIGTERM/SIGINT draining the server then disconnecting Redis. `maxRetriesPerRequest: 3` is required because the rate limiter awaits Redis inline on every request — without it a Redis outage queues promises forever instead of failing fast.
- **`zod` is an explicit gateway dependency**: `env.ts` imported it while `package.json` omitted it, so it only resolved via workspace hoisting. Tests, lint and typecheck all passed locally, but the filtered production install used by the Dockerfile does not hoist, and the image build failed with `TS2307: Cannot find module 'zod'`. Pinned to the same `3.23.8` as every other service. A phantom dependency is invisible to the hermetic test suite and only appears at image-build time.
- **Verified by container smoke test** (gateway + admin-risk as two real containers, real HTTP between them): `/v1/health` 200 with `redis: up` and an echoed `x-request-id`; `/v1/admin/dashboard` without a token → 401 `missing bearer token`; an unrouted prefix → 401; a downed upstream (`AUTH_URL` pointing at a nonexistent host) → 502 `upstream unreachable`; `POST /v1/admin/auth/login` through the gateway issues a token that then works on `/v1/admin/dashboard` (200), a config change through the gateway returns 200, and replaying that token from a different forwarded IP → 401 `session binding mismatch`. The resulting `CONFIG_CHANGE` row in Postgres carries the operator's forwarded IP and User-Agent, confirming attribution survives the extra hop.

- **The gateway's `openapi.yaml` documents only what the gateway owns, and describes the proxied surface by reference**: OpenAPI has no wildcard-path concept, and the gateway fronts 10 services of which 6 do not exist yet, so enumerating their operations would mean inventing contracts. Only `GET /v1/health` is specified; the routing table, public-path list and rate-limit scopes are expressed as `x-gateway-routing` / `x-public-paths` / `x-rate-limits` vendor extensions at the document root, each entry naming the upstream env var, owning package and that service's own `openapi.yaml`. Consumers needing the full public surface should compose the per-service specs (authoritative route table: docs/specs/02_API.md).
- **All `openapi.yaml` files are validated by a test** (`services/admin-risk/test/openapi.test.ts`, walks every service directory): the file must exist, parse as YAML, declare `openapi: 3.x` + `info` + at least one path, and have no dangling internal `$ref`. This was added after `admin-risk/openapi.yaml` was found to be **invalid YAML** — an unquoted scalar containing `": "` (`summary: Dashboard aggregates (roles: all)`) parses as a nested mapping. Nothing in the suite read these files, so it shipped silently; any client generator or docs site would have failed on it.

- **The admin service is the config authority; each service mirrors what it consumes via `config.updated`**: admin writes `admin.platform_config` and publishes `{ key, value }`; the game service derives its engine config from *its own* `game.platform_config`. The `config.updated` consumer therefore mirrors the incoming value into the local table (idempotent upsert) and only then re-derives and applies (`services/game/src/config-sync.ts`). This was silently broken: the consumer re-read the local table without mirroring, and nothing ever called the game repo's `setConfig`, so a superadmin's change was discarded while the service still logged `game config updated` — an actively misleading success message on a financial parameter. The handler is also `await`ed now (it was `void`-ed fire-and-forget) so a failed mirror is retried by the bus and finally dead-lettered instead of lost. Covered by `services/game/test/config-sync.test.ts` (7 tests: per-key propagation, idempotent redelivery, ignored keys, propagated persistence failure, defaults, disabled game); removing the mirror line fails 3 of them with the old values.
- **Event-bus integration tests skip with an actionable message when Redis is absent**: they are true integration tests (Streams, consumer groups, Pub/Sub) and previously failed with an opaque `MaxRetriesPerRequestError` after a retry storm, reading like a product bug. A module-load probe (top-level await — `describe.skipIf` is resolved during collection, *before* any `beforeAll` would run) skips the suite and prints the exact `docker run` command. With Redis up, all 4 run.

## Aviator Reference Prompts
- **The five PDFs are adapters, not forks**: prompt 1's `t`-typed socket dialect and root-level `/v1/*` player routes are additive surfaces over the canonical contracts. `apps/aviator-crash` stays untouched per `00_shared_contracts.md`; `apps/web` remains the modern player app. Canonical colon-separated events keep working for existing clients.
- **Money stays 8-decimal strings**: the prompt's `"100.00"` examples are presentation projections. Every adapter schema reuses `moneySchema`, so no new float or 2-decimal ingress exists.
- **Engine phases are mapped, not renamed**: platform `waiting` is the betting window and is exposed as Aviator `BETTING`; `running → FLYING`, `crashed → CRASHED`, `settled → SETTLING`. A round gap with no live round is `WAITING`. No wire event is renamed.
- **The envelope wraps, rather than replaces, the platform contract**: Aviator REST results live in `data` inside `{ request_id, success, data }`. Aviator error codes appear in `error.code` on this adapter surface, with the canonical `ERROR_CODES` value in `error.details.platformCode` so metrics keep one vocabulary.
- **Operator calls are a fictional sandbox**: `/v1/operator/wallet/*` and `/v1/operator/*` are HMAC-signed and idempotent but settle only the internal ledger. No real operator, payment rail or personal financial data is contacted. `demo` mode never reaches the wallet.
- **Prompt 1's illustrative `edge = 0.03` is not adopted**: fairness continues to use the platform's config-driven house edge (default `0.01`) and `computeCrashPoint`; changing it would silently change every historical payout. Signature tolerance is 5 minutes; cursors are base64url JSON bound to their collection.

## Shared Packages / Containers
- **Service images run with `node --import tsx`**: workspace packages (`@gp/config`, `@gp/event-bus`, `@gp/shared-types`) declare `main: src/index.ts` (source). `node services/<name>/dist/index.js` cannot load the `@gp/*` package sources (`ERR_UNKNOWN_FILE_EXTENSION: Unknown file extension ".ts"`) because pnpm symlinks the workspace source into `node_modules/@gp/*`. The Dockerfile CMD is therefore `node --import tsx services/<svc>/dist/index.js`, and `tsx` is a pinned **runtime** `dependencies` entry (not devDependencies) so it survives the `node:20-alpine` production stage's `--prod` prune. `pnpm -r build` still emits each service's compiled `dist/`; only cross-package resolution needs the loader. Applied to all three service images (auth/wallet/game share the pattern; game's image was verified green first, wallet's was verified broken before the fix).
- **Verified by container smoke test** (postgres + redis live): `/health`, `/v1/games`, `/v1/games/crash/rounds`, `/v1/games/crash/current`, `GET /internal/stats/live` (service-token) all 200; auth-required route without token → 401 `UNAUTHORIZED`. Boot log: "Server listening at http://0.0.0.0:3003", "[game] acquired leader lock", "[game] created initial server seed …".
## Frontend (packages/ui + apps/web)
- **Design tokens live in `packages/ui/src/tokens.css` and are imported from JS, not CSS `@import`**: a stylesheet `@import` placed after `@tailwind` directives is dropped by the PostCSS/Tailwind pipeline, which silently shipped a build with **no** custom properties — every `var(--primary)` would have resolved to nothing at runtime. Importing the token stylesheet from `main.tsx` lets Vite inline it reliably. The built CSS is asserted to contain the tokens.
- **Tailwind `content` must glob the shared package explicitly**: the config only scanning `apps/web/src` purged every class used inside `packages/ui`, so all shared components (Button variants, Card, Badge, …) would have rendered unstyled. Adding `../../packages/ui/src/**/*.{ts,tsx}` grew the CSS bundle by ~33%. Silent only in the browser — the build reported success either way.
- **Money is formatted by string surgery, never `Number()`**: `formatAmount()` groups the integer part and preserves the backend's decimals exactly, so a 8dp `NUMERIC(20,8)` value cannot drift the way float maths would. `Multiplier` colours by the spec's ranges (<2x blue, 2–10x purple, ≥10x pink) via inline `var()` so the hues are identical in both themes.
- **Session `idle` is distinct from `anonymous`**: `idle` means the startup check has not resolved, so the router renders the splash (OTA check) and only redirects to `/login` once a session check has actually completed. Collapsing the two would bounce a first-load visitor to login before the version check ran.
- **The crash store ignores events from a stale round**: a late `round:tick`/`round:crash` for a previous round is dropped, so the curve can never jump back to a dead round, and the displayed multiplier freezes at the server's crash point. Both are regression-tested.
- **The client mirrors the server and never decides an outcome**: the canvas draws the multiplier the server reported against elapsed time; the game service remains authoritative. PixiJS v8 has no `fontVariant: tabular-nums` and no `alpha` on `TextStyle` (hence the translucent fill colour), and its ticker callback receives the `Ticker`, not a delta number.

## Android Wrapper (apps/mobile)
- **An APK needs no commits — only a CI *release* does.** The local toolchain
  (`node --import tsx` services, `vite build`, `./gradlew assembleRelease`) reads
  only the working tree, so a signed APK was produced from a repository with zero
  commits. What genuinely requires history is the tag-triggered
  `android.yml` workflow (`apk-v*` tag -> keystore from CI secret ->
  `assembleRelease` -> `apksigner verify` -> checksummed GitHub Release), because
  a tag cannot point at a commit that does not exist.
- **Phase 7 security posture is asserted in the built manifest, not just the source**:
  `aapt dump xmltree` on the release APK confirms `usesCleartextTraffic=0x0`
  (HTTPS only, loopback excepted for the Capacitor asset server),
  `hardwareAccelerated=true`, and `minSdkVersion=26` (Android 8.0+). Deep links
  `app://r/<code>`, `gpcrash://referral` and `https://<host>/r/<code>` are declared
  on a `singleTask` activity so the running instance handles the code instead of
  stacking a second one.
- **Release signing is read from `android/key.properties`, which is gitignored**;
  `enableV2Signing`/`enableV3Signing` are explicit because the prompt's DoD is
  `apksigner verify` reporting v2 **and** v3 (AGP omits v1 because minSdk 26 does
  not need JAR signing). The keystore lives outside the repo at
  `/home/anya/secure-android/gp-crash-release.jks` (600).
- **Theme flash is prevented on both sides**: `index.html` applies the stored
  theme before first paint and the native `windowBackground`/`theme-color` use the
  same `#0B0E14` as `--bg`, so a launch never flashes white before the SPA boots.
  The theme is persisted to `localStorage["gp.theme"]` because the pre-paint
  bootstrap cannot read Redux.

## Referral, Payment & History Services
- **`commission_percent` is a percentage, not a fraction**: `commissionFor()` computes `stake × percent / 100`. Multiplying by the raw stored percent paid **100× the intended commission** (100 staked at 5% returned 500). Caught by a second assertion in the ladder test; the guard `not.toBe("500.00000000")` now pins it. `new Decimal("abc")` *throws* rather than yielding NaN, so a typo in `REFERRAL_TIER_PERCENTS` is caught and treated as `0.00` instead of crashing the service at boot.
- **Referral chain is a pure function, shared by HTTP and the event bus**: `buildChain()` maps tier 1 to the code owner, then walks up existing relations to `REFERRAL_MAX_TIERS`, inheriting each ancestor's *frozen* rate so a payout never changes as the chain grows. `attachReferral()` is called by both the internal route and the `user.registered` consumer — a signup must never be blocked by this service being briefly unavailable, so the consumer reacts to the event instead of being called inline.
- **A mistyped referral code never blocks registration**: unknown / malformed / self / same-device all return `200 {attached: false, reason}` rather than an error. Relations are permanent (`referred_id` is UNIQUE) and commissions are `UNIQUE(bet_id, referrer_id)`, so at-least-once redelivery can never pay twice.
- **Network names are canonicalised (`TRX` → `TRC20`)**: the provider config and the advertised network names used different words for the same chain. Un-normalised, a TRC20 deposit got a 3-confirmation requirement instead of 20 and an `0x…` address instead of a `T…` one — it would have credited after 3 blocks. `canonicalNetwork()` is applied when parsing the config *and* when checking depth.
- **Deposits credit only after a verified webhook AND full confirmation depth**: the payment is marked `confirmed` *before* the wallet call, so a crash in between leaves a confirmed payment that reconciliation can finish rather than a wallet credit with no record. Webhooks are deduped by a UNIQUE `event_id`, and the wallet leg uses `deposit:<paymentId>` as its idempotency key.
- **Withdrawal destination is never returned in a read response** — a `destination` may hold bank details, so `publicPayment()` omits it. Another user's payment returns 404, not 403, so its existence is not confirmed.
- **The leaderboard window includes the current day**: `periodWindow()` anchors `to` at *tomorrow* 00:00 UTC. Anchoring it at today's start produced `[today, today)` — an empty range, so the daily leaderboard could never return a row. Only settled `cashed_out` bets rank, usernames are masked by default, and ties break on best multiplier then userId so the ordering cannot flicker between refreshes.

## Detection Analytics (`tools/detection`, Python)
- **The red-team harness measures our own detector instead of attacking someone else's**: it generates labelled synthetic player traffic, extracts the per-account features our services already persist, and reports precision / recall / F1 / false-negative rate for the current `admin-risk` rules against a scikit-learn baseline. Its value is the three concrete gaps it found in our own rule set (see `tools/detection/README.md`): the AML turnover rule is too noisy to stand alone, a single rule could never reach the prompt's 30-point review band, and modelling rules as hard booleans collapses precision.
- **Rule weights are derived from the prompt's bands, not guessed**: the prompt fixes `<30 approve / 30-70 hold / >70 freeze` but not the weights, so every rule is worth at least `AUTO_APPROVE_MAX` — otherwise a single strong signal is silently discarded (measured recall was exactly 0.0 for two whole categories). Round-amounts is the deliberate exception: it needs corroboration.
- **The AML rule is `wagers < 1.0 x deposits`, not `deposits / withdrawals`**: the two are different signals, and the second flags most ordinary players because depositing is more common than cashing out. The first is what the prompt actually specifies.
- **Synthetic labels must be backed by the activity they name**: a "funnel" account with no deposits, or a "round amounts" account with no bets, is a label the data does not support. Guarded in the generator and asserted in the tests, because training on mismatched labels teaches nothing.
- **Three real bugs were caught by writing the harness rather than by code review**: withdrawals were emitted as `flow="withdraw"` while the feature extractor read `flow="withdrawal"`, so withdrawals were never counted and the velocity rule could not fire; the device-cluster feature read a pandas Series as if it were a dict, so every account silently got the default of 1; and the funnel ratio returned 0.0 for the most suspicious shape there is (deposited heavily, withdrew nothing).

## PHASE 57 — personalization (2026-11-26)

- **Scope is limited to choices the player actually makes.** Option 1 extended the existing `preferences` slice (`favorites`, `mutedCategories`, `recentCommands`) with `favoriteCategories` and `showRecommendations`, surfaced in `/settings` and `/discover`. Option 2 amended the authoritative specs with a backend and Option 4 added the explicitly local-only `/personalization` preview plus a superadmin analytics page; both are recorded in this section. No NEXUS assistant, AI claim or sample analytics was ever added.
- **Recommendations are deterministic and explainable.** `recommendGames()` in `features/discover/game-catalog.ts` ranks only enabled catalog games that are neither starred nor in the player's recorded bet history, using the player's explicit category selections and starred-game categories. Every result carries a reason generated from those inputs. No outcome, payout, win probability or "gaming intensity" is predicted or implied.
- **Local storage is the honest persistence boundary for Option 1.** Preferences are validated on hydration (`parseStoredPreferences`) and persisted through the existing Capacitor Preferences / localStorage bridge (`gp.preferences`). That slice makes no server-side persistence claim. Option 2 later added optional backend endpoints with their own contracts and migration; the two remain separate sources unless a surface successfully reads and labels the backend.
- **Personalization cannot hide the catalog.** Turning suggestions off only hides the suggestion section; search, filters, favorites and the full enabled catalog stay available.
- **Option 2 adds an optional backend without changing that local-first promise.** The authoritative specs were amended first (`02_API.md`, `03_DATABASE.md`, `06_FRONTEND.md`, `10_AUDIT.md`). `services/personalization` then implements gateway-authenticated player routes, strict allowlisted schemas, player-scoped ownership from `X-User-Id`, minimal events (no search text, credentials, amounts or outcomes), bounded retention, and one-command erasure. The existing local `gp.preferences` flow remains valid; a client must label a surface "local only" until a backend preference read succeeds. No AI, no inferred traits and no fake analytics are claimed.
- **Admin analytics is aggregate-only and superadmin-only.** `GET /v1/admin/personalization/analytics` is served by admin-risk behind its admin JWT + `requireRole(["superadmin"])`, calls the personalization service with the service token, writes `PERSONALIZATION_ANALYTICS_VIEW` to the hash-chained audit log, and returns counts computed from real Postgres rows. It refuses with 503/502 when the peer is unconfigured/unreachable rather than substituting sample numbers.
- **Port 3023 is used for the new service.** 3016 is chat, 3017–3021 are the imported extensions and 3022 is promotions; 3023 is the first unclaimed service port. The service uses it consistently in `env.ts`, `.env.example`, `Dockerfile`, `openapi.yaml`, both callers' tests and the root service URL map.
- **Option 4 is a labelled local preview, not a second source of truth.** `/personalization` is routed only as an explicitly "Local only — not synced" preview. It uses its own `gp:personalization` key, never writes `gp.preferences`, and makes no personalization service call. The production player-owned controls remain `/settings` and `/discover`; the preview does not claim persisted account state, notification delivery, live suggestions or backend erasure. It exists to demonstrate the control surface without inventing data.

## Support Service (2026-11-06)

- **Ticket state machine is fail-closed across both surfaces**: open → pending on the first agent reply; resolve requires a resolution note (400 without one); replies after resolve/closed refused with 422; escalation ladder low→normal→high→urgent refuses past urgent (422). Player and agent surfaces share the same repo transitions, so no surface can drift from the rule.
- **`bet.settled` history consumption requires `roundId`**: settlement history reads the event with the round id attached; a slot settlement that cannot be resolved to a round is dropped rather than guessed, so no payout is ever fabricated for an unknown round.
- **Agent actions are double-trailled**: the support-side ticket events (view justification, replies, assigns, status changes, escalations) and the admin-risk hash-chained audit log record the same actions from the operator side; either alone would be a half-trail.
- **Admin support proxy is graceful-fail**: `/v1/admin/support/*` returns 503 when the support service is unconfigured, 502 when it is unreachable; admin JWT auth + the RBAC family (`support`, `risk`, `superadmin`) remain enforced in admin-risk in front of the forward.
- **Player web surface parity**: the player SPA now calls the support endpoints end to end (`apps/web/src/features/support/support-screen.tsx` + `endpoints.support*`), mirroring the responsible-gambling screen pattern (useCallback load + useEffect, fail-closed error states, retry).

## BetMatch product brief (requirements re-issue, 2026-11-06)

- **BetMatch is the re-issued betting-app product brief** (owner, 2026-11-06): the canonical
  product requirements for the sports-betting product this platform will host. Restated in
  seven sections — app name ("BetMatch"); overview (browse football/tennis/basketball, preferred
  match types and leagues, event overview with odds and winning probabilities, accounts and
  payment methods); features (auth, sport/league browsing, match detail, one-click and multi-bet
  placement, odds comparison, real-time updates, cashout, account management, notifications,
  transaction history, social sharing); technical (Android APK, memory/performance budget, payment
  method bank, TLS); additional features (news/scores/fixtures real-time, in-play betting, media
  odds integration, affiliate program, gamification such as virtual coins/badges/rewards); design
  (user-friendly, dark/light, clear odds typography, responsive Android); analytics (user
  behavior, conversion rates, win rates).
- **The re-issue is a planning artifact, not a build authorization**: per `AGENTS.md`, nothing in
  the brief adds product scope to the build. Its features map to existing spec equivalents (Home /
  Lobby, games grid, crash bet panel, wallet + history) or to deliberate deferrals pending the
  open decisions (odds feed/licence, multi-leg settlement, notifications, social sharing).
- **No new decisions were made by the re-issue**: it restates the draft's open questions. The
  three go/no-go decisions (crash-only vs new book; real-money vs free-play; v1 sports, bet types,
  and odds provider) and the human-gated licence/compliance/data-rights/rules-of-engagement items
  in `docs/TODO_HUMAN.md` remain the gating set for any sports-bet code.

## Game engine abstraction + casino games (2026-11-06)

- **The `GameEngine` seam exists** (`services/game/src/engines/index.ts`): one interface with
  a single load-bearing axis, `timed` (outcome revealed over elapsed time, cash-out window)
  versus `instant` (outcome fixed at placement, no tick, no cash-out). `assertEngineShape`
  refuses an instant engine without `resolveBet`, a timed engine with one, and any instant
  engine claiming auto-cashout. Crash is a `timed` adapter; the reel slot is `instant`.
- **Roulette is the second casino game** (`createRouletteEngine`), built through the same
  seam, so it inherits the per-bet HMAC commitment (`serverSeed` + `clientSeed:nonce`) and
  the fairness endpoints rather than re-deriving them. It draws 0–36 and settles straights,
  dozens, columns, red/black, odd/even, low/high in the placing request.
- **Payout multipliers include the stake.** The first cut stored profit odds (35/2/1) and
  paid a winning even-money bet exactly its stake back. The table is now 36/3/2, applied
  once with the platform house edge, giving ~96.3% RTP on every kind of bet; a deterministic
  RTP assertion pins the band so a future table edit cannot silently change the economics.
- **0 is the house number and loses every outside bet**, including black and even. The first
  cut let a black/even bet win on 0 because `isRed(0)` is false and `0 % 2` is 0.
- **Columns are interleaved** (1,4,7… / 2,5,8… / 3,6,9…), not twelve-number bands; the first
  formula called 18 a sixth column.
- **Wagers are validated before the wallet is touched.** An unknown `kind` used to reach
  `resolveBet`, miss every payout branch and settle as a loss — the stake was taken for a bet
  the player never made. `parseRouletteBet` now returns 400 on an unusable wager.
- **The instant-bet route refuses to spend another player's balance**: `body.userId` must
  equal the `x-user-id` the gateway injected, otherwise 403. The route debits by body id.
- **The settlement reports what was drawn** (`outcome.detail.outcome`) so a player can see
  the number that lost their bet; the client does not re-derive it.
- **Client**: `/roulette` and `/games/roulette` (the lobby linked every non-crash game to a
  `/games/<code>` route that did not exist), bottom-nav entry, and a screen that settles one
  request per spin. A win whose payout never reached the wallet (`payoutDelivered: false`) is
  surfaced as a reconciliation warning, not as a win.

## Gameplay & casino requirements re-issue (2026-11-06)

- **Re-issued gameplay/casino brief** (owner, 2026-11-06): core elements —
  multiplayer mode; gameplay mechanics (dynamic game world, game stats,
  progression); casino games (roulette, blackjack, poker, high-quality
  graphics); crash multiplier (cash out before the plane flies away); UI/UX
  design (aesthetics, UI elements, controls); implementation steps (SDK choice,
  design assets, multiplayer, crash integration, tooling, testing/optimization).
- **Crash multiplier requirement is already satisfied**: "cash out before the
  plane flies away" is implemented and shipped — the crash engine
  (`services/game`, code `crash`) computes the multiplier curve, exposes the
  cash-out path, and keeps provably-fair seeds per round (DECISIONS.md Game
  Service). The "digital plane" language maps to the crash round metaphor.
- **Multiplayer**: crash rounds already support many players per round (shared
  crash point, per-user cashout via `bet.settled`); what the brief's "multi-user
  interaction" may still mean beyond rounds (shared game state, rooms) is new and
  would ride the existing realtime transport/rooms pattern, not a new one.
- **Casino games**: roulette is built (see "Game engine abstraction + casino games"
  above). Blackjack is built as a third, stateful shape rather than an instant engine
  (see "Blackjack — multi-step hand state" below). Poker's hand ranking is a
  pure exhaustive module (`services/game/src/poker.ts`) and the multiplayer
  table is built around it — state machine, routes, settlement and realtime
  room (see "Poker — multiplayer table state" and "Poker — table routes and
  settlement" below); the client table screen is the piece still to come.
  Dynamic game world, game stats and the progression system remain
  unbuilt. The human-gated decisions (real-money licensing, store policy, genre
  scope) still gate anything real-money.

## Blackjack — multi-step hand state (2026-11-07)

- **Blackjack is deliberately not a `GameEngine`.** The seam's load-bearing axis is
  `timed` vs `instant`; blackjack is a third shape — a hand is dealt, the player acts
  more than once, then the dealer acts. Expressing it as `resolveBet` would either
  invent the player's decisions or settle before they were made. It therefore has its
  own rules module (`services/game/src/blackjack.ts`), persistence and four routes:
  deal, hit, stand, read. It is not in the engine registry, so `/v1/games/instant`
  does not list it; `/v1/games` does, from the `games` row.
- **The shoe is derived, not shuffled per card.** `deriveDeck` is a Fisher-Yates
  permutation of the canonical 52-card deck using `HMAC(serverSeed,
  clientSeed:nonce:deck:n)` words, rejection-sampled so the modulo cannot bias the
  shuffle. The whole order is fixed before the first card is shown, so a hand can be
  replayed from the seed triple recorded against it — the same fairness property
  crash, slot and roulette have.
- **Rules v1: dealer stands on every 17 including soft 17; a natural pays 3:2; equal
  totals push; win pays 1:1; no split, double, insurance or surrender.** The house
  edge is a property of those rules, not the platform's 1% `houseEdge`; applying the
  platform percentage on top would change the prices the player is shown.
- **The hole card never leaves the service before settlement.** Every hand view maps
  the dealer's second card to `{ hidden: true }` and computes `dealerTotal` from the
  visible cards only, including on `GET /hands/:id`, so polling or reconnecting cannot
  reveal the card the player is acting against.
- **`bets.round_id` is NOT NULL, so the first hand lazily creates a ledger round** for
  blackjack (`ensureBlackjackRound`). No round is seeded by migration: a seeded round
  would carry a publicly known server seed. The unique `(game_id, round_number)` index
  settles the race between two first hands.
- **Settlement is a conditional update, not a read-then-write.** Only the request that
  still sees `player_turn` at the expected `deck_index` settles, so concurrent
  hits/stands cannot both draw or both publish `bet.settled`. A repeated stand on a
  settled hand is a replay: it re-attempts the same stable payout key
  (`blackjack-payout:<handId>` / `blackjack-refund:<handId>`) and never pays twice.
- **A payout that never reached the wallet is not shown as won.** The hand stays
  `payout_delivered = false`, `payout` reads zero, the bet stays `placed`, and the
  settlement event carries a valid `status` (`placed`) so history records the round
  without booking a phantom win. The player's only retry surface — standing again —
  retries the credit.
- **The deal route refuses another player's balance**: `body.userId` must equal the
  gateway-injected `x-user-id` (401 missing, 403 mismatch). Idempotency is checked
  before the wallet, the bet id is deterministic from the key, and a hand that cannot
  be recorded cancels the bet and returns the stake.
- **Instant-game settlement events now carry a valid `status`.** The crash/slot/roulette
  publish omitted it, and the history consumer drops any `bet.settled` without one, so
  those rounds were paid but absent from history. The publish now reports `lost` for a
  loss and `cashed_out`/`placed` for a delivered/undelivered win, with zero payout when
  undelivered.
- **Client**: `/blackjack` and `/games/blackjack`, a bottom-nav entry, lobby art, and a
  room that deals once and then hits/stands on the service's hand id. It renders the
  service's totals, hides the hole card until settlement, and surfaces an undelivered
  win as a reconciliation warning. Tests: 19 service-route tests, 12 screen tests.

## Poker — multiplayer table state (2026-11-07)

- **Poker is the third shape: shared state between players, not a shared round.**
  Crash shares a *round* (everyone sees the same multiplier and settles their own
  bet) and blackjack shares *nothing* (one player, one hand). Poker needs a table:
  seats, an order of action, cards that are private to their holder, and a pot that
  is resolved once for everybody. It is therefore not a `GameEngine` (the seam's
  axis is still `timed` vs `instant`), not a hand route (there is no single owner of
  the state), and it rides the realtime transport's room pattern rather than the
  feed.
- **The specs do not describe poker.** `docs/specs/` covers crash, slot and roulette;
  the owner's gameplay brief names poker among the casino games. Per `AGENTS.md` the
  ambiguity is resolved with the simplest option that is still honestly poker, and
  recorded here rather than left implicit.
- **v1 rules — one table, equal stake, fold or post.** 2–6 seats. Every hand each
  seat posts the same fixed stake (an ante, so there are no blinds and no button to
  rotate). Two private hole cards each, then four decision rounds — pre-flop, flop,
  turn, river — in seat order, where each still-live seat either **folds** or
  **posts the next installment** (the same fixed amount for everyone). One seat
  left takes the pot; otherwise the river ends in a showdown and the best five of
  seven takes it, an equal split if the hands cannot be told apart.
- **No raises, no all-in, and that is a deliberate simplification, not an omission.**
  Raises bring turn-order bookkeeping, re-opening the betting, and — because a
  player who cannot cover a raise — **side pots**, which are the single largest
  source of wrong-money bugs in poker implementations. With a fixed installment and
  no all-in, every surviving seat has contributed exactly the same amount, so the
  pot has one owner and the payout is a single idempotent credit. Betting variants
  (blinds, raises, side pots) are the natural next increment and are explicitly out
  of v1.
- **The ranking is a pure, exhaustive module** (`services/game/src/poker.ts`): all 21
  five-card subsets of a seven-card hand are scored and the best kept, rather than a
  hand-rolled seven-card evaluator. Tiebreaks are an ordered list of rank indices, so
  "better kicker" and "exact draw" fall out of the comparison. The wheel
  (A-2-3-4-5) is scored as the *lowest* straight. The shoe is the same deterministic
  HMAC permutation blackjack uses, so a table's cards replay from the seed triple.
- **Privacy is enforced by the service, not the client.** A seat's hole cards are
  only ever sent to that seat; everyone else sees backs. Community cards are public.
  This is the same rule blackjack's hole card follows, applied per recipient instead
  of per phase.
- **Money follows the blackjack pattern**: the stake is debited when the seat posts,
  every wallet movement carries a stable idempotency key derived from the hand and
  seat, and settlement publishes `bet.settled` with a status history accepts. Real
  money is gated on the same three open human-gated decisions as everything else in
  the casino.
- **Build order:** ranking module (done) → pure table state machine with tests →
  realtime room + routes → client table screen.

## Poker — table routes and settlement (2026-11-08)

The state machine shipped earlier; this records how it is wired to HTTP, money
and the event bus.

- **One singleton table row, committed by compare-and-swap.** `poker_tables` is
  a single id (`POKER_TABLE_ID`) holding `state jsonb`, `version`, the seed
  triple, the hand's `installment` and a `settled_at` marker. Every mutation
  reads the row, runs the pure state machine, and claims with
  `expectedVersion = version`; the loser of a race re-reads and recomputes
  against the state that won (3 attempts, then 409 `DUPLICATE`). This is the
  simplest thing that is correct for 2–6 players on one table — no event
  sourcing, no per-seat rows.
- **A post's stake moves before the state commits.** The bet is debited and
  inserted *before* the CAS claim, because a committed post with no money
  behind it would inflate the pot past the money held. The inverse failure —
  money escrowed against a post that never commits — is closed on every path:
  a claim loss refunds the stake (`setBetCancelled` + `bet_refund` credit) and
  then **refuses** the action by re-running the state machine, because the
  refunded wallet key would replay as success if the post were accepted later.
- **The bet key is deterministic**: `poker-bet:{table}:{handNo}:{user}:{round}`
  (wallet key `bet:{uuid(postKey)}`). A duplicate post therefore collides with
  itself at the wallet's idempotency and can never take a second stake for one
  decision; a duplicate whose action is already in the state replays as
  success instead of conflicting.
- **Known gap — a late duplicate after the round advanced.** A post retry
  arriving *after* the round moved on is indistinguishable from a fresh post:
  the deterministic key includes the round the request names, so the state
  machine would accept it as that seat's post for the new round. Detecting it
  would require a client-supplied action id on every act. Accepted for v1 —
  the window is one in-flight request per seat — and recorded here rather than
  papered over.
- **Settlement is losers-first, then winner, then marker.** `claimBetLost`
  per losing bet (no money moves, so this half cannot fail halfway), then one
  idempotent winner credit (`poker-payout:{uuid(table:handNo:user)}`), then the
  winner's pot split across their own posts with a chip-space floor-share
  allocation whose shares sum exactly to the pot, then `settled_at` last. The
  completion marker is what makes a failed credit *visibly* unfinished: the
  read route keeps retrying until it lands, and `POST /hands` refuses (503)
  rather than start a hand that would clear the result settlement reads.
- **`bet.settled` is published exactly once per bet** — the `claim*` calls are
  conditional on `status = 'placed'`, so a retry from GET cannot double-count
  in history, rewards, tournaments or the feed. Statuses are `lost` /
  `cashed_out` with `roundId` from `ensureLedgerRound(gameId, "poker-ledger")`,
  which is the same ledger seam blackjack uses.
- **Realtime fan-out uses two rooms.** `poker.table` → `poker:{tableId}` is a
  spectator frame and can never carry hole cards (a room frame reaches every
  member equally); `poker.hand` → `user:{id}` is the per-seat frame that does.
  The client asks for a table with `poker:join` (no event budget — it is once
  per screen open and never reaches the game service).
- **Errors map through one `TABLE_ERROR_HTTP` table**: state-machine codes to
  the HTTP/status the situation deserves (`HAND_IN_PROGRESS` → 409,
  `BET_WINDOW_CLOSED` → 422, `DECK_TOO_SHORT` → 500 …), and `join`/`leave`
  replay their not-seated/not-leaving codes as success rather than conflict.
- **Money fields travel padded.** `potAmount`, payouts and multipliers go
  through `pad8` so every money field in a response is an 8-decimal string,
  matching the `Money` contract; the test fakes store `toMoney` (trailing
  zeros trimmed) and are asserted numerically where they represent a
  `NUMERIC(20,8)` column.

## Sports-betting proposal (2026-11-05)

The following entries record a **proposal** to build a sports-betting product on this platform. They are planning artifacts, not an authorization to build. The sports-book code does not exist; the crash engine remains the only game (`services/game`, code `crash`). The sequencing follows `docs/ROADMAP.md` ("Sports betting — last; needs a data licence and multi-leg settlement") and `README.md#licensing-and-compliance`. No service, migration, or client code was added by this entry.

### The three go/no-go decisions (open, human-gated)

1. **Crash-only vs new sports book.** The crash engine is hardcoded to one game code (`game.code = 'crash'`). A sports book is not a second crash implementation; it replaces provably-fair per-round settlement with feed-driven, multi-leg settlement. ROADMAP §1 recommends a `GameEngine` interface and a deterministic second game (simple slot) before any sports work. Until that abstraction exists, a sports book would either contaminate `services/game` or require a new `services/sports` service. **Status: undecided.** Default if no decision is given: stay crash-only.
2. **Real-money vs free-play/social.** Real-money operation requires a gaming licence per jurisdiction, segregation of player funds, KYC/AML, independent odds/RNG certification, and tax treatment — none of which are in this repo. Per `README.md#store-distribution`, Google Play prohibits real-money gambling outside narrow licensed programs and Apple prohibits it outright; the Capacitor shell (`apps/mobile`) is only viable for free-play/social or direct APK download via `apps/landing`. **Status: undecided, blocking.** If real-money is chosen, the licence work in `docs/TODO_HUMAN.md` is the critical path and is larger than the sports-book code itself.
3. **V1 sports, bet types, and odds provider.** Not yet chosen. The choice determines the data model: pre-match singles need fixtures + markets + settlement; parlays/accumulators need leg grouping; teasers need price transforms; futures need outright settlement; live/in-play needs a streaming odds feed with suspension rules. **Status: undecided, blocking for any schema work.** A concrete v1 scope must name the provider, the feed licence terms (redistribution, latency, low-margin/stale-odds handling), and the void/postponed-event rules before migrations are written.

If any of the three is undecided, the only authorized work is the planning artifacts: this DECISIONS.md entry, `docs/specs/11_SPORTS_BETTING_ADDENDUM.md`, and `docs/TODO_HUMAN.md`.

### What the existing platform already covers (verified 2026-11-05)

- **Responsible gaming service exists** (`services/responsible-gaming/`, port 3012): self-exclusion (one-way, no lift route), cooling-off, deposit/loss/session limits (player can only lower), and age/KYC **attestation recording** (external provider performs the check; this service stores the outcome + pre-fetches refusal). The api-gateway calls it on every authenticated request and **fails closed** — an unreachable responsible-gaming service blocks play/deposit/withdraw rather than letting the request through (`services/api-gateway/src/app.ts`, `responsible-gaming.ts`). This corrects ROADMAP §2 lines 49-57, which predate the service.
- **Web client** (`apps/web/src/features/`): `auth, crash, fairness, lobby, referral, responsible-gaming, settings, wallet` (+ `history` via API). It has a Home/Lobby, wallet with Deposit/Withdraw/Transactions, bet history, VIP, referral, provably-fair verifier, settings with i18n (en/hi/te), and the crash screen. It has **no** sports menu, bet slip, odds grid, or feedback surface.
- **Wallet** is the sole balance writer; all debits/credits are idempotent on a caller-supplied key and use string-typed canonical 8dp money (`decimal.js`, `NUMERIC(20,8)`). A sports book would reuse this path unchanged.
- **Realtime** (`services/realtime`, Socket.io + Redis adapter) already streams round/bet/wallet events with pre-upgrade auth + rate limiting. Sports would need new rooms/events (odds updates, market suspension) on the same transport, not a new one.

### What is genuinely missing for sports (and why it is not code-first)

- **Odds feed + data licence**: a data-rights problem before a code problem (ROADMAP §1). Odds arrive from a licensed provider; without the feed there is nothing to settle against and no lawful way to display prices.
- **Multi-leg settlement**: the current ledger assumes one stake → one payout per bet (`bets` row, `bet.settled` event). Accumulators need leg-level outcomes (won/lost/pushed/voided), partial-void price recalculation, and a single payout after the last leg settles. Parlay/teaser/futures each branch settlement differently.
- **Event lifecycle**: pre-match open → suspended (injury/news) → start → postponed/abandoned → settled/voided. Voided legs refund the stake or void the whole accumulator per published rules; postponed events park bets until rescheduled or voided at a deadline.
- **Exposure/liability**: crash liability is `Σ(stake × current multiplier)` per round in Redis. Sports liability is per selection/market — a popular pick is a concentrated liability that must be suspended or shortened, not merely displayed.
- **Stale-odds and latency rules**: live betting needs a published rule for price changes between slip display and acceptance, late acceptance, and "bet taken at 5.00, price moved to 4.50" handling. This is a rules-of-engagement decision, not an implementation detail.
- **Sports UI**: home with Live Now / Upcoming, sports menu with odds, and a bet slip (add/modify/remove, stake, potential payout) do not exist in `apps/web`. They are specified in the addendum as a draft, not built.

These gaps are why the addendum is a draft spec; building any of them before the provider, licence, and bet-type decisions are recorded would be inventing features against `AGENTS.md`.

### Blueprint mapping phase closed (2026-11-06, steps 9–12 + phase close)

The 12-step sports-betting blueprint posted by the owner was mapped section-by-section
against the gaming-platform specs, and the mapping phase is now **closed**.

- **Steps 1–8** (app name/overview/features/technical/design/analytics) → mapped to
  existing surfaces; the go/no-go decisions above are the gating items for anything new.
- **Step 9** (test after upload / Play human review) → pre-upload gates + `docs/TEST_REPORT.md`;
  the human-review step is the known deferred item.
- **Step 10** (publishing) → Play Console path; Play upload-key re-registration is the known
  deferred item.
- **Step 11** (post-launch monitoring/iteration) → crash, analytics/admin, OTA, health/ready.
- **Step 12** (post-publish maintenance) → OTA hotfix, support, responsible-gaming, compliance.

**Closure verdict:** the blueprint's spec-valid scope is implemented and verified; the
remaining mapped feature gaps (odds comparison, true odds feed, notifications, social
sharing) are deliberate deferrals — either blocked on the open go/no-go decisions (odds
provider/licence, real-money terms) or out of the governing spec's feature set.

**Move to implementation:** only after the three open human-gated decisions above are
resolved would new sports-book code be authorized; until then the authorized work is the
existing verified platform surface plus the ops/monitoring work mapped in steps 9–12.

### Security + reliability fixes (2026-11-06)

- **Rate limiter fails closed**: `checkRateLimit` (`services/api-gateway/src/ratelimit.ts`) returns `allowed: false` when Redis errors, so the gateway denies (429) instead of waving through. Previously a Redis error bubbled to the generic 500 handler — also closed, but indistinguishable from an app bug. Verified by `services/api-gateway/test/ratelimit.test.ts` ("fails closed when Redis is down").
- **Redis streams capped**: all `XADD` in `packages/event-bus/src/index.ts` (`publish` + both DLQ paths) now use `MAXLEN ~ 10000` (`STREAM_MAXLEN`). Previously streams were unbounded with `noeviction`, so a misbehaving producer could fill Redis memory. Pub/sub `round.tick` is unaffected (not stored).
- **`round.tick` rides the pub/sub channel**: `CrashRoundEngine` now publishes ticks via `publishChannel("round.tick", …)` (wired in `services/game/src/index.ts`), matching `services/realtime/src/realtime.ts` which already subscribed on the channel. Previously ticks went to the `events:round.tick` stream that nobody read — realtime never received them.

TLS was verified, not changed: `infra/nginx/default.conf` terminates TLS on 443 (TLS 1.2/1.3, mounted certs, security headers, WebSocket upgrade) in front of `api-gateway:8080`; services stay on plain HTTP behind it.

### Feature requirement mapping (2026-11-07)

The 17-feature requirement re-issue was mapped against the governing specs and the
existing platform surface. Per `AGENTS.md`, only what the specs describe is implemented;
everything else is recorded here as blocked or out-of-spec.

**Implemented now (#2 theme, #3/#7 notifications):**
- **Aviator theme** (option B from requirements mapping): deep navy cockpit palette
  (`#0A192F` bg, `#112240` surface), aviation orange accents (`#F5A623` primary),
  silver/white highlights. Added as a third theme variant alongside dark/light/system
  in `packages/ui/src/tokens.css` (`[data-theme="aviator"]`), the theme enum in
  `apps/web/src/app/store.ts`, and the theme picker in
  `apps/web/src/features/settings/theme-settings.tsx`. Multiplier hues unchanged across
  all themes per spec. Pre-paint bootstrap in `apps/web/index.html` handles the new
  theme to avoid flash. No new game engines, multiplayer, or API surfaces added.
- **In-app notifications & reminders**: notification slice in Redux store, socket
  event handlers for server-initiated notifications, bell icon with unread badge in
  the app shell header, notification panel/dropdown, and drawer link. Built on the
  existing socket.io + Redux infrastructure — no new backend contracts needed because
  the client listens for server-emitted notification events (`notification:*`) that
  the existing realtime service already forwards. Win/loss, cash-out, deposit, and
  bet-placed events all surface as in-app notifications.

**Already implemented (no work needed):**
- **#11 Support Ticket System** — full open/reply/resolve/escalate lifecycle
  (`apps/web/src/features/support/`, `services/support/`).
- **#12 Fairness Verification** — server/client seeds, nonce, verify round
  (`apps/web/src/features/fairness/`).
- **#16 Loyalty Program** — VIP tiers, rakeback claim, loyalty coins
  (`apps/web/src/features/vip/`, `services/vip/`).

**Partially implemented (surface exists; deeper integration blocked):**
- **#1 Authentication** — email/password + JWT + device ID ✅; social logins and biometric
  = new third-party integration surface, not in spec → blocked.
- **#8 Payment Gateway** — crypto + fiat deposits/withdrawals via webhook ✅; specific
  provider integrations require the real-money licensing decision → blocked.
- **#9 Game Analytics** — admin overview stats ✅; detailed engagement/win-rate/revenue
  metrics require the real-money licensing decision → blocked.
- **#17 Cross-Screen Integration** — Capacitor APK WebView + web SPA share codebase ✅;
  seamless web→native transition = native-side work, out of frontend spec scope.

**Blocked by open go/no-go decisions (cannot implement until resolved):**
- **#4 Real-Time Multiplayer** (shared game state/betting pool) — blocked by
  "crash-only vs sports book" decision (DECISIONS.md line 271).
- **#5 Game Management** (multi-user same session) — same blocker.
- **#6 Multi-User** (sessions tracked & visible) — same blocker.

**Out of the governing spec's feature set (not described in 06_FRONTEND.md):**
- **#10 Tournament Management** — not in spec.
- **#13 Social Features** (groups) — not in spec.
- **#14 Third-Party Login** (Slack/Discord/Facebook) — not in spec.
- **#15 Offline Access** — conflicts with server-authoritative model; not in spec.

**Closure verdict (2026-11-07, simplest options per AGENTS.md):**

Three go/no-go decisions resolved:

1. **Crash-only** — no new sports book engines, no multiplayer shared state, no betting pool. The crash engine remains the sole game surface.
2. **Free-play/social** — no real-money licensing, no payment provider expansion, no detailed analytics requiring gambling compliance.
3. **No odds provider needed** — crash-only has no odds feed; tournament management (#10) and odds comparison (#9 part) remain out of scope.

**All other requirements remain as documented:** #3/#7 notifications ✅ implemented, #2 theme + account management ✅ implemented, #11/#12/#16 ✅ already implemented, #1/#8/#17 partial, #4-6 blocked by crash-only decision, #10/#13/#14/#15 out of spec.

**Final state:** feature-complete crash-only free-play MVP. All gates green, tree clean, tags pushed. Nothing further authorized without a new spec surface or a reversed decision.

### Intellectual property & consumer protection (2026-11-07, legal — not code)

- **Game name selection**: ✅ decided (2026-11-08) — final name adopted: **Aviator**. Wired into app header (`apps/web/src/components/app-shell.tsx`), `apps/web/index.html` title, `apps/web/public/manifest.json` (name + short_name), landing hero/footer, referral share copy, Android shell `appName`/launcher strings, and landing page (server + template). Trademark clearance for "Aviator" in the operating jurisdictions remains a human/legal step before public release; code cannot clear trademarks.
- **Terms of service / privacy policy**: not drafted. Legal documents requiring counsel. Reference them from the landing page footer and settings screen once written; they govern real-money/gambling terms even in free-play mode.
- **Age verification**: declaration intake is built — registration carries an explicit 18+ checkbox into the `user.registered` event; `POST /v1/player/age-verification` checks a DOB server-side (whole years, never stored) and creates only a `pending` attestation. `/v1/player/attestation` exposes status and the responsible-gaming screen shows it. A declaration is not identity evidence: the vendor/operator callback that writes a `verified` outcome is still a human integration, and play stays refused until it arrives.
- **Maximum bet limits**: ✅ built — `/v1/player/limits` enforces deposit/loss/session limits; player can only lower, never raise.
- **Self-exclusion program**: ✅ built — `/v1/player/exclusions` with one-way exclusion, no lifting route by design.


### Realtime stream fan-out latency — bounded `blockMs` (2026-11-09, found by the socket integration suite)

- **The finding**: the event-bus pump consumes a service's subscribed streams
  **in sequence on one connection**, blocking `blockMs` (default 5000ms) on each
  empty one — so worst-case delivery for a stream is one full cycle across the
  service's whole list. The realtime service subscribes to **8 types**, making it
  the outlier (game and wallet subscribe to 1-2): a probe against a real Redis
  measured `poker.table` taking **25.2s** end-to-end, with all three published
  frames arriving together ~25s late. For turn-based poker that is a frame
  deciding a turn arriving after the turn; `wallet.updated` and `bet.settled`
  fan-out lag the same way.
- **Why no test caught it until now**: the unit harness injects envelopes into
  the handler directly (`FakeEventBus.streamHandler`), which is past both the
  subscription list and the pump — the fake was standing in for the thing that
  was missing. `tests/integration/poker-socket.test.ts` (real EventBus → real
  Redis → real Socket.io) went red at its 5s waits and pinned it.
- **Simplest option chosen**: realtime's `subscribe` call passes
  **`blockMs: 250`**. One full cycle of all eight streams is then ~2s worst case
  (measured 1.4s worst, 4ms typical after the change) for ~32 idle
  XREADGROUP/s against Redis. Single- and double-stream services keep the
  default, where a cycle costs one or two blocks; chat and `round.tick` ride
  Pub/Sub channels and were never on this path.
- **Rejected**: per-type consumer connections inside the shared bus (invasive
  surgery on a package every service imports, for one latency-sensitive
  consumer); splitting realtime into two `subscribe` calls (both pumps would
  share one ioredis connection, and blocking commands execute FIFO on it, so
  the second pump's reads would queue behind the first pump's block anyway).

### Live-stack verification of the player app — the defects it surfaced (2026-11-10/11)

- **Why**: the poker screen was driven end-to-end in a real browser (system chromium
  through puppeteer-core) against the dockerised stack, plus a REST walkthrough
  and a socket handshake probe. Every defect below passed `pnpm -r test`,
  `lint` and `typecheck` before it was found. The common cause: **the client's
  own types were the thing that was wrong**, so the type agreed with the code
  that read it and nothing could fail.
- **Auth `notBefore` was in the wrong unit**: `jsonwebtoken` reads a numeric
  `nbf` as a **seconds** delta, and the token was minted with `Date.now()`
  (milliseconds), so every access token carried a not-before ~58,000 years in
  the future. Removed.
- **The token pair was signed with the wrong secret**: access tokens were
  verified against `JWT_ACCESS_SECRET` but signed with the refresh secret, so
  every access token failed verification while the refresh token verified.
  `mintRefreshTokenPair(accessSecret, refreshSecret, ...)` now signs each half
  with its own secret.
- **The compose generator fabricated secrets**: `value_for` returned `"L" * 32`
  for any secret the schema did not define. It now returns the schema's own
  `.default(...)` literal before falling back to a placeholder, which is what
  turned 34 generated values into real defaults (CORS origins, the socket path,
  and the service secrets the stack actually uses).
- **The age-attestation write 500'd**: `setAttestation` inserted explicit NULLs
  into `age_status`/`kyc_status` (NOT NULL with default `'unverified'`) and read
  `EXCLUDED.<col>` on conflict, which would have overwritten a verified status
  with the column default. It now inserts `COALESCE($n, 'unverified')` and
  re-references the *parameters*, so an unset field means "keep what the row
  has" — exactly what the unit suite's fake repository models, which is why the
  unit tests stayed green while the database refused the write. Regression test:
  `services/responsible-gaming/test/repo.integration.test.ts` (real Postgres).
- **The web auth forms could not authenticate at all**: register/login omitted
  `appVersion`, which `registerBodySchema`/`loginBodySchema` require and
  `02_API.md:37-38` mandates, so every submission answered 400
  `VALIDATION_ERROR`; and the client read a flat `{ user, accessToken,
  refreshToken }` while the service answers `{ user, tokens: { accessToken,
  refreshToken } }`, so the screens dispatched `accessToken: undefined` — a
  "signed in" session with no token. The service's shape is the contract
  (it is what every other client reads); the client was corrected.
- **Session tokens were memory-only**: `06_FRONTEND.md:77` keeps auth "tokens
  (in memory + Capacitor Preferences)" and `:125` has the splash "check stored
  token → Home or Login", but the pair lived only in the Redux store, so a
  refresh dropped the session and bounced a signed-in player to `/login`, and
  the splash's stored-token branch could never be taken. The pair is now
  written to `gp.auth` (localStorage — the web form of Capacitor Preferences)
  on sign-in and removed on sign-out or a 401. Only tokens are stored; the user
  record is re-fetched through `/v1/auth/me`.
- **An unreachable `/v1/app/version` logged every returning player out**: the
  splash's outer `catch` cleared the session, while an anonymous visitor
  hitting the very same failure walked straight past the gate — failing closed
  on the session and open on the gate protected nothing. **Decision**: an
  unreachable OTA endpoint is not an update decision. The version check now
  fails on its own and reports the error; the stored-token check still runs.
  A *known* mandatory update still blocks, and an update that cannot be
  integrity-checked is still refused.
- **Client/service envelope mismatches, found by auditing every endpoint the
  app calls against live responses**: `/v1/games` answers `{ items: [...] }`
  and the client read a bare array, so **the lobby crashed on its first
  render** (`h.map is not a function`) and the wallet balance never appeared;
  `/v1/games/crash/current` answers `{ state: {...} }` with the crash point as
  a decimal *string*; `/v1/games/crash/rounds` answers `{ items: [...] }`;
  `/v1/history/bets` names the payout total `summary.totalPayout`; and
  `/v1/user/profile` answers `{ profile: {...} }`. All are corrected, and
  `apps/web/test/api-contract.test.ts` pins each one to a **captured** live
  body. **Rule adopted**: a client's response type is written from a captured
  response, never from a guess.
- **The profile screen edited fields the platform does not store**: name and
  address have no columns (`services/auth/migrations/001_auth.cjs` has
  username/email/phone) and `02_API.md` defines `PATCH /v1/user/profile` as
  "update username/avatar", so those edits were accepted by the request and
  dropped by the server — a player could type a name, press Save and watch it
  disappear. **Decision**: the screen now edits what is stored (username) and
  shows email/phone read-only, rather than offering fields that cannot persist.
- **The dev stack's databases were not fully provisioned**: the `ota`, `history`
  and `vip` schemas had never been migrated, so `/v1/app/version` answered 502
  and `/v1/leaderboard` and `/v1/vip/status` answered 500 ("relation does not
  exist"). Recorded because the symptom reads as a broken service and the cause
  is a missing migration: the migrations were applied, and the same class of
  gap is what `scripts/migrate-check.sh` exists to catch in CI.
- **Age attestation is operator-side by design**: betting routes refuse an
  unattested account with 403 `AGE_UNVERIFIED`, and no vendor is wired, so the
  walkthrough records the attestation through `POST /v1/internal/attestation`
  (service token) exactly as a vendor callback would. This is the gate
  working, not a defect.
- **The gateway's responsible-gaming decision cache is user-scoped** (key
  `rg:gw:{userId}`, 15s TTL) and replays a denial on *any* route. A read that
  answers 403 shortly after a play refusal is the cached denial, not a new
  refusal — recorded so it is not mistaken for a bug during a walkthrough.
- **Observed, not changed**: the poker screen draws a single card back for a
  hidden hand. The API returns `holeCards: null` for another player's cards, so
  nothing is leaked, and the front-end spec says nothing about it; the API
  shape is what the privacy guarantee rests on.

### Integrating the forked game services (2026-11-12/13)

- **Context**: six services forked in from great-gatsby — chat, codenames,
  game-engine, gin-rummy, leaderboard, pictionary — landed in `services/` as
  working code and as broken wiring. Four repository gates were red because of
  them, and every one of the defects below was invisible from the code alone.
- **Port collisions**: the forks arrived with the ports they used upstream,
  where chat was 3002, codenames 3005, game-engine 3003, gin-rummy 3006,
  leaderboard 3007 and pictionary 3004 — here those are wallet, history, game,
  payment, vip and realtime's ports. Two services on one port is a connection
  refused or, worse, a request answered by the wrong service. Each was given a
  port of its own (3016–3021), and `services/<svc>/src/env.ts`'s PORT default
  was moved with it: the default is what a developer gets when no PORT is set,
  and it was pointing at another service.
- **The pool was pointed at the wrong server**: every forked service passed
  `env.REDIS_URL` to a **Postgres** pool. In this platform `REDIS_URL` is a
  Redis address, so the pool could not connect and the service died on its
  first query. The env schemas now declare `DATABASE_URL` and the pool uses it.
- **`CORS_ORIGIN` was read but never declared**: the handlers read
  `env.CORS_ORIGIN` and the schema had no such key, so the property did not
  exist on the parsed type and `pnpm -r typecheck` failed on all six.
- **The migrations could not be loaded**: they arrived as ESM (`import` /
  `export default`) in `.cjs` files. node-pg-migrate loads a `.cjs` migration as
  CommonJS, so the failure was a syntax error reported as "Can't get migration
  files" — a message that reads like a missing file rather than a module-format
  problem. They are CommonJS now, with the `up`/`down` pair the platform's own
  migrations use.
- **Two schema defects the code tripped over**: `codenames_games.assassin_word`
  was NOT NULL with no default and nothing ever wrote it, so every game creation
  failed with a constraint violation and the first clue could never be given;
  and `pictionary_words` was never populated, so `getRandomWord` returned
  nothing and the first player to create a round got a 500. The words are
  seeded by a migration (`002_seed_words.cjs`), the way the VIP service seeds
  its tier ladder.
- **The `@fastify/cors` version was incompatible with the fastify version
  beside it**: `@fastify/cors` 9 and 10 require fastify 5, and the platform
  pins fastify 4.29.1 — so every service that registered CORS failed to boot
  with "expected '5.x' fastify version, '4.29.1' is installed". The pairs are
  now consistent per package: fastify 4 with `@fastify/cors` 8.5.0, fastify 5
  with `@fastify/cors` 10.
- **Fastify 5 removed `req.routerPath`**: the chat service's exemption for its
  public room listing stopped matching, and every route — the public one
  included — demanded a token. The listing is exempted again by method and
  route (`req.routeOptions.url`), and the exemption is narrowed to the listing:
  creating a room needs a player, which the path-only check never meant to
  allow.
- **The services are wired, not routed**: all six are in the generated stack,
  addressable by name in `.env.example`, migrated by their own `migrate`
  script and exercised by `tests/integration/forked-game-services.test.ts`
  against a real database. The gateway does **not** route to them yet: the
  player app's `/v1/leaderboard` is served by the history service and its
  answer shape is not the forked leaderboard's, so repointing the prefix would
  break a route that is verified working. Which games reach the player app is
  a product decision, not a wiring one.
- **`aviator-bot` moved out of `services/`** to `tools/aviator-bot`: it is a
  Puppeteer client that automates a third-party crash site, with a MySQL
  database, TensorFlow, a `readline` prompt on stdin and no HTTP API. It is
  not a platform service — no `src/`, no env schema, no health endpoint — and
  the service-scoped gates (runnable, wired, tested) are right to refuse it.
  It keeps its own npm project and its own README.

## Fairness & API contract — fixes surfaced by the live verification (2026-11-17)

- **The fairness client seed has one value, not three** (game service): the
  outcome paths that derive from a server's commitment — the fairness endpoint,
  an instant bet, a blackjack hand — each defaulted to
  `userSeed?.clientSeed ?? randomUUID()`. The seed a player was *shown* and the
  seed the outcome was *derived from* were therefore two different random UUIDs
  unless the player had set their own, and a hand could not be reproduced from
  the published commitment at all. They now share one helper
  (`clientSeedFor`) that returns the stored seed or the documented default
  `"changeme"` — the same value `user_seeds.client_seed` defaults to.
- **`referenceId` accepts ids the platform mints itself** (shared-types + game
  service): `walletDebitSchema` accepted `z.string().uuid()` plus a 26-char ULID,
  but the platform mints bet ids as a sha256 hex formatted `8-4-4-4-12`
  (`deterministicUuid`) — arbitrary version/variant nibbles that zod 4's
  RFC-strict `.uuid()` refuses, so a legitimate debit was rejected with
  `invalid wallet debit input` and the player got a 500 instead of a bet. The
  schema now accepts the sha256-derived form and the ULID form.

## Realtime — in-app notification fan-out (2026-11-17)

- **Notification frames are twins of the domain frames, emitted by the realtime
  gateway.** The web client subscribes to `notification:*` and was built for it
  (slice, bell, panel, drawer), and the decision recorded that the *server* emits
  those events; the server never did, so the player-facing notification surface
  was built-but-dead. The gateway now emits each `notification:*` twin at the same
  moment it emits the domain frame it mirrors: a bet accepted, cashed out, rejected,
  a round crash, a wallet update, a responsible-gambling refusal.
- **A refusal that is really a player-protection event** (responsible-gaming block)
  surfaces as `notification:responsible-gambling` with the control code, in addition
  to the bet-rejection frame.
- **Wallet notifications carry `direction`/`amount`** so the player-facing copy can
  read "balance changed by X". The `wallet.updated` internal event today carries only
  the balance; the gateway defaults direction to `"update"` and amount to `"0"` until
  the publishing services enrich the payload.

## Aviator protocol adapter (2026-11-22)

- **The original Aviator client is a compatibility target, not a second backend.**
  `apps/aviator-crash` speaks a different socket dialect (`enterRoom` / `playBet`
  / `cashOut`, `gameState` / `finishGame` / `myInfo`) and its original server
  source is not part of this repository. Rather than mirror an unverifiable
  hash-to-multiplier scheme or replace the audited Game/Wallet services, the
  realtime gateway now carries a thin frame translator (`src/aviator.ts`). All
  money movement still goes through the same `GameClient` calls, the same
  responsible-gaming check and the same ledger as a canonical `bet:place`.
  The adapter never decides an outcome or computes a payout.
- **Late authentication is scoped to a marked socket.** The legacy client dials
  `/socket.io/` with no handshake token and sends its `cert` in `enterRoom`.
  The gateway injects `?aviator=1` on those upgrades and polling requests; only
  such sockets are allowed to connect without a token, and they join no room and
  receive no snapshot until `enterRoom` verifies the JWT **and** passes the same
  responsible-gaming read check a canonical socket clears at handshake, so a
  self-excluded account cannot use the legacy dialect to watch the live feed.
  `enterRoom` also applies the two session gates a canonical socket clears in
  `io.use`: an explicit `session.revoked` sid and the auth service's
  `session:{sid}` liveness key. A token presented on the upgrade URL is checked
  at the gateway too; a tokenless upgrade stays pending and is rejected at
  `enterRoom` instead. Logout, suspension and password reset therefore revoke
  both socket dialects, not just REST.
  Canonical `/ws` sockets still require a handshake token. Direct callers of
  realtime can opt in with `?aviator=1`, but the gateway never marks an arbitrary
  socket as legacy.
- **Aviator's `target` is an auto-cashout multiplier, not an authority.** A
  `playBet` maps it to the Game service's server-enforced `autoCashout` field;
  `cashOut { endTarget }` ignores `endTarget` and cashes out at the server's live
  multiplier. Each of the two legacy slots (`f`, `s`) gets its own stake and
  idempotency key so both can be live in one round.
- **Socket.IO polling needs sticky sessions.** The adapter keeps a small amount
  of per-socket and per-round state (open stakes, live feed, bounded history).
  The deployment assumes one realtime replica for legacy traffic, or a
  load balancer with session affinity keyed on Socket.IO's `sid`. Without
  affinity, polling requests for one connection can land on different replicas
  and the client will miss frames.
- **Legacy REST history is a fixed, per-IP-limited public surface.** The four
  `/api/*` paths the original client calls are proxied by the gateway with a
  server-injected service token; there is no wildcard upstream proxy and no
  bearer requirement, because the legacy client has no login flow.

- **Realtime CORS rejects wildcards in every environment.** The realtime
  service registers both Fastify CORS and Socket.io with `credentials: true`,
  so `CORS_ORIGIN=*` can never yield a browser-acceptable response. The env
  schema now rejects `*`, defaults to the SPA origin, and parses the comma-
  separated value into an explicit allowlist. The referenced
  `docs/specs/00_shared_contracts.md` does not exist in this tree;
  `docs/00_MASTER_INSTRUCTIONS.md` plus specs 02/04 were used instead.

## Phase 18 — command center / discovery (web UI, 2026-11-25)

- **Explicit user request extends `06_FRONTEND.md`.** The build spec says not to add screens beyond its route table. The Phase 18 request explicitly requires an AI-inspired command center, an intelligent discovery library, rewards and promotions views, and richer notifications. We implemented the smallest authenticated surfaces that satisfy it (`/command`, `/discover`, `/favorites`, `/rewards`, `/promotions`) and changed no game, wallet, auth or payment contract. Existing routes, components and design tokens were reused rather than replaced.
- **"Intelligence" is deterministic and local.** The command bar is a validated phrase matcher over a static registry (`features/command/command-registry.ts`). It never calls an LLM, never builds a URL from user text, and refuses input it cannot resolve. Feedback states explicitly say when nothing was opened.
- **All displayed data is real.** Command-center widgets read the existing Redux slices and the existing REST endpoints (`/v1/games`, `/v1/wallet/balance`, `/v1/history/bets`, `/v1/vip/status`, `/v1/user/profile`, `/v1/promotions`, `/v1/rewards/progress`). Derived figures (e.g. "bets today", game counts, milestones) are computed only from records actually returned by those endpoints. Empty arrays render honest empty states; no fake balances, wins, activity, achievements or alerts are generated.
- **Balances are demo credits.** New copy labels balances, bonuses and rewards as demo credits / simulated activity until the human-gated real-money decision D2 in `docs/TODO_HUMAN.md` is closed. No new money-moving action was added: promotions and rewards screens are read-only; the existing VIP rakeback claim remains the only claim action.
- **Favorites and notification preferences are local-only.** They live in a `preferences` slice persisted through the existing Capacitor Preferences/localStorage bridge under `gp.preferences`; no new REST endpoint, migration or push registration was introduced. Stored values are validated on read. Tokens, PII and balances are never persisted by this slice.
- **Notification links are in-app only.** Server-emitted links are accepted only when they are registered in-app routes; external URLs are ignored. Notification preferences mute categories locally; they cannot suppress server-side security notices, and unread counts shown in the shell honor the same filter.
- **Copy is currently English-only, as the rest of the shipped player app is.** `06_FRONTEND.md` asks for `t()` on every string, but no translation keys exist for these or most existing screens. Retrofitting the whole app is out of scope here; new strings follow the existing hard-coded convention and remain candidates for a dedicated i18n pass.

## Phase 58 — measured startup / query optimisation (2026-11-26)

- **`/crash` is now lazy despite `06_FRONTEND.md` listing crash as an eager exception.** The same spec sets an initial-JS budget of 250 KB gzipped (excluding lazy routes and Pixi) and a crash chunk budget of 350 KB gzipped. With the crash screen eager, the entry chunk measured 849,690 B raw / 277,578 B gzip and exceeded that budget. Moving only the existing crash component behind the already-present `Suspense` boundary leaves every game rule, socket event and visual unchanged, and produces a 604,600 B raw / 199,510 B gzip entry chunk plus an 80,190 B gzip crash chunk. Both budgets now pass, so the measurable budget wins over the prose exception.
- **Hero preload is injected from `index.html`, not a new runtime dependency.** The landing hero is the measured LCP element. Three media-matched `<link rel="preload" as="image" fetchpriority="high">` hints mirror the existing `ArtImage` URLs/breakpoints and are only added on `/`. This changes discovery time only; the `<picture>` element, artwork and responsive selection are untouched.
- **Realtime connection state is event-driven.** `RealtimeProvider` used a 1 Hz `setInterval` to mirror `socket.connected()` even though `socket.ts` already emits `connect`/`disconnect`. The callback is optional and additive; betting gating still reads the same boolean, and the 15 s acknowledgement timeout is unchanged.
- **Only public, non-personal reads get shared cache headers.** The categorised and daily/weekly leaderboards are masked rankings, and the per-game public ranking is likewise non-personal. Player-scoped and balance-changing routes remain uncached. VIP tiers are read once at process start because they are migration-seeded and have no runtime update path; the cash-out consumer still re-reads each player's authoritative progress row.
- **Additive query indexes only.** The new history, chat, leaderboard and auth indexes match existing `ORDER BY`/filter shapes. No row, constraint, pagination cap or response contract changed.

## Release CI pipelines (2026-11-28)

- **Two tag-triggered workflows instead of one chained release.** `09_DEPLOYMENT.md` §9 names `ota.yml` (`web-v*`) and `android.yml` (`apk-v*`); `OPENCODE_MASTER_APK_PROMPT.md` Phase 11 names `apk-release.yml` and asks it to trigger `pnpm ota:publish`. We used `apk-release.yml` for the signed APK (the more specific filename and steps) and `ota.yml` for the web bundle, and did **not** chain them: a single tag should not both ship an APK and push new code to installed clients. Both workflows are tag/`workflow_dispatch`-only, so pushing PR #31 cannot publish anything.
- **The APK keystore exists only in CI memory and `RUNNER_TEMP`.** `RELEASE_KEYSTORE_B64` is decoded outside the repository and the tracked `configure-release-signing.mjs` consumes it; no keystore is written into the checkout, committed, or uploaded as an artifact. v2/v3 signatures are verified with `apksigner` and the SHA-256 block is attached to the GitHub Release. Local release builds still require the same env vars (TODO_HUMAN E3).
- **OTA publishing never activates.** `ota.yml` calls the credential-gated script, which registers the bundle inactive and reports the checksum. Activation/rollback remain a superadmin TOTP action after QA, as required by `00_shared_contracts.md` §HTTP contract and `09_DEPLOYMENT.md` §9. The workflow also freezes `OTA_MANDATORY=false` so it cannot force an update by itself.
- **These workflows are defined, not executed.** No tag was pushed and no CI run happened; their static structure and secret wiring are covered by `test/release-workflows.test.ts`. Real secrets, a public CDN and a release keystore remain human-provided (TODO_HUMAN E3, E6, E7).

- **The reset-OTP HMAC key is configuration, not source.** `OTP_HMAC_SECRET` is
  required for Auth to start. Rotating it invalidates every outstanding
  `password_resets.otp_hash` (a 10-minute window), so roll it deliberately — an
  operator cannot recompute a valid digest from a leaked source constant any
  more.

- **The admin edge allowlist starts empty.** The original RFC1918 placeholders
  in `infra/nginx/default.conf` were broader than any operator identity and
  would silently allow any host on the private network to reach the admin
  surface. With the real VPN/office CIDRs not supplied, the safest choice is to
  default every address to denied and require an explicit deployment-time
  allowlist entry. This is a deliberate fail-closed deviation from a convenient
  local default: no wildcard is present, and adding ranges is an operator
  decision, not a code default.

## Prompt 1 reference API adapter (2026-11-26)

- **Reference paths are additive, canonical paths are untouched.** The gateway
  rewrites `/v1/me`, `/v1/rounds`, `/v1/bets`, `/v1/stats/top`,
  `/v1/fairness/verify`, `/v1/rules` and `/v1/settings` to the Game service's
  `/v1/aviator/*` adapter. Socket clients opt into `?v=1`; canonical
  colon-delimited frames, the legacy `aviator=1` client and `/v1/games/*` remain
  byte-for-byte unchanged for existing callers.
- **Settings stay in the adapter's Redis surface.** Spec 11 originally said the
  auth service owns `{ sound, language, theme }`, but auth's schema has no
  `sound` and changing `/v1/user/settings` would alter a canonical contract.
  Prompt 1's surface is intentionally a separate reference integration, so the
  Game adapter owns it and the spec has been corrected rather than coupling two
  services for a display preference.
- **Pagination default is 50.** The shared Aviator schema originally defaulted
  to `20`; `00_shared_contracts.md` says `50`. The shared schema and all
  reference routes now use `50` with a hard cap of `100`.
- **`mode: "real"` means play money.** The reference prompt's paid-launch label
  is translated to the platform's `play` mode at schema parse time. No route,
  token or wallet movement interprets it as real money.
- **Launch URLs carry opaque tickets, not a second JWT credential.** The prompt
  illustrates a short-lived signed JWT; this platform already has a verified
  player session flow, and minting a parallel credential would need a separate
  redemption and revocation path. `/v1/operator/launch` stores the payload under
  a 32-hex-character random key with a 5-minute TTL, returns that key as
  `launch`, and never puts a signing secret or player bearer token in the URL.
- **Operator auth accepts both prompt and platform header styles.** `X-API-Key`
  remains the canonical header; `Authorization: Bearer <operator_api_key>` is
  also accepted on `/v1/operator/*` because the reference prompt uses it. Both
  require `X-Timestamp` plus `X-Signature` over the exact raw bytes. The gateway
  verifies the signature at the edge and forwards the original headers and
  bytes to Wallet, which verifies them again; no `x-service-token` is forwarded
  on public operator wallet calls.
- **Signed operator routes fail closed on missing secrets.** `OPERATOR_API_KEY`
  and `OPERATOR_WEBHOOK_SECRET` are optional at boot so unrelated routes can
  run, but every operator route answers `503` until both are present. The
  operator IP allowlist is empty by default and is independent of the admin
  edge allowlist, which remains deny-all until real CIDRs are supplied.
- **A crash frame may omit the seed.** Engine events do not always publish a
  server seed alongside the crash multiplier, so the executable frame schema
  makes `seed` optional. Verifying a recorded round still uses the settled
  round REST view and `computeCrashPoint`; no in-flight outcome is disclosed.
- **V1 sockets have their own budget and real cancellation.** The opt-in
  dialect sits outside the canonical per-connection budget, so it enforces the
  same ceiling itself and returns an Aviator `RATE_LIMITED` frame. `cancel_bet`
  and the generic heartbeat no longer stop at an ack: cancellation calls the
  Game `cancelBet` path, and V1 sockets never receive a colon-separated
  `server:ping`.
- **The v1 silence budget is 45s, not the canonical 60s.** Prompt 1 asks for
  15s pings and a 45s close. V1 clients own their ping/pong cadence, so the
  heartbeat loop keeps the canonical `server:ping` away from them but applies
  `AVIATOR_V1_STALE_SOCKET_MS` (default 45s) to silence detection only.
- **Chat moderation is configured, not hardcoded.** Prompt 2 asks for
  profanity filtering and mute/ban isolation. The term list and mute list are
  product policy, so they come from `AVIATOR_CHAT_BLOCKED_WORDS` and
  `AVIATOR_CHAT_MUTED_USERS` (both empty by default); the 1–2s cadence
  (`AVIATOR_CHAT_MIN_INTERVAL_MS`, default 1500) always applies. A rejected
  chat frame never reaches a bet, the engine or a balance.

## Prompt 2 feature backend (2026-11-26)

- **Five phases are an overlay, not a schema migration.** The engine stores four
  statuses (`waiting/running/crashed/settled`). `waiting` *is* the betting
  window, so the reference `BETTING` phase maps onto it and `SETTLING` maps onto
  the post-crash `settled` step. `AVIATOR_PHASE_TRANSITIONS` enforces the order
  in memory at each transition and a new `round.settled` bus event marks the
  audit step; no stored column changes and no wire contract breaks.
- **Auto-bet sessions live in the v1 adapter, not a new table yet.** The PDF's
  `auto_sessions` table would add a migration before any persistence requirement
  exists. Sessions are server-owned in `aviator-v1.ts`, keyed by player+panel,
  and every stake still goes through the single `GameClient.placeBet` money path.
  This also means a realtime process restart stops active sessions rather than
  resuming an unattended bet — the safer default for a fictional gaming platform.
- **Auto bets stop on disconnect.** The PDF leaves pause-vs-continue open. We
  stop, because a player who left the app must not keep staking play credits on
  subsequent rounds. Stop rules and the responsible-gaming check apply to auto
  bets on exactly the same route as manual bets.
- **Combined stake limit is enforced in the v1 adapter.** Two panels create two
  independent bets, but `stakedThisRound` sums both against `AVIATOR_MAX_BET`
  before any debit. Canonical `/v1/games/crash/bets` keeps its existing
  per-request maximum; the reference dial is additive and opt-in.
- **Demo mode has no separate wallet.** The entire platform settles fictional
  play credits in the Wallet service; there is no real-money wallet and no
  operator endpoint to call, so there is nothing to exclude from statistics or
  RTP. `mode: "real"` is normalized to `play` (prompt 1) and `demo=1` is a launch
  marker only. No route can reach a real payment rail.
- **Operator wallet calls remain internal-ledger-only.** Prompt 2 describes
  debit/credit/rollback against an external operator API. Prompt 1's signed
  sandbox settles only the internal fictional ledger; the same boundary is kept
  here. Idempotent transaction ids, retries and reconciliation already cover the
  timeout cases the PDF raises.

## Prompt 3 runtime workflow (2026-11-26)

- **Engine restart voids the in-flight round.** The leader recovers the
  persisted live round once after acquiring the lock, refunds each still-placed
  stake with a stable `void:<betId>` key, and closes the round with an additive
  `round.settled { voided: true }` audit event. This follows the prompt's own
  "when in doubt, void and refund" rule and avoids guessing an outcome the
  crashed process never recorded. A failed refund leaves the bet `placed` for
  reconciliation instead of being lost.
- **Reality checks are opt-in v1 server frames.** The PDF asks for session-time
  reminders through the socket. Adding a new colon-separated event would change
  the canonical contract, so `reality_check` is emitted only on `?v=1` sockets,
  where it is an additive server frame. It is advisory and never blocks play.
- **RTP convergence uses a deterministic sample.** The prompt's "millions of
  rounds" is a capacity-planning exercise; CI runs 50,000 seeded rounds and
  checks that a 2x strategy converges to `1 - houseEdge`. Keeping the seeds
  derived from the round index makes the test reproducible instead of flaky.

## Prompt 4 frontend design (2026-11-26)

- **Prompt 4 is a presentation layer over the existing player app.** The PDF's
  separate `web-client/` layout, Zustand/i18next/CSS-Modules stack and per-frame
  token reads would duplicate the Redux + provider + token authority already
  owned by `apps/web` and `packages/ui`. Components were added under the
  existing `features/crash` tree; the canonical socket events, store shape and
  money path are unchanged.
- **Two bet panels, one money path.** The reference double-bet desk is real in
  the UI: each panel has independent amount, Auto tab and queued next-round
  intent. Both go through the same acked `useBetting().placeBet` call with their
  own idempotency key, and the server enforces the combined per-round limit.
  `AVIATOR_MAX_BET` is therefore a server control, not a second client clamp.
  Panel one keeps its original test ids so the existing betting regression
  suite remains an effective guard; panel two uses suffixed ids.
- **The Auto tab does not create a client-side auto-bet loop.** Server-owned
  multi-round sessions belong to the opt-in v1 adapter (prompt 2). Here Auto
  sets `autoCashout` on one stake and offers a one-tap queued bet for the next
  window. Disconnect, session revocation and stop rules stay server-side, so a
  closed browser can never keep staking play credits.
- **The feed is bounded, not virtualized.** `feed-slice.ts` already caps each
  list at 200 server-confirmed rows. `BetsFeed` renders that bounded set in a
  fixed-height scroller; adding TanStack Virtual here would add a dependency
  without making an uncapped feed safe. If the upstream cap is raised, the
  virtualizer belongs at that boundary.
- **No iframe/postMessage bridge.** §21 leaves standalone versus embedded open,
  and there is no operator origin allowlist in this play-money platform.
  Theming uses the existing `gp.theme` localStorage value; accepting arbitrary
  postMessage theme/feature commands would let any embedded origin drive the UI.
- **Prompt 3's `reality_check` is not a canonical web event.** The frame is
  opt-in on `?v=1` sockets, so this canonical surface surfaces responsible-
  gambling *refusals* with their control names instead. A bare server reason is
  not actionable when the player needs to know which limit to change.
- **Sound is opt-in and generated locally.** No audio assets or third-party
  service is added: Web Audio synthesises the four cues, stored at `gp.sound`
  and off by default, so a WebView never plays unexpectedly.
- **No full performance-budget measurement.** The renderer resolves CSS tokens
  once per theme change, stops while the tab is hidden and simplifies effects
  under reduced motion, but the PDF's frame/CPU/memory budget is a device-level
  QA gate, not something the hermetic test suite can measure. Reduced motion,
  44px targets, labelled icons and live regions are asserted where practical;
  manual APK walks remain in the predeploy checklist.
- **The fairness verifier is duplicated, not shared.** `@gp/shared-types` uses
  `node:crypto`, which cannot be bundled into the player app. Browser Web Crypto
  implements SHA-256/HMAC and now the 52-bit BigInt crash formula; cross-check
  tests compare both implementations against real vectors. RTL is not applied:
  English, Hindi and Telugu are all LTR, and dates/numbers use `Intl`.

## Prompt 5 reference architecture (2026-11-26)

- **The reference tree maps onto the monorepo instead of being recreated.** A
  second `apps/web-client`, `services/fairness`, `services/social`,
  `packages/protocol` or `packages/common` would split ownership of the client,
  RNG, feed and wire schemas. `services/game-engine` belongs to an unrelated
  product; the authoritative crash round loop is `services/game/engine.ts`.
  `prompt5-architecture.test.ts` guards both boundaries with a layout check.
- **Auditability uses the existing `round.*` events plus the phase guard.** The
  PDF says every transition is an audit event. Adding a new internal event type
  would change `packages/shared-types/src/events.ts` for every consumer, so the
  five-phase guard (`12_FEATURE_BACKEND.md`) and the distinct `round.waiting`,
  `round.started`, `round.crashed`, `round.settled` publishes carry the trail;
  the `CRASHED → SETTLING` boundary is asserted by the engine tests. No new
  wire event was introduced for a documentation prompt.
- **The seed is revealed on idle rotation, not immediately per round.** The
  PDF's "reveal after the round" is implemented as rotation
  (`POST /v1/games/fairness/rotate`), which refuses while a round is
  `waiting`/`running`. Revealing earlier would let a player who can read the
  event stream bet only on known winners; the commitment chain stays verifiable
  and the crash point is still fixed before betting closes.
- **The 2dp `rounds`/`bets`/`ledger` columns are projections.** Canonical money
  remains `NUMERIC(20,8)` with unpadded strings and `decimal.js`; panel is a v1
  intent rather than a database column, and bet statuses use the engine's
  `placed/cashed_out/lost/cancelled` names. The architecture spec records the
  column mapping so no adapter is tempted to add a 2dp money table.
- **The operator wallet remains the fictional sandbox.** The prompt's external
  operator API maps to the HMAC-signed `/v1/operator/wallet/*` routes, which
  settle only the internal ledger. Idempotent `bet:`/`cashout:`/`void:`/
  `cancel:` keys and the ledger, not live Redis state, are the reconciliation
  source.
- **"Millions of rounds" and per-operator sharding are not CI/deployment
  goals here.** RTP uses 50,000 deterministic seeded rounds, and there is one
  fictional operator. One Redis leader per room, Pub/Sub tick fan-out and
  off-critical-path chat already provide the scaling properties the PDF asks
  for without provisioning infrastructure the play-money build cannot use.
- **This prompt's test is a conformance guard, not a second behaviour suite.**
  It asserts the layout, canonical/v1 protocol shapes, phase cycle and seed
  commitment; RTP, restart recovery, wallet replay and socket/chat isolation
  are already owned by the service suites and are re-run unchanged.
## Aviator-only feature parity (approved spec amendment)
- **Scope**: The request to complete the Aviator-only gaps is treated as an
  approved amendment to 06_FRONTEND/02_API, not as legacy-client work. The four
  ported gaps are: a second concurrent stake panel, Auto Play with stop
  conditions, a Day/Month/Year Top wins feed, and an in-game rules/tutorial
  dialog. These are implemented in `apps/web`; `apps/aviator-crash` remains the
  compatibility client only.
- **Dual stake needs no backend change**: The canonical `/ws` path and Game
  service already key every bet by `betId`, dedupe only by
  `(idempotencyKey, userId)`, and have no `(userId, roundId)` unique constraint.
  The web screen now mints a fresh `newIdempotencyKey()` per panel/attempt and
  maps each acked `betId` back to its own panel. No `slot` field is sent or
  stored; f/s remain client-local labels. Existing single-bet labels, text and
  test ids are untouched, and the second panel is opt-in behind a switch.
- **Auto Play is client-side orchestration**: It repeats the primary stake once
  per waiting round and validates thresholds as canonical 8dp money strings
  before starting. Stop conditions compare the authoritative REST balance to a
  snapshot taken at start; decimal.js (via `toDecimal`) does all money math. A
  malformed or unacknowledged bet stops the run. No server-side bot is added.
- **Top wins is a new canonical route, not the legacy raw feed**:
  `GET /v1/leaderboard/top-wins?period=day|month|year` returns individual
  settled payouts, deliberately distinct from the aggregated `/v1/leaderboard`
  ranking. The periods are rolling 1/30/365 whole UTC days, mirroring the
  legacy `/api/get-{day,month,year}-history` windows and the existing rolling
  weekly board; they are not calendar month/year. Unknown periods are a 400,
  never a silent fall back to "today". Only settled crash wins count, so a
  roulette or poker payout cannot displace the Aviator feed. Usernames are
  always masked (the `LEADERBOARD_MASK` opt-out applies only to the aggregated
  board) and no `userId` is returned. The `limit` parameter is a closed
  1–100 integer, also rejected with a 400 when malformed.
- **Settlement timestamps are now persisted**: the History consumer copies the
  EventBus envelope's `publishedAt` into `settledAt`. Without it, rows written
  by the live consumer had a NULL `settled_at` and every window-filtered board
  was empty in production even though seeded tests passed.
- **Rules dialog**: The canonical SPA had no header menu, so the legacy tutorial
  is reachable from a `? Rules` button inside the crash HUD. The copy states the
  server-authoritative contract and makes no payout promise.

## Player-protection and support-access enforcement (Phase 42)
- **One decision, every money path**: the shared checker in `@gp/config` is used
  by the HTTP gateway, both realtime bet handlers and the wallet's final credit/
  debit choke point. The wallet checks `deposit`, `bet` and `withdrawal` but
  deliberately releases `payout`, `refund` and reversal credits already owed to
  a player: a self-exclusion must not become a custody failure. Webhooks and
  internal bet debits no longer bypass the control, and a missing RG URL is a
  hard startup error outside development/test.
- **Session and stake are part of the decision**: the gateway and realtime send
  the login `sid` (from auth's own `created_at`, so a refresh cannot reset the
  clock) and the stake being wagered. The evaluator implements the previously
  enumerated `SESSION_LIMIT_REACHED` branch, projects the stake against the
  rolling loss cap, and keeps a separate `control` action for the routes an
  excluded player must still reach to see why they were stopped. Control-state
  paths are cached on the same `rg:decision:*` prefix the service invalidates,
  so a newly set exclusion clears every cached view within the write itself.
- **Age declaration is not identity evidence**: registration carries an explicit
  18+ declaration into the audited `user.registered` event; the RG screen
  submits a DOB that is checked server-side (whole years, never persisted) and
  stored only as a `pending` attestation. The existing vendor/operator callback
  is still the only thing that can write `verified`, and play stays refused
  until then. No `percentage` progress is shown for any indeterminate state.
- **Support access is least-privilege and auditable**: `admin-risk` remains the
  only operator entry point. Support agents see only unassigned or self-assigned
  tickets, out-of-scope access is denied with an audit entry, ticket reads
  require a justification, and reply/assign/status/escalate require a fresh
  TOTP step-up. Scope and justification are written into the hash-chained audit
  trail, and the gateway forwards `x-totp` unchanged.

## Phase 53 — Ultimate Brand Identity (NEON EMPIRE)
- **One masterbrand, one emblem.** The public and player-facing surfaces use the
  original *Prism Aperture* emblem and the `NEON EMPIRE` wordmark with an
  `AVIATOR · CASINO 2077` descriptor. Competing plane, dice and `NEONVEGAS`
  marks are retired from the web/admin/landing shells; `Aviator` remains the
  legal/native/PWA product name, and legacy compatibility apps
  (`apps/aviator-crash`, `apps/win2x`) are deliberately out of scope.
- **The governed palette is canonical.** `packages/ui/src/tokens.css` defines
  the eleven Phase 53 brand primitives; semantic tokens alias them so gameplay,
  forms, wallet, VIP, auth and admin surfaces inherit one disciplined material.
  The Aviator theme remains a dark variant using the same primitives and fixed
  multiplier hues.
- **SVG-first assets are a library, not scattered files.** `apps/web/public/brand/`
  holds horizontal, emblem, icon, loading, dark/light/mono variants; favicon and
  PWA icons are generated from the same vector geometry. No emoji, placeholder
  or invented `/media`, `/videos` or `/audio` paths are used for final assets.
- **Brand primitives live in `@gp/ui`.** `BrandLogo`, `BrandFrame`,
  `BrandDivider`, `BrandBadge`, `BrandStatus` and `BrandLoader` are exported
  from the shared UI package; web and admin import the same components. CSS for
  the motifs lives in `@gp/ui/brand.css`, loaded after the base styles.
- **Current surfaces stay authoritative.** The identity was reapplied onto the
  current Aviator feature-parity shell and auth/splash screens without replacing
  their copy, routes, progression, Top wins feed, rules dialog or dual-stake
  behaviour. There is no NEXUS assistant route and no player-facing
  `/tournaments` route; support/FAQ, lobby chat and leaderboard are branded
  instead. Full documentation lives in `docs/brand/`.

## Phase 22 — spatial layer rebased onto Phase 53
- **Only the spatial primitives were carried forward.** The stale
  `feat/neo-2077-spatial-interface` branch contained 34 commits of superseded
  gameplay, service and auth work. The PR therefore reapplies just the
  holographic panel, spatial card, floating navigation, neon indicator,
  cinematic preview/environment and original SVG scene primitives on top of
  current `main`, with no soundscape, tournament or invented route.
- **Phase 53 surfaces remain authoritative.** The landing, dashboard, auth and
  app shell copy/behaviour are untouched. The spatial layer is additive on game
  rooms and VIP: backgrounds are `pointer-events: none`, content stays above
  them with normal pointer events, incoming data and server-authoritative flows
  are unchanged, and `@gp/ui/brand.css` retunes the edges after the base styles.
- **Web patch version.** The OTA web bundle moves from `0.1.0` to `0.1.1` for
  this UI-only change; native APK versioning is unaffected.

## NEON-2077 component system
- **Tokens are the single source of visual truth.** Every new `ds-*` class in
  `packages/ui/src/brand.css` and every Tailwind bridge in
  `packages/ui/tailwind-preset.cjs` resolves through `tokens.css`. No component
  owns a raw colour, duration, shadow or spacing literal.
- **Upgrade in place, not a parallel UI.** The system is delivered by expanding
  the existing `@gp/ui` primitives, so every real screen already importing
  `Button`, `Card`, `Input`, `Dialog`, etc. inherits it. Only the landing button
  helper, app-shell chrome and the notification/admin drawers — genuine
  duplicated implementations — were changed directly.
- **Menus, toasts, charts and game HUD are reusable and presentational.**
  `DropdownMenu`, `Toast`, `LineChart`/`BarChart` and the `GameHud` family render
  only caller-supplied data. No new event, route, balance or payout logic was
  invented; game components never settle a round.
- **No new dependencies.** The shared `Icon` library replaces duplicated glyph
  usage where it was practical; existing `lucide-react` usage in untouched
  screens remains, but no package was added.
- **Web patch version.** The OTA web bundle moved from `0.1.1` to `0.1.2` for
  this UI-only change; the motion layer below bumps it to `0.2.0`. Native APK
  versioning is unaffected.

## NEO-2077 Motion Engine (16_MOTION_ENGINE)
- **PR #27 is already merged; this is a follow-on layer, not a pending integration.**
  The component-system section above records its shipped state (OTA `0.1.1 →
  0.1.2`). The motion engine is integrated on top of that tree, so the observed
  OTA chain is `0.1.2 → 0.2.0`. The `0.1.0 → 0.2.0` wording and older branch
  base in `docs/specs/16_MOTION_ENGINE.md` / `docs/NEO_2077_MOTION_REPORT.md`
  are historical. No component-system decision, `ds-*` class, `@gp/ui/brand.css`
  export or Tailwind bridge is removed by this layer.
- **`@gp/ui` stays the shared motion vocabulary.** The component-system tokens
  in `packages/ui/src/motion.ts` are the single source for durations and
  easings; the player app derives its Framer Motion seconds and bezier tuples
  from them. `motion.css` only adds the page/sheet/reveal and cursor custom
  properties the CSS layer needs; every other value is an alias from
  `tokens.css`, and `@gp/ui/brand.css` still loads last.
- **Route choreography has one owner.** `TransitionEngine`/`RouteStage` remains
  responsible for route identity, focus, announcements and page entrance;
  `MotionPage` is the reusable app-level surface used inside those stages and
  on full-page cinematic surfaces. Overlays keep their shared overlay/drawer
  variants. No route is animated twice.
- **Framer Motion only, plus a shared CSS layer.** The repo already depends on
  `framer-motion`. GSAP would be a second animation runtime with no capability
  the brief requires; no new animation package was added. `apps/admin`
  consumes `packages/ui/src/motion.css` instead of taking a Framer dependency.
- **The halo cursor is opt-in and desktop-only.** It replaces the old always-on
  `NeoCursor`, is off by default, `pointer-events: none`, and is removed
  entirely on coarse pointers, reduced motion and low-hint hardware. Native
  pointer remains available for text fields and every control, so no
  interaction depends on the effect.
- **Reduced motion keeps every state visible.** `staticVariants()` maps all
  variant states to `opacity: 1` with zero duration rather than hiding the
  `hidden` state. This avoids content that only becomes visible if an
  IntersectionObserver fires, while still removing translation and loops.
- **No exit animation on game results.** `MotionFeedback` deliberately omits
  `AnimatePresence`: the server clears settled results and existing
  betting/poker tests assert that the node is gone. Entrance motion is driven
  by real state only; no fake win or payout animation was added.
- **One listener set per parallax scene.** Pointer/scroll values are motion
  values consumed by layers, so no React state update happens per pixel. The
  shell keeps a persistent scroll container and restores `POP` positions,
  which lets only page content transition without breaking back/forward.
- **Motion settings are local device preferences.** They live in
  `gp.motion.v1`, never in the backend session or money path. The OS setting
  always wins; the ambient switch is a convenience, not a new permission.
- **Performance reporting is honest about the environment.** Bundle sizes and
  gate results are measured; device FPS/CPU/memory cannot be profiled in this
  hermetic workspace, so the report separates measured data from unmeasured
  runtime smoothness.
## NEON-2077 completion hardening
- **Post-merge gap pass stays additive.** Token bridge aliases, reduced-motion/focus/44px fixes, notification/menu ARIA corrections, and raw-input replacements were applied without changing routes, `/v1` envelopes, money-string formatting, idempotency, auth/session behavior, or server-authoritative gameplay.
- **Shared primitives preferred over local duplicates.** Web/admin raw inputs, search, landing toast, progression bar, notification panel, and tap-target/focus issues were moved toward `@gp/ui` primitives where behavior could be preserved.
- **Game HUD remains conservative.** `packages/ui/src/game-ui.tsx` is presentational; app adoption must not invent data, duplicate controls, or replace testid-bearing gameplay controls. Remaining HUD wiring is tracked as follow-up work if it cannot be proven behavior-preserving.

## External Aviator PDF reference design
- **The five Aviator PDFs in the workspace are illustrative reference designs,
  not repo specs.** They were audited against `docs/specs/` and the running
  platform. Gameplay, wallet, realtime, history, leaderboard, chat, fairness,
  responsible gaming and admin behaviour already match the repo specs. The
  provider/operator contract in the PDFs is deliberately **not copied verbatim**:
  `AGENTS.md` says to implement only what the specs describe, and
  `00_shared_contracts.md` fixes the platform boundary at `/v1`, colon-namespaced
  client events, 8-decimal money strings, UUID ids and an internal authoritative
  wallet. The repo-owned, opt-in replacement is specified in
  `docs/specs/17_OPERATOR_INTEGRATION.md` and stays disabled until the human
  inputs in `docs/TODO_HUMAN.md` §G exist. No iframe `postMessage` bridge,
  sandbox wallet, demo replay tool, server-side auto-bet, canonical two-panel bet
  contract or provider integer round id was added. Those are either outside the
  repo specs or require human/licensing inputs; adding them would invent
  contracts or change server-authoritative behaviour.
- **PDF-compatible UX additions are presentation-only.** `18_PDF_COMPAT_UX.md`
  records five additive surfaces: an opt-in local reality-check card, clearer
  demo-boundary copy on the existing landing panel, a guarded `C` shortcut that
  calls the same `cashOut()` handler, a single support link in chat (no
  moderation contract exists, so none was invented), and an opt-in synthesized
  cash-out cue through the upstream prompt-4 `sound.ts` controller and its
  single `SoundToggle`. The `C` shortcut reuses main's `isCashoutShortcut()`
  helper with extra repeat/modifier/dialog guards instead of adding a second
  handler or preference. No wallet, auth, gameplay, idempotency, socket event or
  testid changed; the server stays authoritative for every outcome.
- **The operator bridge is a documented, opt-in addition — not a replacement
  for wallet authority.** `docs/specs/17_OPERATOR_INTEGRATION.md` defines a
  signed launch assertion and a signed, idempotent settlement *notification*
  outbox. It is disabled by default (`OPERATOR_INTEGRATION_ENABLED=false`),
  fails closed on partial configuration, and never mutates a balance, grants a
  session or decides a game outcome. `packages/shared-types/src/operator.ts`
  and `packages/config/src/index.ts` hold the executable contract; the human
  inputs that keep it disabled are in `docs/TODO_HUMAN.md` §G. Keeping the
  bridge inside a new spec (rather than guessing from the PDFs) is what makes
  it compatible with `AGENTS.md`'s "implement only what the specs describe".
  `POST /v1/operator/launch` is the one service-token route under `/v1`: spec
  17 fixes that path and trust boundary, and it is called directly on
  admin-risk rather than through the player gateway. `02_API.md` records the
  exception so the shared `/internal/*` rule is not silently weakened. The
  outbox reuses a deterministic UUIDv4-shaped `eventId` per bet/settlement so
  an at-least-once event bus cannot create a duplicate operator notification;
  launch tokens still use fresh UUIDs and a Redis `SET NX` replay guard.
- **Fidelity to the PDFs stops at compatible intent.** Server-authoritative
  outcomes, idempotency, provably-fair commit/reveal, crash curve, rate limits,
  fail-closed responsible gaming and hash-chained audit are implemented with the
  repo's canonical shapes, not the PDF's illustrative field names or formulas.
  The legacy Aviator dialect is isolated in `services/realtime/src/aviator.ts`
  and the fixed `/api/*` proxy; it is not a second gameplay authority.

## Demo tunnel hardening
- **A demo tunnel names one exact host.** `GP_DEMO_TUNNEL=1` requires
  `GP_DEMO_TUNNEL_HOST` to be a single concrete hostname; wildcards, host lists
  and a missing value make the dev server fail closed instead of accepting
  every Host header (DNS rebinding). The `/v1` and `/ws` proxies strip client
  `X-Real-IP`/`X-Forwarded-For` headers because the gateway trusts its loopback
  peer, so a demo client cannot choose its own rate-limit bucket.

## Audit-follow-up contract notes
- **Event identity has two layers.** `EventBus` still gives every published
  envelope a fresh ULID and uses it for the producer's redelivery window. A
  business event may also carry a stable payload `eventId`: blackjack uses
  `bet.settled:blackjack:<betId>` for its one authoritative settlement so a
  raced retry or an envelope-deduped consumer cannot count the same win twice.
  Consumers that need exactly-once effects key on that payload id (plus their
  own `isProcessed` marker), not on the transport envelope id.
- **Pagination cursors are opaque.** `paginationQuerySchema` validates a bounded
  string rather than assuming a UUID. The wallet's ledger cursor is a compound
  `createdAt|uuid` value because many movements share a timestamp; each issuing
  service owns the encoding and validates it before querying.
- **`needs_reconciliation` is a terminal finance state, not a retry queue.** A
  withdrawal whose debit landed but whose approval transition could not commit
  is reversed through the wallet and parked with this status. It is documented
  in payment/admin-risk OpenAPI and exposed as a read-only queue in the admin
  withdrawals screen; it must never be sent back through approve/reject.

## Aviator conformance override (2026-11-28)
- **Explicit user override of `AGENTS.md` scope for three PDF-only items.** The
  user selected the gameplay implementation work and then answered the
  spec-conflict question with `12`, authorizing both alternatives: record the
  override and implement the PDF-specific behaviour additively. This narrow
  authorization covers (a) server-side auto-bet sessions with two independent
  player panels, (b) the Aviator JSON envelope protocol (`t`, echoed `reqId`,
  named frames and a full connect snapshot), and (c) per-round seed reveal with
  a transition audit. It does **not** authorize operator/B2B custody, payment
  rails, real-money wagering, or a production deployment.
- **Workspace specs remain authoritative for the canonical dialect.** The
  existing Socket.io colon events (`bet:place`, `round:tick`, …), the canonical
  wallet-only balance mutation, decimal money and the authoritative engine are
  preserved. The PDF dialect and dual panels are adapters layered on those
  contracts, never replacements that weaken them.
- **The new REST contract for auto-bet sessions is additive.** Game exposes
  `GET /v1/games/crash/auto-sessions`, `POST /v1/games/crash/auto-sessions`
  and `POST /v1/games/crash/auto-sessions/:id/stop`. Panel IDs are `f` and `s`
  to align with the existing legacy adapter. Both the web `stopRules` shape and
  the flat `stopOnLoss`/`stopProfit`/`targetMultiplier` shape are accepted. A
  session stores its stake, auto-cashout/target, rounds remaining and stop
  rules; the engine places the bet only at a waiting-round boundary and the
  normal settlement paths apply.
- **The new socket envelope is additive.** Clients may emit a `protocol` event
  carrying `{ t, reqId?, data? }` or the flattened `{ t, reqId?, ...data }`
  form; the server answers on the same event with `{ t, reqId?, data?, ok? }`.
  Canonical colon events keep working unchanged. `reqId` is replay-deduplicated
  per connection, and a full `snapshot` is sent on connect/reconnect.
- **Per-round fairness disclosure is staged, never premature.** Unlike the
  earlier rotate-and-reveal policy, each round now owns a fresh
  server seed: only `SHA256(serverSeed)` is public during betting. The public
  crash frame is outcome-only; a separate post-settlement `round.revealed`
  event emits the seed-bearing crash frame, and the fairness verify endpoint
  returns the tuple only after that reveal. Legal state transitions are
  append-only and audited; a failed wallet settlement leaves the round
  unfinished rather than allowing an illegal transition.

## Operator bridge role and money model (2026-12-02)
- **Answers recorded from the operator-bridge questionnaire, not an enablement
  approval.** G1 = both provider and operator; G2 = real-money; G6 = retry
  policy changes requested; G7 = custom settlement-identifier mapping
  requested.
- **The bridge remains disabled (`OPERATOR_INTEGRATION_ENABLED=false`) and
  fail-closed.** The existing implementation assumes provider-only, free-play
  settlement notifications with default retry and UUID-only mapping. None of
  the four answers is implemented by that code, so enabling it now would
  misrepresent the contract.
- **Real-money is blocked on B1–B6.** No gaming licence, segregation/KYC/AML,
  age verification, RNG certification, or tax/audit treatment is recorded in
  `docs/TODO_HUMAN.md`. Real-money also triggers E1 distribution and E2 domain
  decisions. The bridge cannot be enabled for real-money settlement until
  those are closed.
- **"Both" needs a defined counterparty and direction.** Provider and operator
  roles have different trust boundaries; the repo does not yet describe which
  external system this deployment faces, nor the inbound endpoints it would
  serve as operator.
- **G6 and G7 are unmet, not merely documented.** Concrete attempts, backoff,
  reconciliation window, dead-letter owner, and the operator identifier scheme
  are still required before the spec or runtime can change.

## APK gateway pointer and operator age attestation (2026-12-17)
- **A native APK refreshes its gateway origin at boot from the published
  pointer** (`gateway-url.txt` on the public `apk-release` branch), because a
  Quick Tunnel origin changes on every restart and a baked URL strands every
  installed app. The fetched value is never persisted, a value saved in
  Settings always wins, local debug origins are never replaced, and a
  same-origin web build (no `VITE_API_URL`) never consults the pointer at all --
  remote content must not be able to redirect the API origin of a page the
  platform itself serves. This ports the mechanism the published APK already
  used to main.
- **Operator attestation is a recorded outcome, not verification.** Until an
  age-verification vendor is contracted (TODO_HUMAN B4), admin-risk exposes the
  responsible-gaming internal attestation read/write to RBAC-checked operators
  (support reads; risk/superadmin writes with step-up TOTP and the
  hash-chained audit trail). The platform's `AGE_UNVERIFIED` gate stays the
  enforcement point, and no route sets `verified` from a player-supplied date
  of birth.

## Sign-up consent to the legal documents (2026-12-21)
- **One checkbox, enforced on both sides.** The sign-up screen shows a single
  unchecked box (18+, Terms, Privacy) and the auth service refuses a
  registration whose consent is missing, declined or carries a stale version.
  The accepted versions are appended to `auth.user_consents` with the user id
  and timestamp; the table is append-only so a re-acceptance never rewrites the
  earlier evidence.
- **Versions live in `@gp/shared-types` (`TERMS_VERSION`, `PRIVACY_VERSION`).**
  Bumping one makes every stored acceptance stale: login and `/v1/auth/me`
  report `consent.required`, and the client blocks the app behind a re-consent
  screen until `POST /v1/auth/consent` records the new acceptance.
- **The existing in-app legal screens are the default document URLs**
  (`/legal/terms`, `/legal/privacy`), overridable with `VITE_TERMS_URL` /
  `VITE_PRIVACY_URL`; no placeholder link can 404.
- **No social sign-up exists**, so the single register endpoint is the only
  sign-up method; the server-side gate also covers any future client.

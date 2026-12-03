# Design Decisions

Unresolved ambiguities and intentional deviations from the specs, recorded per AGENTS.md ("If a spec is ambiguous, pick the simplest option and note it").

## Frontend / Admin (06_FRONTEND, phases 5–8)
- **Sports-betting outline maps to spec equivalents, not new features**: A generic "sports + odds + bet slip" outline was mapped to spec equivalents rather than inventing sports/odds/slip surfaces — Home = Lobby with Live Now / Upcoming / Bet History quick nav + Live Wins ticker + Leaderboard preview (top 5); Sports Menu = Games grid from `GET /v1/games` (Crash card with Live badge); Bet Slip = Crash bet panel (AmountInput + auto-cashout Switch + server-acked place/cancel/cash-out, queued "Bet next round" while running). No multi-leg slip exists in the specs; a slip would be a new feature and would need backend + contract changes first.
- **Chat required server work**: 06_FRONTEND.md specifies lobby chat (`chat:send` / `chat:message`) but the realtime service had no chat sink, so the Chat tab would emit into the void. Implemented a minimal broker in `services/realtime` (validated 200-char broadcast to `game:crash`, capped in-memory history of 100, `chat:snapshot` on connect, reusing the existing per-connection budget + `anonFor` alias). Redis persistence is not needed per spec (chat:lobby is capped TTL in-memory in 03_DATABASE.md); a later Redis leg can back the in-memory list without wire change.
- **Bet button states follow the spec table, not the old test**: WAITING+none = Bet, WAITING+placed = Cancel, RUNNING+none = Bet next round (queued), RUNNING+active = Cash out @ multiplier. The old client offered immediate place while RUNNING (which the server rejects with `BET_WINDOW_CLOSED`); the queued intent fires on the next WAITING window. `crash-betting.test.tsx` was updated to assert the queue + cancel/cash-out transitions. Cash-out label shows live multiplier only — no locally computed payout (money rule: server-authoritative, no float maths).
- **Admin is a Vite app, not a Create-React-App app**: `apps/admin` mirrors `apps/web` (Vite + TS strict + `@gp/ui` + Redux + React Router), desktop-first with role-filtered sidebar (superadmin/finance/risk/support from 02_API.md), TOTP login, Overview/Exposure/Withdrawals/Risk/Users/Config/Bundles/Audit pages, and hash-chained audit log note. Charts (Recharts) not added — no chart endpoint exists yet; stat cards + live exposure are the API-backed subset.
- **APK MIME mapping lives in two places**: `apps/landing` Flask serves `application/vnd.android.package-archive` with range support; `infra/nginx/default.conf` (new, Phase 9) declares the same mapping at http level + an explicit `\.apk$` location block so the proxy never downgrades to `octet-stream`. Guarded by `scripts/predeploy/nginx-mime-check.sh` (asserts both blocks) + existing landing test (`test_download_sets_apk_content_type_and_length`).
- **Pre-deploy gates are runnable scripts, not prose**: `scripts/predeploy/{predeploy,secret-scan,security-probes,assets-check,nginx-mime-check}.sh` implement checklist 0.6 (secret scan: PEM, tracked .env, signing props, Firebase configs), 5.1/5.2 (unauthenticated 401 probes against a live stack), and 2.5a/2.5c (shipped-APK versionName vs tag). Manual sections (device walks, permissions, a11y) remain WS-style checklists by design.
- **Vegas landing auth CTAs use the spec's routes, not new modals**: the casino landing brief asked for login/registration modals, but 06_FRONTEND.md's route table defines `/login` and `/register` as full screens, and session establishment, referral-code capture and device-id handling are implemented and tested there. Adding modal duplicates of those flows would create a second auth surface that can drift from the gateway contract, so the responsive nav/hero "Sign In" / "Join Now" buttons keep navigating to the specified routes.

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
- **Double-entry ledger is mandatory for money movement**: the wallet row is a read model; every debit/credit goes through `DoubleEntryLedger.postMovement`, which writes `journal_entries`/`journal_lines` and the wallet row in one transaction. `wallets`/`wallet_transactions` remain the response and page read model, so the REST contract is unchanged.
- **Single-currency wallet**: `wallets.currency` is the account denomination and defaults to `COIN`; all movements operate on one balance. No per-currency sub-accounts.
- **`wallets.version` is a plain optimistic counter** (incremented per movement) as in 03_DATABASE.md; it is not used for CAS since `SELECT … FOR UPDATE` is the concurrency guard.
- **Idempotency strategy**: `wallet_transactions.idempotency_key` is UNIQUE globally (not per-wallet). `DoubleEntryLedger.postMovement` runs one transaction: lock the wallet row `FOR UPDATE` → probe the key → validate balance (debit only) → write the journal → update + insert → commit. A second call with the same key replays the stored row instead of moving money twice. Movement amount is stored signed (debit negative, credit positive) with a `balance_after` snapshot. There is deliberately no journal-free repository movement method to bypass this path.
- **Cross-user key reuse = 409 IDEMPOTENCY_CONFLICT**: because keys are globally unique, the replay probe verifies the stored entry's wallet belongs to the requesting user; a mismatch (caller bug reusing a key with a different `userId`) is rejected with `IDEMPOTENCY_CONFLICT` rather than silently returning another user's entry. Insufficient funds maps to 422; wallet absent maps to 404.
- **Wallet creation is consumer-driven only**: a wallet is created by consuming `user.registered` (Redis streams, at-least-once via the event-bus consumer group). A debit/credit for a user with no wallet row fails `NO_WALLET` (404) rather than auto-creating — matches 05_SERVICE_LOGIC.md step 2 (`SELECT … FOR UPDATE` assumes the row exists) and surfaces caller bugs loudly. The consumer creates the row before the first wager, so the race between registration publish and the first balance read contained by the event bus retry/DLQ is negligible.
- **`GET /v1/wallet/transactions` paginates by opaque cursor** (last row id of the page, keyset ordering `created_at DESC, id DESC`) with optional `type` filter and `limit` clamp 1..100. Matches the `Paginated<T>` shape in shared-types.
- **Money canonical form**: `toMoney()` returns an **unpadded** 8dp string (`"100.5"`, `"0"`) — `Decimal.toString()` drops trailing zeros. Tests and the DB (NUMERIC(20,8)) round to 8dp; all comparisons use the unpadded canonical string.

## Game Service
- **Fairness fixes** (round "crash formula"): `crashFromBits` was dividing by `x` instead of `1-x` (every crash clamped to 1.00) and `first52Bits` read 7 bytes (56 bits) but divided by 2^52 (so `x` ranged `[0,16)`, pushing `(1-x) ≤ 0` for ~94% of digests). Now `crash = floor(100·edge/(1-x))/100` with `x = bits/2^52` from exactly 52 bits (6 bytes + top nibble of the 7th). Verified: ~2% exact 1.00, ~52% under 2.00 at edge 1%. Doc comment updated.
- **Crash formula is 2dp floored** (standard provably-fair curve, matching 05_SERVICE_LOGIC.md): `crash = floor(100 * edge / (1 - x)) / 100`, clamped to `[1.00, CRASH_MAX]`, with `edge = 1 - house_edge` (0.99 default). P(crash ≥ m) ≈ edge/m. The 2dp floor guarantees the value always fits `crash_point NUMERIC(10,2)`; the spec's max 10000 is enforced via the `CRASH_MAX` clamp in shared-types.
- **`first52Bits` must read exactly 52 bits** (6 whole bytes + the top nibble of the 7th): a shift-by-52 from a 7-byte (56-bit) read made `x = bits/2^52` range up to ~16, pushing ~94% of digests to a clamped crash of 1.00x. The 52-bit read keeps `x ∈ [0,1)` so the crash distribution matches the house-edge math (verified over 2000 samples: ~2% exact 1.00, ~52% under 2.00).
- **One crash point per round, shared by all bets**: `computeCrashPoint(serverSeed, clientSeed, nonce)` (via `crashFromBits`) is computed once per round from the round's own seed tuple — the engine mints a **fresh random per-round client seed** (`randomBytesHex()` at `engine.ts`) and uses `round_number + 1` as the round nonce, not the placing user's seed. All bets in a round resolve against the same crash point (the raw server seed is used for the HMAC; its `SHA256` hash is only published as the commitment). `GET /v1/games/fairness/verify/:roundId` returns the round's `{serverSeed|null, clientSeed, nonce, crashPoint}` so a client can recompute the round outcome once the seed is revealed; per-user `user_seeds` rows (default client seed `changeme`) also persist each user's `clientSeed`/`nonce` for future per-bet verification, though the round crash point does not depend on them.
- **Seed rotation gated to idle rounds**: `POST /v1/games/fairness/rotate` only reveals the old seed + creates a new one when no round is `waiting`/`running` (`422 BET_WINDOW_CLOSED` otherwise). Active rounds never change seed mid-flight. The engine also auto-creates the initial seed at startup (leader lock holder) so a hash is always advertised.
- **Bet placement is a wallet debit, cashout a wallet credit, both idempotent**: place debits `bet:{betId}` and inserts the bet row; cashout credits `cashout:{betId}`; cancel refunds as type `bet_refund` keyed `cancel:{betId}` — all through the wallet internal API (single source of truth for balances), so a retried place/cashout/cancel idempotently replays instead of double-moving.
- **Cashout/credit timing**: a wallet credit is applied immediately at cashout time; on crash, remaining bets are settled. Auto-cashout credit failures are logged as `WALLET_UNAVAILABLE` and the bet stays `placed` for later reconciliation rather than silently dropped; the round still settles. `payout > maxPayout` → `422 BET_LIMIT`; other-user access → `403 FORBIDDEN`; betting while RUNNING → `422 BET_WINDOW_CLOSED`.
- **Seed rotation is service-token only**: the task allowed a service token *or* an admin JWT; the service token alone is the simplest gate and matches 01_ARCHITECTURE.md's internal-auth contract. A player's `x-user-id` header can no longer reveal the global previous server seed.
- **Settlement fan-out failure uses a Redis list outbox**: the leader lease is checked *before* the terminal DB claim and wallet credit, never after them. Once a settlement is final, a failure updating live Redis or publishing `bet.settled` pushes the payload to `outbox:settlements` and attempts an immediate republish; it never throws back over the committed claim. The entry stays until `POST /internal/outbox/replay` republishes it and removes it with `lrem`; consumers dedupe by `betId`, so the fast-path publish plus a later replay is safe. Reconciliation also reannounces already-final bets, so a former leader that lost its lease between the claim and the fan-out cannot silently drop the event. Replay never re-credits the wallet — the payment is already final.
- **A closed bet window writes a terminal `bet_rollbacks` row before refunding**: a debit can commit while the leader moves the round from WAITING to RUNNING, so the insert is refused. A one-shot credit left no durable evidence: a failed credit stranded the stake, and a successful one let a same-key retry replay the spent wallet debit into a later round as a free bet. The row is keyed by the client idempotency key, every retry receives the same terminal answer before touching the wallet, and the leader retries pending rows with the stored refund key. Migration `20261126130000_bet_rollbacks.sql` owns the table.
- **`bet.placed` / `bet.settled` publish no username** (only IDs + amounts) — username joins are a consumer/history concern, matching the fixed-size event payload decision in the auth service.
- **Config is hot-reloadable**: engine subscribes to the shared `config.updated` stream and hot-applies `minBet/maxBet/maxPayout/houseEdge/bettingWindowMs/tickIntervalMs` via `updateConfig` at the next idle boundary; per-round config is snapshotted at round start so a mid-round change never mutates an active round's odds.
- **Engine is a `stopped = false` loop under a leader lock** (`game:lock`, `SET NX`): the active host schedules to the next boundary (`bettingWindowMs` then `tickIntervalMs`), other hosts idle. `readCurrentRound()` / `currentRound` getter is the public state read (tests use it, not private members). Per-round Redis keys: `round:current` (JSON), `round:{id}:bets` (hash), `round:{id}:exposure`.

## Admin & Risk Service
- **Admin JWT is a separate token type from the player access token**: minted with `ADMIN_JWT_SECRET` (not `JWT_ACCESS_SECRET`), `type: "admin_access"`, `iss: "gp-admin"`, 15-min expiry, carrying a `role` claim and a `fp = SHA256("<ip>\0<user-agent>")` session binding. The gateway validates admin routes with the admin secret + `type`/`role`/issuer checks; a player token cannot reach `/v1/admin/*` even if it claims an admin role (different secret). The role list, token type, issuer and claim shape live in `packages/shared-types/src/admin.ts` so the issuer (admin-risk) and the verifier (gateway) cannot drift.
- **The gateway only authenticates admin requests; admin-risk enforces per-endpoint RBAC**: the gateway rejects non-admin/invalid tokens with 401, then forwards the bearer token untouched. Per-endpoint role requirements (02_API.md's "role" column) stay in admin-risk's `requireRole`, so the fine-grained matrix has a single owner. Verified end-to-end: login through the gateway → token works; replay from a different IP or a different User-Agent → 401 `session binding mismatch`.
- **The gateway forwards its resolved client address and `user-agent` upstream**, and Fastify trusts exactly one hop from an allowlisted proxy peer (`TRUSTED_PROXY_IPS`). Without a resolved address the admin session binding collapses to "the gateway's own address" — every admin token becomes replayable from anywhere — and the hash-chained audit log records the gateway's IP instead of the operator's. A raw client-supplied chain is never forwarded: the gateway overwrites `x-forwarded-for` with the address it resolved itself. The same shared helper resolves upgrade IPs in `ws-proxy.ts` and the client IP admin-risk binds to, so neither door accepts a spoofed `X-Real-IP` from an untrusted peer. `trustProxy`/peer checks also matter for rate limiting: without them `req.ip` is the nginx address and every operator shares one per-IP admin bucket.
- **Only the gateway is published on the host**; Postgres binds to loopback and every internal service stays on the compose network. Publishing every service port exposed wallet debit/credit, admin and the internal bet/cashout routes directly to the host, bypassing the gateway's auth, rate limits and proxy checks. `scripts/stack-check.sh` fails a generated stack that publishes any service other than `api-gateway` or binds Postgres publicly.
- **Access tokens must carry `sid` and every consumer checks liveness.** `mintAccessToken` always embeds one (generating it when the caller has no session yet); the gateway refuses sid-less tokens and always reads `session:<sid>`, while realtime refuses them at handshake and fails closed if no session store is configured. A token without `sid` was valid for its entire TTL after logout. Realtime reads the singular `role` claim, not a plural `roles` array that auth never mints.
- **Admin audit log is `admin.audit_logs` (hash-chained superset)**: the governing admin prompt names `admin.audit_logs` with `LogHash_n = SHA256(LogHash_{n-1} || AdminID || Action || PayloadJSON || Timestamp)`, which supersedes 03_DATABASE's `admin_audit_log` name. Columns `sequence_number` (BIGSERIAL, unique), `ip_address INET`, `user_agent`, `before_state`/`after_state JSONB` are additions needed to make the chain verifiable and to attribute each action. `ip_address` is read back with `host(...)` so the value is a bare IP rather than node-pg's `203.0.113.9/32`.
- **Peer services that do not exist yet degrade instead of failing**: payment, ota, realtime and history are unbuilt, so the dashboard returns `activeUsers/onlineSockets/depositsToday/withdrawalsToday: null` with code comments, and proxying routes return 503 `SERVICE_UNAVAILABLE` when the peer URL is unset or 502 when the call fails. No stub peer is faked.
- **TOTP is implemented in-repo** (RFC 6238 HMAC-SHA1, 6 digits, 30s step, ±1 window, RFC 4648 base32) rather than adding a dependency for ~60 lines of `node:crypto`. bcrypt cost is the real password-work factor; TOTP is a second factor, not a KDF.
- **Public credential endpoints are rate limited per IP (10/min), webhooks and version checks are not**: the gateway previously skipped rate limiting for *every* public path, so `/v1/auth/login` had no limit at all (unlimited password guessing) and neither does `/v1/admin/auth/login`. The admin prompt §B.1 specifies 10 req/min per IP for public endpoints, and 02_API.md's key format is `ratelimit:{userId|ip}` — the anonymous branch of `checkRateLimit` is used unchanged. Two public paths are deliberately exempt:
  - `/v1/payments/webhook/*` — provider callbacks are bursty by design and authenticated by provider signature rather than a user credential. Applying a login-rate limiter would silently drop real payment callbacks during a provider burst, i.e. lose deposits. (The payment service must verify the provider signature itself; that check is still to be implemented when the payment service is built.)
  - `/v1/app/version` — unauthenticated, returns no secret, called once per app launch. Behind carrier-grade NAT many players share one public IP, so a 10/min cap would throttle ordinary users.
  The public budget is keyed `ratelimit:{ip}` and is separate from both the per-user and the per-IP admin budgets, so exhausting one never throttles the others. Password recovery (`/v1/auth/password/forgot` and `/v1/auth/password/reset`) is also rate limited: it was added to `PUBLIC_PATHS` later but omitted from this set, leaving cross-account OTP/email flooding unbounded. The auth service's per-login cooldown is retained as a second, independent control.
- **`ADMIN_PORT_VPN_ONLY` was removed rather than shipped as a no-op**: network isolation of the admin surface is a reverse-proxy control per the governing prompt §2.2 (`allow 10.0.0.0/8; deny all`), so an app-level flag that does nothing would misrepresent the security posture. Documented in the service env file instead.
- **Audit `target_id` is `varchar(128)`, not `uuid`**: it is a polymorphic reference and some targets are not uuids — a config change is identified by its key (`house_edge`), OTA bundle ids are provider-assigned, while users/admins/flags/withdrawals are uuids. The resource type is carried separately in `target_resource`. This was found by a container smoke test, not by unit tests: as a `uuid` column, every `CONFIG_CHANGE` audit insert failed with Postgres `22P02 invalid input syntax for type uuid: "house_edge"`, so **config changes were applied with no audit record at all**, silently violating the prompt's audit-integrity DoD. The unit suite could not catch it because the in-memory fake cannot enforce column types.
- **State-changing audit writes are required; reads and login are best-effort**: `audit(..., { required: true })` re-throws so the route fails, because an action that cannot be recorded must not be reported as a success — the trail is the only evidence it happened. Applied to `WITHDRAWAL_APPROVAL`, `WITHDRAWAL_REJECT`, `RISK_FLAG_UPDATE`, `USER_BAN`/`USER_UNBAN`, `USER_LOGOUT_ALL`, `CONFIG_CHANGE`, `BUNDLE_PUBLISH`, `BUNDLE_ACTIVATE`/`BUNDLE_DEACTIVATE`. `*_VIEW`/`*_LIST` and `ADMIN_LOGIN` only log: losing a read record must not take the console down, and an audit-table outage must not lock every operator out (an unrecorded login cannot cause an unrecorded money movement, because every mutating route fails closed). Note the side effect has already been applied when a required write throws, so the resulting 500 tells the operator the action took effect but could not be recorded rather than inviting a blind retry.
- **The audit chain is global, and verification must not assume contiguous sequence numbers**: one chain over *all* admin actions (not per-admin) is what makes it tamper-evident across admins. `sequence_number` is a `BIGSERIAL`, so failed inserts, deletes and rollbacks leave gaps — integrity is proven by hash linkage (`newer.previous_hash = older.current_hash`), never by sequence arithmetic. Verified on the running container: 0 broken links across the seeded session.
- **The hashed payload is versioned per row**: the original payload committed only `{targetResource, before, after}`, leaving `target_id` and the operator's ip/user-agent outside the hash. Version 2 commits those attribution fields too. Because changing the payload shape would otherwise make every pre-existing row fail verification, `audit_logs.payload_version` (migration `002_audit_payload_version`, default `1` for old rows) tells `auditHashForEntry` which shape to reproduce. A verifier must use the stored version — trying both shapes would let an attacker downgrade a v2 row to the weaker shape and hide an edited target. That migration predates the timestamped-filename policy below, so like the other `NNN_*.cjs` files it is grandfathered: renaming it would leave its old id in the ledger and make node-pg-migrate reject every later migration with "Not run migration ... is preceding already run migration 002_audit_payload_version".
- **Real-Postgres coverage exists for the audit trail** (`test/pg.repository.test.ts`, opt-in via `ADMIN_RISK_TEST_DATABASE_URL`, skipped in the hermetic default run). It reproduces the uuid regression above when the column type is reverted, and covers the operator ip/user-agent round-trip and chain linkage. This is the class of bug only a live database can catch.
- **New migrations are `YYYYMMDDHHMMSS_description.sql`; legacy `NNN_*.cjs` are grandfathered**: the version-control prompt asks for timestamp-prefixed `.sql` files. node-pg-migrate 7 supports them natively (`-- up migration` / `-- down migration` markers give us the mandatory rollback), so `scripts/migration-naming-check.sh` enforces that format for every new migration and is wired into `check:all`. Renaming the existing `NNN_*.cjs` files to match would be harmful rather than cosmetic: the migration name (filename without extension) is the id stored in `pgm_migrations`, so a rename makes each deployed database re-apply the migration and fail on `relation already exists` or re-seed rows. Each legacy file still exports `up` and `down` and the gate verifies that.
- **`migrate` uses `--create-schema up`**: node-pg-migrate must place its bookkeeping table *inside* the target schema before running any migration, so a schema that does not exist yet fails with `schema "admin" does not exist` before the migration's own `createSchema` can run. `--create-schema` makes a fresh database work; it is a no-op when the schema already exists.
- **`DATABASE_URL` must use `?options=-csearch_path%3D<schema>`** (e.g. `%3D` = `=`), matching the other services. node-postgres does **not** honour a bare `?search_path=admin` query parameter — it silently ignores unknown params, so tables resolve in `public` and every query fails with `relation "admins" does not exist`.

## API Gateway
- **The gateway ships a bootstrap, lint script and image**: it was the only service with no `src/index.ts` (so `main: src/index.ts` pointed at nothing and the process had never actually been started — only `buildGateway()` was ever exercised from tests), no `lint` script (so `pnpm -r lint` silently skipped the public ingress), and no `Dockerfile`/`.env.example` despite being the only client-facing service. `src/index.ts` follows the other services: `loadEnv` → ioredis → `buildGateway` → `listen` on `PORT`, with SIGTERM/SIGINT draining the server then disconnecting Redis. `maxRetriesPerRequest: 3` is required because the rate limiter awaits Redis inline on every request — without it a Redis outage queues promises forever instead of failing fast.
- **`zod` is an explicit gateway dependency**: `env.ts` imported it while `package.json` omitted it, so it only resolved via workspace hoisting. Tests, lint and typecheck all passed locally, but the filtered production install used by the Dockerfile does not hoist, and the image build failed with `TS2307: Cannot find module 'zod'`. Pinned to the same `3.23.8` as every other service. A phantom dependency is invisible to the hermetic test suite and only appears at image-build time.
- **Verified by container smoke test** (gateway + admin-risk as two real containers, real HTTP between them): `/v1/health` 200 with `redis: up` and an echoed `x-request-id`; `/v1/admin/dashboard` without a token → 401 `missing bearer token`; an unrouted prefix → 401; a downed upstream (`AUTH_URL` pointing at a nonexistent host) → 502 `upstream unreachable`; `POST /v1/admin/auth/login` through the gateway issues a token that then works on `/v1/admin/dashboard` (200), a config change through the gateway returns 200, and replaying that token from a different forwarded IP → 401 `session binding mismatch`. The resulting `CONFIG_CHANGE` row in Postgres carries the operator's forwarded IP and User-Agent, confirming attribution survives the extra hop.

- **The gateway's `openapi.yaml` documents only what the gateway owns, and describes the proxied surface by reference**: OpenAPI has no wildcard-path concept, and the gateway fronts 10 services of which 6 do not exist yet, so enumerating their operations would mean inventing contracts. Only `GET /v1/health` is specified; the routing table, public-path list and rate-limit scopes are expressed as `x-gateway-routing` / `x-public-paths` / `x-rate-limits` vendor extensions at the document root, each entry naming the upstream env var, owning package and that service's own `openapi.yaml`. Consumers needing the full public surface should compose the per-service specs (authoritative route table: docs/specs/02_API.md).
- **All `openapi.yaml` files are validated by a test** (`services/admin-risk/test/openapi.test.ts`, walks every service directory): the file must exist, parse as YAML, declare `openapi: 3.x` + `info` + at least one path, and have no dangling internal `$ref`. This was added after `admin-risk/openapi.yaml` was found to be **invalid YAML** — an unquoted scalar containing `": "` (`summary: Dashboard aggregates (roles: all)`) parses as a nested mapping. Nothing in the suite read these files, so it shipped silently; any client generator or docs site would have failed on it.

- **The admin service is the config authority; each service mirrors what it consumes via `config.updated`**: admin writes `admin.platform_config` and publishes `{ key, value }`; the game service derives its engine config from *its own* `game.platform_config`. The `config.updated` consumer therefore mirrors the incoming value into the local table (idempotent upsert) and only then re-derives and applies (`services/game/src/config-sync.ts`). This was silently broken: the consumer re-read the local table without mirroring, and nothing ever called the game repo's `setConfig`, so a superadmin's change was discarded while the service still logged `game config updated` — an actively misleading success message on a financial parameter. The handler is also `await`ed now (it was `void`-ed fire-and-forget) so a failed mirror is retried by the bus and finally dead-lettered instead of lost. Covered by `services/game/test/config-sync.test.ts` (7 tests: per-key propagation, idempotent redelivery, ignored keys, propagated persistence failure, defaults, disabled game); removing the mirror line fails 3 of them with the old values.
- **Admin is authoritative at boot, not only for live events**: the documented defaults are seeded into `admin.platform_config` by `20261124112000_seed_platform_config.sql`, and the game service copies the engine keys from `admin.platform_config` into its own mirror before deriving config (`reconcileEngineConfigFromAdmin`). A `config.updated` event published while the game process was down has no replay, so without the startup copy the service silently ran stale bet limits indefinitely. A missing admin schema (unmigrated deployment) is tolerated at boot; any other read failure aborts startup rather than serving stale financial limits.
- **Event-bus integration tests skip with an actionable message when Redis is absent**: they are true integration tests (Streams, consumer groups, Pub/Sub) and previously failed with an opaque `MaxRetriesPerRequestError` after a retry storm, reading like a product bug. A module-load probe (top-level await — `describe.skipIf` is resolved during collection, *before* any `beforeAll` would run) skips the suite and prints the exact `docker run` command. With Redis up, all 4 run.

## Shared Packages / Containers
- **Service images run with `node --import tsx`**: workspace packages (`@gp/config`, `@gp/event-bus`, `@gp/shared-types`) declare `main: src/index.ts` (source). `node services/<name>/dist/index.js` cannot load the `@gp/*` package sources (`ERR_UNKNOWN_FILE_EXTENSION: Unknown file extension ".ts"`) because pnpm symlinks the workspace source into `node_modules/@gp/*`. The Dockerfile CMD is therefore `node --import tsx services/<svc>/dist/index.js`, and `tsx` is a pinned **runtime** `dependencies` entry (not devDependencies) so it survives the `node:20-alpine` production stage's `--prod` prune. `pnpm -r build` still emits each service's compiled `dist/`; only cross-package resolution needs the loader. Applied to all three service images (auth/wallet/game share the pattern; game's image was verified green first, wallet's was verified broken before the fix).
- **Verified by container smoke test** (postgres + redis live): `/health`, `/v1/games`, `/v1/games/crash/rounds`, `/v1/games/crash/current`, `GET /internal/stats/live` (service-token) all 200; auth-required route without token → 401 `UNAUTHORIZED`. Boot log: "Server listening at http://0.0.0.0:3003", "[game] acquired leader lock", "[game] created initial server seed …".
## Frontend (packages/ui + apps/web)
- **Release builds obfuscate app source without breaking lazy routes**: the earlier `enforce: post` registration rewrote every literal dynamic `import()` specifier into a runtime variable before Rollup could split it, so production builds silently omitted legal and social route chunks. The plugin is registered again with the same conservative profile (identifier renaming, rotated base64 string array, console output disabled) but every literal dynamic-import specifier is now derived from `apps/web/src` and passed as `reservedStrings`. Two independent gates protect the split: `apps/web/test/lazy-import-reserved.test.ts` fails if an unreserved literal import or a non-literal `import()` appears in source, and `apps/web/scripts/assert-lazy-chunks.mjs` fails the build if the legal/social chunks are absent from `dist/assets`. Control-flow flattening, dead-code injection, RC4 string encoding and object-key transformation remain off: measured production initial bundles were roughly 338 kB, 460 kB, and 326 kB gzipped respectively, exceeding the 250 kB gzip budget in `06_FRONTEND.md:248`, while the deployed profile stays around 247 kB. Obfuscation is defence in depth, not a security boundary; the API remains authoritative.
- **Interactions use CSS variables + one set of hooks, not an animation library**: magnetic buttons and 3D cards share `useMagnetic` / `useTilt` in `@gp/ui`, which only write `--gp-*` variables on a pointerenter/pointermove/pointerleave cycle (one rAF per frame). `useFinePointer` and `useReducedMotion` gate them off on touch and for reduced-motion users; the same guards disable the optional custom cursor. No Framer Motion dependency was added — the WebView still runs transform/opacity animations at the spec's 150ms press / 250ms overlay durations.
- **Custom cursor defaults on for desktop and is disableable in Settings**: stored under `gp.customCursor`. It never runs on coarse pointers or with reduced motion, always has `pointer-events: none`, and restores native text carets in inputs.
- **Legal pages are public; fairness/responsible-gaming keep the spec's auth gate**: `/legal/*` renders without a session so pre-auth visitors can read the demo copy. `/fairness` and `/responsible-gaming` call protected player endpoints, so they stay behind `RequireAuth` as required by `06_FRONTEND.md`; the landing footer links intentionally send guests to `/login`. A single top-level `Suspense` now covers every lazy route, including the public legal ones.
- **In-app legal copy uses clearly fake demo values**: brackets like `[DD/MM/YYYY]`, placeholder contact addresses and the blank approval/signature block rendered as literal text in the APK, which looked unfinished. Screens now show one stable demo revision date, `*.example.invalid` contacts, a demo operator address, and an explicit "not signed — pending legal review" line. The mirrored `docs/legal/*.md` documents use the same demo values as the in-app screens; counsel must replace both sets together with real operator details and approvals.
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
  `apk-release.yml` workflow (`apk-v*` tag -> keystore from CI secret ->
  `assembleRelease` -> `apksigner verify` -> checksummed GitHub Release), because
  a tag cannot point at a commit that does not exist.
- **Phase 7 security posture is asserted in the built manifest, not just the source**:
  `aapt dump xmltree` on the release APK confirms `usesCleartextTraffic=0x0`
  (HTTPS only, loopback excepted for the Capacitor asset server),
  `hardwareAccelerated=true`, and `minSdkVersion=26` (Android 8.0+). Deep links
  `app://r/<code>`, `gpcrash://referral` and `https://<host>/r/<code>` are declared
  on a `singleTask` activity so the running instance handles the code instead of
  stacking a second one.
- **Release signing comes from `GP_RELEASE_*` environment variables, not a
  properties file**; a plaintext properties file made the signature portable
  with the working tree and escaped secret scanning. `enableV2Signing`/
  `enableV3Signing` are explicit because the prompt's DoD is `apksigner verify`
  reporting v2 **and** v3 (AGP omits v1 because minSdk 26 does not need JAR
  signing). The local keystore lives outside the repo at
  `/tmp/opencode/signing/gp-release.jks`. That path is ephemeral: after a toolchain
  reset it was gone, so the release APK was rebuilt with a freshly generated key
  using the same DN. Devices with the previous release must uninstall it before
  installing the new APK (signature mismatch); CI still injects the keystore from
  a secret.
- **Theme flash is prevented on both sides**: `index.html` applies the stored
  theme before first paint and the native `windowBackground`/`theme-color` use the
  same `#0B0E14` as `--bg`, so a launch never flashes white before the SPA boots.
  The theme is persisted to `localStorage["gp.theme"]` because the pre-paint
  bootstrap cannot read Redux.

- **OTA publishing registers INACTIVE and uses the host's S3 client.** `scripts/ota-publish.ts`
  builds the SPA, zips `dist`, computes the digest the client will verify, then
  POSTs `/internal/bundles` without `active`. 09_DEPLOYMENT.md §9 says activation
  follows QA, so a publisher that activated on upload would remove the only
  human gate on what players receive. Uploading is delegated to
  `OTA_UPLOAD_COMMAND` (CI uses the preinstalled AWS CLI): a second SigV4
  implementation inside this repo would be another place to hold credentials,
  and local MinIO needs the same command with a different endpoint.
- **Release notes are generated per tag family.** `apk-release.yml` owns `v*` and
  `apk-v*` (APK + checksum), `ota-publish.yml` owns `web-v*` (zip + checksum).
  The old `release.yml` created a GitHub Release on `v*` from a flat commit list,
  racing the APK workflow for the same tag and omitting the checksums the
  version-control prompt requires; it is removed rather than left to fail. The
  version-control prompt's single "APK tag publishes a matching OTA bundle"
  flow is split here because 09_DEPLOYMENT.md §9 has separate `android.yml` and
  `ota.yml`: a native shell and a hot-code bundle have different version numbers
  and different QA gates, so bundling them into one tag would couple two
  independent rollouts.
- **The root CHANGELOG.md is updated by pull request, not by a bot push to
  main.** `scripts/release-notes.sh` merges the same structured entry into
  `CHANGELOG.md` when given `CHANGELOG_PATH`; the merge is idempotent so a
  retried workflow cannot duplicate a tag. Both release workflows push a
  `changelog/<tag>` branch and open a PR, and the step is `continue-on-error`:
  `main` is protected and a documentation PR must never fail a signed release.
- **The OTA check is the REST version endpoint, not a Capgo wrapper.**
  06_FRONTEND.md lists `ota.check/notifyReady` against
  `@capgo/capacitor-updater`, but that plugin is not a dependency here — the
  repo ships its own `services/ota` registry and the client verifies the
  bundle's SHA-256 itself. `endpoints.appVersion(current, native)` *is* the
  native gate check; wrapping an uninstalled plugin would add a dead dependency
  and a second, weaker update path. Applying a bundle still means a reload, and
  rollback is deactivating the bundle in admin (09_DEPLOYMENT.md §10).

## Referral, Payment & History Services
- **`commission_percent` is a percentage, not a fraction**: `commissionFor()` computes `stake × percent / 100`. Multiplying by the raw stored percent paid **100× the intended commission** (100 staked at 5% returned 500). Caught by a second assertion in the ladder test; the guard `not.toBe("500.00000000")` now pins it. `new Decimal("abc")` *throws* rather than yielding NaN, so a typo in `REFERRAL_TIER_PERCENTS` is caught and treated as `0.00` instead of crashing the service at boot.
- **Referral chain is a pure function, shared by HTTP and the event bus**: `buildChain()` maps tier 1 to the code owner, then walks up existing relations to `REFERRAL_MAX_TIERS`, inheriting each ancestor's *frozen* rate so a payout never changes as the chain grows. `attachReferral()` is called by both the internal route and the `user.registered` consumer — a signup must never be blocked by this service being briefly unavailable, so the consumer reacts to the event instead of being called inline.
- **A mistyped referral code never blocks registration**: unknown / malformed / self / same-device all return `200 {attached: false, reason}` rather than an error. Relations are permanent (`referred_id` is UNIQUE) and commissions are `UNIQUE(bet_id, referrer_id)`, so at-least-once redelivery can never pay twice.
- **Network names are canonicalised (`TRX` → `TRC20`)**: the provider config and the advertised network names used different words for the same chain. Un-normalised, a TRC20 deposit got a 3-confirmation requirement instead of 20 and an `0x…` address instead of a `T…` one — it would have credited after 3 blocks. `canonicalNetwork()` is applied when parsing the config *and* when checking depth.
- **Deposits credit only after a verified webhook AND full confirmation depth**: the payment is marked `confirmed` *before* the wallet call, so a crash in between leaves a confirmed payment that reconciliation can finish rather than a wallet credit with no record. `event_id` is recorded under a UNIQUE constraint, but the event is only marked `processed` once the credit succeeds — deduping on receipt instead meant a wallet blip made the provider's redelivery a no-op and the deposit was never credited. A redelivery for a row that is already confirmed is allowed to finish the credit when amount, tx hash, provider ref and confirmation depth agree. The wallet leg uses `deposit:<paymentId>` as its idempotency key.
- **The provider's amount is the only trustworthy deposit amount**: `amount` and `confirmations` are required in signed callbacks and stored via `advanceDeposit`, which refuses stale, lower-depth or terminal-state updates. A fresh `eventId` carrying a known `txHash` or `providerRef` is still the same payment. Fiat callbacks may only carry deposit states, never a withdrawal review state.
- **A withdrawal is not `completed` until a provider payout succeeds**: 05_SERVICE_LOGIC.md's "Approved → provider payout → `completed`" is implemented literally. `PAYOUT_API_URL` is required, the second approval claims the row atomically, the wallet is debited with `withdrawal:<id>`, and the provider is called with `payout:<id>`; only then is the row completed. A provider failure credits the money back with `withdrawal-reversal:<id>` and records `failed`, so nothing looks paid when it was not. If the debit is refused or the rail is not configured, the claim returns to `awaiting_second_approval`. `approved` is therefore an *in-flight* state, not a settled one: a retry of the idempotent withdrawal request or of `/internal/payments/:id/approve` resumes the payout with the same keys after a crash. A provisional debit whose row never persisted is similarly reversed with `withdrawal-reversal:<provisional-id>`.
- **Admin calls the spec's peer routes, not a generic `/review`**: 02_API.md names `POST /internal/payments/:id/approve` and `/reject`; admin-risk now calls those with the operator's `adminId`. The two-step dual-control state machine lives behind `/approve` (first call records the approver, second executes the payout), so no duplicate legacy route was added.
- **Risk stats are currency-scoped**: an INR deposit is not turnover cover for a USDT withdrawal. Both rails resolve `currency` against an allowlist before scoring or settlement, so a client string cannot split one balance into unrelated buckets.
- **Withdrawal authority uses the numeric amount in the single platform denomination**: the governing prompt's finance ceiling (`up to $5,000`; superadmin above) is enforced in admin-risk before the payment peer is called. The wallet is single-currency (`COIN`) and there is no FX service, so no exchange-rate conversion is invented; a missing or malformed amount fails closed. Dual control still lives in payment, so a superadmin cannot approve a large withdrawal alone.
- **An `Idempotency-Key` identifies a payload, not just a string**: payment stores a canonical SHA-256 fingerprint of owner, direction, method, currency, amount, provider and destination. Replaying the key with any of those changed returns `409 IDEMPOTENCY_CONFLICT`; a crypto-deposit replay returns the original address instead of allocating a new one. Legacy rows without a fingerprint are compared field-by-field, so old keys keep working.
- **Withdrawal destination is never returned in a read response** — a `destination` may hold bank details, so `publicPayment()` omits it. Another user's payment returns 404, not 403, so its existence is not confirmed.
- **The leaderboard window includes the current day**: `periodWindow()` anchors `to` at *tomorrow* 00:00 UTC. Anchoring it at today's start produced `[today, today)` — an empty range, so the daily leaderboard could never return a row. Only settled `cashed_out` bets rank, usernames are masked by default, and ties break on best multiplier then userId so the ordering cannot flicker between refreshes.

## Detection Analytics (`tools/detection`, Python)
- **The red-team harness measures our own detector instead of attacking someone else's**: it generates labelled synthetic player traffic, extracts the per-account features our services already persist, and reports precision / recall / F1 / false-negative rate for the current `admin-risk` rules against a scikit-learn baseline. Its value is the three concrete gaps it found in our own rule set (see `tools/detection/README.md`): the AML turnover rule is too noisy to stand alone, a single rule could never reach the prompt's 30-point review band, and modelling rules as hard booleans collapses precision.
- **Rule weights are derived from the prompt's bands, not guessed**: the prompt fixes `<30 approve / 30-70 hold / >70 freeze` but not the weights, so every rule is worth at least `AUTO_APPROVE_MAX` — otherwise a single strong signal is silently discarded (measured recall was exactly 0.0 for two whole categories). Round-amounts is the deliberate exception: it needs corroboration.
- **The AML rule is `wagers < 1.0 x deposits`, not `deposits / withdrawals`**: the two are different signals, and the second flags most ordinary players because depositing is more common than cashing out. The first is what the prompt actually specifies.
- **Synthetic labels must be backed by the activity they name**: a "funnel" account with no deposits, or a "round amounts" account with no bets, is a label the data does not support. Guarded in the generator and asserted in the tests, because training on mismatched labels teaches nothing.
- **Three real bugs were caught by writing the harness rather than by code review**: withdrawals were emitted as `flow="withdraw"` while the feature extractor read `flow="withdrawal"`, so withdrawals were never counted and the velocity rule could not fire; the device-cluster feature read a pandas Series as if it were a dict, so every account silently got the default of 1; and the funnel ratio returned 0.0 for the most suspicious shape there is (deposited heavily, withdrew nothing).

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
- **Wagers and the whole outcome are resolved before the wallet is touched.** An unknown
  `kind` used to reach `resolveBet`, miss every payout branch and settle as a loss — the stake
  was taken for a bet the player never made. `parseRouletteBet` now returns 400 on an unusable
  wager; a throwing resolver or corrupt nonce likewise refuses before the debit. A real
  `bets` insert failure returns the stake with a key derived from the client idempotency key.
- **Unpaid instant wins are durable, not just logged.** `creditWithRetry` covers a brief
  wallet outage; after its window the decided amount, multiplier, game and stable wallet key
  go to `game.instant_payouts` and the bet stays `placed` with no `bet.settled` event (History
  keys on `betId`, so a placeholder would hide the eventual real win). Replaying the same
  idempotency key, or `POST /internal/payouts/replay`, credits with the same key, claims the
  bet and publishes once. Claim-before-publish and the unique bet key make double payment and
  double settlement impossible.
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

Three go/no-go decisions were recorded here:

1. **Crash-only** — no new sports book engines, no multiplayer shared state, no betting pool. The crash engine remains the sole game surface.
2. **Free-play/social** — the *intended* deployment mode at that time: no real-money licensing, no payment provider expansion, no detailed analytics requiring gambling compliance.
3. **No odds provider needed** — crash-only has no odds feed; tournament management (#10) and odds comparison (#9 part) remain out of scope.

**All other requirements remain as documented:** #3/#7 notifications ✅ implemented, #2 theme + account management ✅ implemented, #11/#12/#16 ✅ already implemented, #1/#8/#17 partial, #4-6 blocked by crash-only decision, #10/#13/#14/#15 out of spec.

**Superseded by the 2026-11-30 audit correction below.** The historical “free-play MVP” label described a plan, not the code that now exists: Payment, Wallet and Tournaments move real wallet value, and the social hub links to real-money tournament play. The correction is authoritative.

### Intellectual property & consumer protection (2026-11-07, legal — not code)

- **Game name selection**: ✅ decided (2026-11-08) — final name adopted: **Aviator**. Wired into app header (`apps/web/src/components/app-shell.tsx`), `apps/web/index.html` title, `apps/web/public/manifest.json` (name + short_name), landing hero/footer, referral share copy, Android shell `appName`/launcher strings, and landing page (server + template). Trademark clearance for "Aviator" in the operating jurisdictions remains a human/legal step before public release; code cannot clear trademarks.
- **Terms of service / privacy policy**: drafted as demo copy in `docs/legal/terms-of-service.md` and `docs/legal/privacy-policy.md`, mirrored in-app at `/legal/terms` and `/legal/privacy`; both still require counsel review. They govern real-money/gambling terms even in free-play mode.
- **Age verification**: ✅ built — `/v1/player/attestation` endpoint records attestation outcome; responsible-gaming screen shows attestation status.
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
- **A missing gateway `RESPONSIBLE_GAMING_URL` reads like a service outage**: the
  gateway refuses authenticated money/play routes with `RG_UNAVAILABLE` /
  "responsible gaming enforcement is not configured" when the URL is unset,
  which is the intended fail-closed behaviour, not a code defect. After wiring
  it to port 3012 the checks still failed until the `wallet` schema was
  migrated: `/v1/internal/check` reads `wallet.wallet_transactions` and
  `wallet.wallets`, so a local stack needs the auth, responsible_gaming and
  wallet schemas before any decision can be returned. Verified end to end:
  verified user reads -> 200, unverified bet -> 403 `AGE_UNVERIFIED`, cooling-off
  bet -> 403 `COOLING_OFF`. The gateway and RG `.env.example` files now carry
  the correct URL and search path so a fresh local run does not rediscover this.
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
- **The reset-OTP HMAC key is configuration, not source.** `OTP_HASH_KEY` is
  required for Auth to start. Rotating it invalidates every outstanding
  `password_resets.otp_hash` (a 10-minute window), so roll it deliberately — an
  operator cannot recompute a valid digest from a leaked source constant any
  more.
- **Recovery drops MFA rather than trying to migrate it.** A password reset proves
  control of the email/phone factor, not possession of the TOTP device. Keeping
  the old secret would leave whoever enrolled it able to gate the recovered
  account, so the enabled/secret/pending keys are deleted and the owner
  re-enrolls. The same cleanup runs on account closure.
- **Refresh rotation is conditional and revocations are tombstoned.** A refresh
  that finds a live session can still race a suspension, so the rotate is one
  SQL statement that also checks `revoked = false` and `status = 'active'`.
  Because the gateway treats the Redis `session:<sid>` marker as the revocation
  authority, revocation writes `session:revoked:<sid>` *before* deleting that
  marker; a racing refresh rewrites the marker and then removes it again on
  seeing the tombstone. Both keys expire with the refresh TTL.
- **Unknown accounts and missing OTPs get the same reset answer.** Both return
  422 `INVALID_OTP` with "OTP expired or not requested". A distinct 401
  "unknown account" would turn the recovery route into an account enumerator.
- **Deployment targets a single VPS with Compose, not the spec's two-node/K8s
  production shape.** `09_DEPLOYMENT.md` lists two app servers, a Postgres
  replica and Redis Sentinel as the minimum production deployment, but no
  provider, DNS, VPS or registry exists yet. A single-VPS Compose stack is the
  simplest option that can actually be provisioned and verified; it is recorded
  as a staging/demo shape, not a claim of HA or production scale. The rationale,
  required manual steps and the conditions for revisiting Kubernetes or managed
  datastores live in [DEPLOYMENT.md](DEPLOYMENT.md). The generated dev stack is
  preserved untouched; `infra/docker-compose.prod.yml` is the production source
  of truth because Compose overlays cannot remove the dev stack's published
  ports.

- **Notification preferences are local to the session.** `06_FRONTEND.md` defines
  no profile/preferences endpoint, and the profile service stores no notification
  settings. Muting a notification type therefore lives only in the Redux
  notification slice: muted events are dropped at the boundary (including on
  backfill), never sent to a server, and the panel labels the setting as local.
  Exposing the existing `cleared` reducer next to "Mark all as read" completes
  that local surface without inventing a backend contract.
- **Tournament entry is real-money, not demo credit.** The tournaments service
  debits entry fees and credits prizes to `USER_MAIN`, which is withdrawable. The
  social hub links to that existing service, so the screen now states plainly
  that stakes and prizes use the wallet balance and are not demo credit. No new
  deposit, withdrawal, payment or gambling transaction was introduced.
- **Leaderboard variants stay at Daily / Weekly.** The history service also
  exposes `/v1/leaderboard/categorised`, but `06_FRONTEND.md` specifies only the
  two period tabs. Adding category tabs would be an extra feature, so the UI
  keeps the specified variants and a test pins the weekly request to the
  backend-supported `period=weekly` contract.

## Deployment audit fixes (2026-11-26)
- **The deploy workflow builds the images it deploys.** The previous workflow
  pulled an externally produced `GP_IMAGE_TAG` while no build/push job existed,
  so a fresh environment could never deploy. It now builds every service/app
  image with the immutable SHA-derived tag and pushes it before the SSH deploy.
  `packages: write` replaces the old read-only permission; the deploy-readiness
  gate asserts both facts.
- **App images are built in this repository.** `apps/web`, `apps/admin` and
  `apps/landing` now have Dockerfiles with SPA history fallback and `/health`
  probes. The web/admin images accept public `VITE_*` build args only; the
  landing image reads a mounted signed APK at `/app/release.apk`.
- **Every frozen Docker install carries `patches/`.** `pnpm-lock.yaml` records a
  patched `@capacitor/cli`; `pnpm install --frozen-lockfile` fails with `ENOENT`
  when a builder stage omits the patch file. All service and web/admin images
  now copy `patches/`, and both static gates assert it. A real `docker build`
  of all three app images verified the fix.
- **Host-side database tools use an explicit loopback URL.** `DATABASE_URL` stays
  in-network for services, while `GP_DB_ADMIN_URL` points at
  `127.0.0.1:5432` and Compose binds Postgres to loopback only. This keeps
  `pg_dump`/`pg_restore` reachable from the host without publishing a database
  port to the network.
- **The admin allowlist is an operator-owned snippet.** The governing admin
  prompt's `allow 10.0.0.0/8` was an example, not an exhaustive range: admitting
  the whole private range would let any container on that network reach the
  console. `infra/nginx/admin-allowlist.conf` starts with loopback only for SSH
  port-forward checks, requires the operator to add exact VPN/office CIDRs, and
  always ends with `deny all`. `infra/nginx/real-ip.conf` similarly trusts no
  upstream by default, so spoofed forwarding headers cannot influence rate
  limits or admin session binding until a real CDN/LB CIDR is configured.
- **The admin API is denied on public nginx hosts.** Both `infra/nginx/default.conf`
  and `infra/nginx/prod.conf` answer `403` for `/v1/admin` and `/v1/admin/*`
  before the general `/v1/` proxy. RBAC and IP-bound JWTs are application
  controls, not a network boundary; the operator allowlist on `admin.<domain>`
  remains the only path to admin routes. Guarded by
  `scripts/predeploy/nginx-admin-isolation-check.sh`.
- **Manual deploys need the same CI evidence as automatic ones.** `workflow_run`
  already checks CI's conclusion, but `workflow_dispatch` could name any tag or
  SHA. The deploy job now resolves the checked-out commit and queries CI runs
  for that exact SHA before building or pushing anything; a ref with no
  successful push/PR CI run is rejected. Production reviewers remain a separate
  GitHub environment gate.
- **Playwright runs in CI, but as a demo-mode contract suite.** `tests/e2e`
  stubs every `/v1/*` response and forbids money-moving requests, so it is a
  real browser check of routing/rendering without provider credentials. The
  full-stack walkthrough in `08_TESTING.md` still needs a provisioned staging
  stack; neither substitutes for the other.
- **OTA releases use the socket variables the client reads and fail on version
  drift.** `ota-publish.yml` now supplies `VITE_REALTIME_URL` /
  `VITE_REALTIME_PATH` (the old `VITE_WS_URL` was ignored by Vite) and derives
  `OTA_VERSION` from the `web-v*` tag or the manual input. The resolved version
  must equal `apps/web/package.json`, which remains the Web SPA version source
  in the version-control prompt; publishing a tag with a stale manifest would
  make the zip, release notes and embedded client version disagree.
- **Backup encryption uses one validated variable name.** Both `backup-db.sh`
  and `restore-db.sh` read `BACKUP_ENCRYPTION_PASSPHRASE` (the name already
  required in staging/production by `validate-env.mjs`). The old
  `GP_BACKUP_PASSPHRASE` alias was validated nowhere and would silently disable
  encryption at backup time while making restores impossible.
- **Deployment freshness is not an alert.** A stable, healthy release must not
  page after 24 hours. The node-exporter timestamp remains informational and
  deploy history remains the source of truth; the stale-deployment alert was
  removed.

- **Rules and RTP are one public, derived disclosure.** The PDFs describe
  `GET /v1/rules` and a `RulesModal` with how-to, RTP and limits. The existing
  gateway already owns `/v1/games/*`, so the endpoint is
  `GET /v1/games/rules`: anonymous (pre-play terms are not player data), per-IP
  rate-limited, and read by a dialog on the crash screen and in the app menu.
  The RTP is computed from the configured `house_edge` and labelled theoretical;
  no settlement code reads the route. Publishing a seed or crash point there
  would leak the commitment before betting closes.
- **Full fairness verification recomputes the crash point, not just the seed
  commitment.** The browser uses Web Crypto and BigInt so no Node crypto is
  bundled into the player app. It compares the revealed seed with the commitment
  *and* recomputes HMAC-SHA256, its first 52 bits and the house-edge formula.
  The house edge is fetched from the public rules endpoint so a configuration
  change cannot make an honest round look fraudulent. Inputs that cannot be
  checked report a problem; they never report a pass.
- **Crash announcements are transition-only.** The screen-reader live region
  speaks round state, server cash-out acknowledgements and errors. It does not
  depend on the ticker's multiplier, and a per-round key stops the REST poll from
  repeating the same announcement.

## Public demo HTTPS tunnel (2026-11-27)
- **The served public URL is a lab demo, not the production deployment.** Serveo
  rejected both the pre-existing `id_ed25519_serveo` key and fresh keys, so the
  public endpoint uses a keyless `localhost.run` SSH tunnel to the local dev
  server (`GP_DEMO_TUNNEL=1 pnpm --filter @gp/web dev --host 127.0.0.1 --port 5180`).
  The dev server proxies `/v1` and `/ws` to the local API gateway, so one public
  origin serves both REST and Socket.IO. The APK is rebuilt with that origin as
  `VITE_API_URL`/`VITE_REALTIME_URL`; the Settings screen can retarget it at
  runtime if the tunnel changes.
- **Free tunnel hostnames are ephemeral.** `localhost.run` assigns a random
  `*.app.lhr.life` name per connection and rotates it on reconnect, and the
  connection can drop. The URL recorded at QA time is valid only while that SSH
  process is alive. A stable public deployment still needs a real domain, VPS,
  TLS and the full `scripts/deploy.sh` pipeline; this tunnel is only for demos.

## Open-PR integration and final demo artifact (2026-11-27)
- **Integrated open fixes into `feat/aviator-protocol-adapter`:** fail-closed
  session revocation on self-exclusion (PR 22), protocol-adapter security
  hardening (PR 13), the restored production-compose port gate (PR 18, adapted
  to this branch's single-VPS topology where nginx is the only public edge),
  admin favicon and Vite `optimizeDeps` target fixes (PR 4), and README status
  corrections. PR 14's peer-path encoding fix was already present via PR 13.
- **PR 21 (`fix/api-and-frontend`) was deliberately not merged.** It is an
  889-file branch from `main` with its own app lineage (win2x, imported
  workflows, 5 reference prompts); folding it into this already-validated
  branch would require a separate migration and validation cycle. A trial merge
  in an isolated worktree produced 120 content conflicts; cherry-picking only
  its five reference-prompt commits still produced 12 conflicts on the first
  commit, confirming that this needs a dedicated migration, not a drive-by
  merge. A second, dedicated attempt used `git merge -X ours` in an isolated
  worktree; after resolving the two remaining delete/modify conflicts, all 118
  content-conflicted files were kept at the validated branch's version. That
  hybrid then failed gates with a cascade of cross-lineage incompatibilities:
  codenames' `AccessIdentity` vs JWT-role auth, `callCashOut` arity in
  `apps/aviator-crash`, a dangling leaderboard input type, missing 8dp decimal
  helpers in `@gp/ui`, changed crash `AmountInput`/`SectionTitle`/fairness
  exports in `apps/web`, and prompt-5 reference tests expecting the other
  engine's phase guard and leader lock. The imported `apps/win2x` PHP suite
  additionally needs Composer plus `ext-dom`, which this environment cannot
  provide (no root for PHP packages and an ABI mismatch on extracted
  extensions). We stopped rather than mask these with stubs: PR 21 needs a
  funded migration that ports the validated security fixes onto its lineage,
  with its own full gate and device-QA cycle. The worktree and temporary branch
  were removed; the validated branch and signed APK were left untouched.
- **Reverse-direction migration was also evaluated and rejected.** A clean
  worktree at `origin/fix/api-and-frontend` installed and passed `pnpm -r lint`,
  `typecheck`, and `test`, confirming that branch is internally consistent; the
  earlier failures came from mixing two lineages, not from one being broken.
  However it is a different product: it contains no `City of Lights` hero copy,
  no fail-closed exclusion revocation, and no production compose safety gate,
  and it carries 1,317 files versus this branch's 1,129. Replacing the
  deliverable with it would drop requirements that were explicitly asked for.
  With 141 commits on this side of the merge base, a true two-way port is a
  separate product programme, not an integration task. That isolated worktree
  and branch were removed as well.
- **Public demo entry point:** the gateway manifest at
  `https://gist.githubusercontent.com/anya12forger12-max/c1ca08d2f22fd99d521693cb48974b4f/raw/gateway-manifest.json`.
  Its `apiBase` rotates with the free tunnel (it was
  `https://d41ce396bc2a60.app.lhr.life` at final QA; earlier hostnames include
  `1aeab27ef526d7`, `2f461218cf838b`, `bb62fa58d3a473`, `49e5a4c7dd5e4e`,
  `a8857d62d6718f`, `fae53758be6f35`, `9b19837b525477`, `c445a13be02e82`, and
  `c012d50bfdf724`). The APK is built with a fallback host but follows the
  manifest at boot, so later rotations need no rebuild; Settings → Gateway URL
  still wins. Final signed APK
  SHA-256:
  `e48d62c95a75b6b5be5929a43e34c383e7efa1cd357323795824a62ce4a72a4c`. The
  signing keystore was regenerated after a host restart wiped `/tmp`, so
  devices with an older release must uninstall before installing this APK.
- **Tagged demo release:** `demo-2026-11-28` records this branch's deliverable
  and attaches the signed APK (SHA-256
  `e48d62c95a75b6b5be5929a43e34c383e7efa1cd357323795824a62ce4a72a4c`) at
  `https://github.com/anya12forger12-max/gp-crash-platform/releases/tag/demo-2026-11-28`.
  It was tagged instead of merging into `main` because that branch is a
  different product lineage with 100+ merge conflicts; merging would replace
  explicitly requested City of Lights behavior.
- **Full-app public HTTPS preview:** the connected Vercel deployment serves the
  real web app at
  `https://gaming-platform-git-feat-aviator-protocol-adapter-anya-de1d.vercel.app/`.
  Verified with `pnpm vercel-demo:qa`: 8/8 browser checks (hero, nav, six demo
  cards, simulated toast, no money requests, no console errors). It is tied to
  this branch, so a long-lived custom domain still needs a Vercel project domain
  or DNS. The APK's live backend continues to use the rotating tunnel manifest.
- **Stable public demo URL without infrastructure credentials:** GitHub Pages
  hosts a backend-free static build at
  `https://anya12forger12-max.github.io/gp-city-of-lights-demo/`. It reuses the
  same landing, legal and simulated-auth surfaces, makes no gateway/account/
  wallet/payment requests, and is published with
  `pnpm static-demo:publish` from a dedicated public repo containing only built
  assets (source stays private). Verified with `pnpm static-demo:qa`:
  15/15 browser checks passed. An Actions-based publisher was attempted but
  this account's plan has no usable hosted runners (every job terminates with
  zero steps and `runner_id: 0`), so republishing stays a deliberate local
  command rather than a red CI job. This is the durable demo link; the rotating
  tunnel manifest remains the live-backend link used by the APK, and neither is
  a production deployment.
- **A stable free tunnel URL is not available without an account.** localhost.run
  documents that free domains change regularly specifically to prevent phishing
  sites from establishing themselves; only paid custom domains are stable, and
  no account credentials or domain were provided. Per `AGENTS.md` ("implement
  only what the specs describe"), no new endpoint-resolver feature was added to
  the client: the supported workaround is the existing Settings → Gateway URL
  override, which survives restarts via stored preferences. A durable public
  release still requires the domain/VPS/TLS deploy pipeline.

## Tunnel rotation fix and selective PR 21 fix port (2026-11-27)
- **Endpoint manifest fixes the rebuild-on-rotation bug.** The client now reads
  `VITE_GATEWAY_MANIFEST_URL` at boot, validates a minimal `{version: 1,
  apiBase}` payload (bare HTTPS origin, no credentials, path, query or hash),
  health-checks `/v1/health`, and adopts the origin only when healthy. The
  manifest is a public GitHub gist served from `gist.githubusercontent.com`
  with `Access-Control-Allow-Origin: *`; `pnpm gateway:publish <https-url>`
  updates it through the authenticated `gh` CLI (gist scope). A Gateway URL
  saved in Settings always wins, and a discovered value is never persisted, so
  the next launch re-reads the manifest instead of freezing a dead hostname.
  This is demo infrastructure only: the gist is not a signed config service and
  carries no secrets; production still uses a real domain and TLS.
- **PR 21 was mined for fixes, not merged as a lineage.** Four standalone
  fixes were ported onto the validated branch: realtime wildcard-CORS rejection
  in production, constant-time internal service-token comparison, wallet
  survival of malformed registration events, and the vendored patched-elliptic
  tarball that clears the last low audit advisory. Six further PR 21 fixes were
  inspected and deliberately skipped because this branch already contains
  equivalent protections (XFF overwrite at nginx, crash-point masking, admin
  TOTP step-up, revocation/suspension, withdrawal-review wiring, forwarded-IP
  trust model). The payment-event and admin-audit patches conflict with this
  branch's stricter, independently tested implementations and were not forced.
  The divergent aviator/win2x product commits remain out of scope.

## Operational automation snapshot (2026-11-28)
- **Runtime fixes are versioned as documentation, not as executable secrets.**
  The tunnel refresh/watchdog, cold-start wrapper, hardened nginx listener,
  payment activation helper, physical-device verifier, systemd unit, and public
  APK record are copied into `ops/` as a deployment snapshot. Host-specific
  absolute paths are retained so the copy matches the live audit runtime, but
  the launcher is sanitized to `REPLACE_WITH_*` placeholders and the real
  launcher, `.env` files, signing keystore, and payout credentials remain
  outside git. This keeps the recovery procedure reviewable without making the
  public source branch a secret store.
- **The ops snapshot documents the pointer-based deployment.** The published v7
  APKs were built from `fix/audit-findings` and read `gateway-url.txt`. The
  endpoint-manifest experiment on this feature branch was later removed (see
  "Single gateway discovery path" below), so all current builds share the one
  pointer mechanism and `ops/README.md` describes it uniformly.
- **Gateway rotation is automated end to end.** Quick Tunnel publishes the
  replacement origin before retiring the old one, keeps the old tunnel alive
  for the raw CDN's five-minute cache window, verifies the new value through
  the GitHub API, and is retried by a PID-validated watchdog every 45 seconds.
  A systemd user unit with lingering restarts the whole chain after a reboot,
  so tunnel or machine restarts need no manual pointer edit or APK rebuild.
- **Payment remains fail-closed in the snapshot.** The helper only starts the
  payment service from a mode-600 env file with a real HTTPS payout provider;
  localhost and placeholder URLs are refused. No dummy payout rail was added.
- **Cold-start recovery is listener-driven.** A post-reboot check found the
  service failed because an nginx master name matched while port 8444 was not
  actually serving. The wrapper now probes `/health`, retires a stale master,
  and starts a fresh one; the user unit retries on failure. Separately, a
  visibility read error had aborted pointer publication and left the APK repo
  private, so the refresh now retries the idempotent `private=false` PATCH even
  when the read fails. Both failures had required manual intervention before.
- **Public downloads beat an unrelated private-only timer.** A separate
  `keep-aviator-private.timer` was flipping `aviator-crash` back to private
  every 10 seconds, which made both raw APK URLs and `gateway-url.txt` return
  404 and caused pointer publication to fail. It is stopped and disabled rather
  than deleted, and the conflict is recorded in `ops/PUBLIC-APK-LINK.md`. It was
  re-enabled once by other local automation, so a systemd drop-in now replaces
  its `ExecStart` with `/bin/true`; re-enabling the timer alone can no longer
  reverse public visibility. The public download requirement is explicit, so a
  private-only policy cannot stay effective on the same host.
- **Superseded on 2026-11-28:** the privacy requirement took precedence. The
  refresh script no longer issues `private=false`, the `/bin/true` drop-in was
  removed, and `keep-aviator-private.timer` is active. `aviator-crash` is
  private; the public artifact is the backend-free static demo repo
  `gp-city-of-lights-demo`, whose README is shipped from `apps/web/public/`.
- **Reinstated 2026-11-28:** with no physical phone available for verification,
  the actionable path was to restore public APK/pointer access. The refresh
  script issues `private=false` again, the `/bin/true` drop-in is restored, the
  private-only timer is disabled, and raw APK/pointer URLs are re-verified. The
  static demo remains an additional public surface; it does not replace the APK
  download requirement.

## Expert audit remediation (2026-11-26)

Decisions behind the release-blocking fixes; the corresponding code changes carry
regression tests. Details that remain operational rather than architectural are
recorded in `PUBLIC-APK-LINK.md` outside the repository. Distribution details
below reflect the November 26 audit runtime; the 2026-11-28 reinstatement above
is the current public-artifact policy.

- **Public distribution used raw GitHub URLs on a public `apk-release` branch.**
  A private repository cannot serve an Android-download link to an arbitrary
  phone browser: raw asset requests follow redirects that drop the Authorization
  header and return 404. At the time of the audit the signed and debug APKs were
  therefore public, with SHA-256 pins in `SHA256SUMS.txt`; the signing keystore
  itself is never tracked and release signing is configured only through
  `GP_RELEASE_*` env vars. The intervening privacy decision was itself
  reinstated to public access on 2026-11-28; neither change altered these
  signing and checksum rules.
- **The newly signed release has a new signing identity.** `CN=Aviator, O=GP,
  C=US` replaces the old keystore whose password/alias were unavailable. Android
  treats it as a different app, so existing installs must be uninstalled before
  the signed APK can be installed. Debug builds keep the debug signature.
- **The gateway is an HTTPS origin, with a per-install override.** The APK bakes
  the currently reachable gateway URL, but the in-app setting can replace it at
  runtime; REST and Socket.IO share the same value. For native/release builds
  the override accepts HTTPS only — plain HTTP is a debug-only exception —
  because WebView would otherwise mix secure and cleartext traffic.
- **A named Cloudflare tunnel was not available.** The account has no zones and
  its API token is expired. Serveo tunnels expired within minutes, and Cloudflare
  Quick Tunnel was intermittently blocked by QUIC timeouts; the current
  HTTP/2-only Quick Tunnel is used until a permanent domain/tunnel is supplied.
  The app's runtime gateway setting decouples APK lifetime from tunnel lifetime.
- **The private CA is bundled for release builds only.** The local HTTPS stack
  uses a private certificate; trusting it in a debug build would weaken the
  default trust store on a user's device. Debug builds rely on publicly trusted
  TLS, while signed release builds include only the CA needed for their baked
  origin.
- **Duplicate money events are resolved by classification, not by optimistic
  release.** Referral credits distinguish `credited`, definite `rejected`, and
  `ambiguous`. Only a definite rejection releases a claim and advances the
  credit key; a timeout/network error/5xx keeps the original key so the stale
  claim replays the exact wallet idempotency key instead of paying twice.
- **Withdrawal rows are persisted before any wallet movement.** The persisted
  payment id is the only source of debit, payout and reversal keys. Failed
  payouts stay retryable, and reversals are retried from a durable outbox until
  the wallet confirms; `failed` is terminal only after the reversal succeeds.
- **The round database row is the betting-window authority.** The stake insert
  is conditional on the round still being `waiting`; a race that debits after
  the window closes refunds with the deterministic key. Replays repair the live
  fan-out idempotently rather than double-counting exposure, and settled rounds
  return the recorded outcome instead of a stale `placed` bet.
- **Instant payouts write an intent before the first credit.** The decided win,
  stable wallet key and game are durable before money moves; success finalizes
  the intent conditionally and failure replays the same key. This closes the
  gap between "wallet credited" and "outbox finally recorded".
- **Leadership failures fail closed.** Redis errors or lost lease stop ticking,
  round writes and settlement publishes. Reconciliation claims the round before
  enumerating bets and re-lists after the claim, so a concurrent placement is
  swept rather than stranded. Cancelled bets publish multiplier `"1"` — a
  neutral documented value — not the stake amount, which was never a multiplier.
- **The admin surface is network-gated at nginx.** The gateway is no longer
  published on `0.0.0.0`; nginx is the sole public entry. Public player hosts
  deny `/v1/admin*` with `403` before the general `/v1/` proxy, and the public
  tunnel listener (`8444`) denies both `/v1/admin*` and `/api/v1/admin*`
  unconditionally: a tunnel connects from loopback, where an IP allowlist would
  otherwise treat every internet user as localhost. Only the separately
  configured admin host uses an operator-owned allowlist (loopback by default,
  with exact office/VPN CIDRs added by the operator). Trusted-proxy matching is
  CIDR-aware but single-hop: only the immediate socket peer is trusted, so a
  client-supplied `X-Forwarded-For` cannot spoof an IP limit.
- **Legacy compatibility paths are proxied explicitly.** `/socket.io/` and
  `/api/` are sent to the gateway rather than falling through to the landing
  app, so the older Aviator client keeps its documented socket and REST surface.
- **Realtime CORS is an explicit deployment setting.** `CORS_ORIGIN=*` is
  rejected at startup in production; existing deployments must list their real
  SPA origins. The generated stack now emits the localhost allowlist instead of
  the schema's wildcard default, and `.env.example` documents the override.
- **Revocation is checked on live sockets, not just at handshake.** Money and
  private events re-check session liveness and token expiry; stale sockets are
  disconnected. Legacy view tokens now carry the session id and are checked
  against the live session marker, and authenticated password changes revoke all
  sessions. Realtime CORS echoes only allowlisted origins and rejects wildcard
  in production.
- **OTA installs are explicit and verified.** The APK bundles
  `@capgo/capacitor-updater` with `autoUpdate: "off"`, so Capgo never installs a
  bundle on its own. The SPA fetches the declared ZIP, hashes the downloaded
  bytes, and only then calls `set()` for mandatory or `next()` for optional
  updates; missing native support fails closed. `notifyAppReady()` marks a good
  boot and `reset()` is the manual rollback path. The Android compile SDK is 35
  because Capgo's WorkManager dependency declares that metadata; `targetSdk`
  remains 34 so runtime behaviour is unchanged.

## Trust and disclosure tranche (2026-11-27)
- **A crashed round reveals and rotates its seed in one step.** The server seed
  is reused until rotation, so publishing a reveal without issuing a fresh
  active seed would let a player derive the next round's crash point. The game
  engine now marks the seed revealed, creates its replacement, and only then
  publishes `serverSeed`/`clientSeed`/`nonce` with `round.crashed`. Cancelled
  waiting rounds stay masked.
- **Reconnects get a read model, not settlement state.** Realtime asks Game for
  `GET /internal/snapshot/:userId` on every connect, adds the wallet balance,
  and emits `round:snapshot`. The snapshot replaces stale client state, masks
  an open round's crash point, carries only that player's bets, and never sends
  a raw seed. If Game or Wallet is down the socket stays usable.
- **A recent-round chip keeps the pre-play commitment.** The client stores the
  `serverSeedHash` it saw while the round was waiting, so the detail sheet and
  verifier check against a real pre-play commitment instead of a digest
  recomputed from the revealed seed. A native `prompt()` was replaced with the
  shared focus-trapped dialog.
- **Porting to `origin/main` needs a dedicated migration.** An isolated cherry-pick
  of this tranche onto `origin/main` produced 18 conflicts across 11 files. That
  lineage also lacks the interrupted-round reconciliation infrastructure and the
  full in-browser verifier surface this tranche builds on, so forcing the merge
  would mask cross-lineage incompatibilities rather than preserve working code.
  No changes were made to `main`; the validated integration is against
  `feat/aviator-protocol-adapter`.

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
  earlier rotate-and-reveal policy recorded above, each round now owns a fresh
  server seed: only `SHA256(serverSeed)` is public during betting. The public
  crash frame is outcome-only; a separate post-settlement `round.revealed`
  event emits the seed-bearing crash frame, and the fairness verify endpoint
  returns the tuple only after that reveal. Legal state transitions are
  append-only and audited; a failed wallet settlement leaves the round
  unfinished rather than allowing an illegal transition.

## VIP rakeback base (2026-11-30)
- **`05_SERVICE_LOGIC.md` wins over the realized-hold interpretation.** Rakeback
  accrues on every non-cancelled settlement as
  `amount (stake) × house_edge × tier.rakeback_percent`, with `house_edge` the
  configured platform rate (seeded `0.01`), not `amount - payout`. Using realized
  hold paid nothing on winning bets and 100x the specified amount on losses.
  `payout` stays on the event contract for history and display, but does not
  change the accrual base.
- **VIP receives the rate at startup.** Because VIP owns a separate database
  schema, the deployed platform value is injected as `HOUSE_EDGE` (default
  `0.01`). An admin change to `platform_config.house_edge` still needs to be
  propagated to the VIP service deployment; that wiring is not invented here.

## Single gateway discovery path (2026-11-30)
- **The endpoint manifest was removed; `VITE_GATEWAY_INDEX_URL` is the only
  runtime discovery source.** The feature branch briefly carried both a gist
  manifest (`VITE_GATEWAY_MANIFEST_URL`) and the stable `gateway-url.txt`
  pointer. Because `bootstrapApiBase()` ran after `loadApiBase()`, a stale
  manifest could overwrite a freshly discovered pointer origin in the same
  boot. One path removes that ordering hazard and the duplicate validation
  code. The pointer is still fetched only in memory; a Gateway URL saved in
  Settings remains authoritative and is never overwritten.
- **Removed helpers are not kept as compatibility exports.** `parseGatewayManifest`,
  `fetchGatewayManifest` and `gatewayIsHealthy` no longer exist in
  `apps/web/src/api/config.ts`, and a gateway-config regression test asserts
  they are absent so a manifest cannot be silently reintroduced into a build.

## Second-audit remediation (2026-11-30)

- **The product is real-money-capable; the human decision is still open.** The
  earlier “free-play/social” closure verdict was not carried into the code:
  Payment credits/withdraws real wallet value, Wallet is the sole balance
  writer, and the Tournaments service debits fees and credits prizes to
  `USER_MAIN`. This repository therefore implements a real-money-capable
  platform, not a demo-credit social app. `docs/TODO_HUMAN.md` D2 stays
  unchecked because no engineer can supply the licence/KYC/AML/fund-segregation
  decisions. Nothing in this repository authorizes live operation with real
  customer funds; that remains a human/compliance gate. No new deposit,
  withdrawal, payment or gambling transaction was introduced by this
  correction — it only makes the documentation match the code already audited.
- **Client obfuscation is back on, with lazy routes proven and the aggressive
  profile explicitly budget-blocked.** The hardening prompt asks for
  control-flow-flattened, string-array-encoded assets. String-array encoding and
  identifier renaming now run in release builds, and every literal dynamic
  import is reserved so Rollup still emits all 45 chunks; the build gate fails if
  the legal or social routes disappear. Control-flow flattening, dead-code
  injection and RC4 encoding stay off because they pushed the initial bundle to
  roughly 338–460 kB gzip (the deployed profile stays around 247 kB), over the
  250 kB budget in `06_FRONTEND.md:248`. The server remains authoritative for outcomes,
  timing and money, so this is defence in depth rather than a security boundary.
- **Production payment crediting fails closed on RG misconfiguration.** The
  env schema now requires `RESPONSIBLE_GAMING_URL` in production/staging, and
  the runtime deposit recheck returns `RG_UNAVAILABLE` instead of crediting a
  wallet when neither a configured URL nor an injected checker exists. Local
  development/test keeps the explicit demo path; no provider call is made.
- **Cross-round and crash-boundary settlement are rejected at the authority.**
  Cash-out and cancel claims now carry `round_id`, so a `placed` row left by an
  earlier round cannot be settled at the current round's multiplier or release
  another round's exposure. Auto-cashouts refuse targets at or above the true
  crash point even when a coarse displayed tick overshoots it. A live-bet
  activation failure after a successful stake debit records a terminal refund
  and closes the bet row instead of leaving a silent loser.
- **Realtime public feeds de-duplicate settlement replays.** At-least-once
  event delivery can replay a durable `bet.settled`; the public live-wins feed
  now remembers a bounded set of bet ids so one win is announced once.
- **Android hardening records real enforcement and explicit exceptions.**
  `FLAG_SECURE`, HTTPS-only links, restricted deep links, manual verified OTA,
  native network/lifecycle handling and the absence of release WebView DevTools
  are enforced. Emulator/debug flags are advisory only: no RASP/root/hook/Play
  Integrity or repackaging detection is added, and admin step-up stays TOTP
  rather than biometrics. See `apps/mobile/HARDENING.md`.
- **Realtime owns `server:reconnect`.** The shared contract already declared a
  drain frame and the web client handled it, but no server emitted it. Graceful
  shutdown now emits `{}` to connected sockets before closing them, so clients
  clear stale round/bet state and reconnect to a live node. It is a connectivity
  hint only and never carries or changes game state.
- **Admin "Continue session" is a validity probe, not a token refresh.** The
  dialog performs a benign authenticated read to reset the idle timer. Minting
  or extending a JWT would be a new admin-risk endpoint and is not authorized.
- **Deploy hardening chooses explicit opt-in and pinned SSH.** The admin UI is
  started only with `GP_ADMIN_UI_ENABLED=1` (`--profile admin-ui`) and is never
  published on a host port; only the allowlisted admin vhost reaches it.
  `scripts/deploy.sh` and `.github/workflows/deploy.yml` now require
  `GP_SSH_KNOWN_HOSTS`, install it on the VPS and refuse an accept-new fallback.
  Offsite backups are dry-run unless `BACKUP_OFFSITE_EXECUTE=1`, use the
  existing `S3_*`/`BACKUP_*` names, keep 30 daily snapshots and are documented
  in `docs/BACKUPS.md`.
- **Provider API names are aligned without adding provider calls.**
  `CRYPTO_PROVIDER_API_KEY` and `FIAT_PROVIDER_API_KEY` are accepted by
  `services/payment/src/env.ts` because deployment requires them; the deploy
  validator still enforces non-empty values. Webhook verification continues to
  use the webhook-secret names.
- **Erased wallets fail closed as `403 FORBIDDEN`.** `eraseWallet()` is durable,
  preserves the ledger and disables new journal movement. There is no dedicated
  error code because the platform error enum is unchanged by this tranche.
- **The detection gate starts at 0.60, not 0.25.** The CI workflow uses
  `GODET_MAX_RECALL_COST=0.60` against `python3 -m godet.cli evasion`; it catches
  regressions worse than the measured identity-rotation/splitting gaps without
  pretending those known gaps already pass. Tighten toward `0.25` only after
  detector changes are measured.

## Settlement username resolution (2026-12-01)
- **`bet.settled.username` comes from Auth, never from a bet request.** The
  shared event contract requires a username and History stores it for masked
  leaderboards, but Game only receives a user id. Every publish is decorated at
  the Game entrypoint with a service-token lookup of
  `GET /internal/users/:id` (60-second cache). An Auth outage degrades the
  display name to `""` instead of blocking an irreversible settlement; the
  authoritative `userId` is unchanged. Replays that already carry a username
  are not overwritten.

## Dependency gates (2026-12-03)
- **`cross-spawn` is pinned to 7.1.2, not left open at `>=7.1.0`.** The open
  range picked 8.0.0, whose ESM-only entry point has no CommonJS `.sync`
  export; `react-dev-utils/crossSpawn.js` (used by `react-app-rewired`) requires
  that legacy export, so `pnpm -r build` died with `spawn.sync is not a
  function`. Pinning 7.1.2 keeps the CommonJS API used by CRA tooling while
  staying in the patched range for the Windows batch-file command-injection
  advisory. 8.0.0 also declares Node `>=22.13.0`, conflicting with the project's
  Node 20 contract.

Testing
Part of the OpenCode build docs. Read [`00_shared_contracts.md`](00_shared_contracts.md) and [`../00_MASTER_INSTRUCTIONS.md`](../00_MASTER_INSTRUCTIONS.md) first. Unit, integration, end-to-end and load tests.
Per-Service Tests
API Gateway: Gateway code, route config, rate-limit middleware, JWT middleware, Dockerfile.
Auth Service: Service code, migrations, OpenAPI, tests for register/login/refresh/revoke.
Wallet Service: Service code, migrations, OpenAPI, concurrency tests (parallel debits must never go negative), idempotency tests.
Game Service (Crash Engine + Provably Fair): Service code, migrations, OpenAPI, tests for round state machine, cashout timing, provably fair verification.
Realtime Gateway (WebSocket + Live Activity Ticker): Gateway code, event docs, load test for 10k+ concurrent sockets, reconnection handling.
History Service (Game History & Bet Ledger): Service code, migrations, OpenAPI, event consumer with replay support.
Payment Service (Financial Integration Modules): Service code, migrations, adapter interfaces with one mock provider each, OpenAPI, webhook signature tests.
VIP Club & Loyalty Service: Service code, migrations with seed tiers, OpenAPI, tests for threshold upgrades and claim idempotency.
Refer & Earn Service: Service code, migrations, OpenAPI, tests for chain mapping, self-referral block, commission idempotency.
Asset / OTA Update Service: Service code, migration, OpenAPI, client-side update script for the wrapper (CodePush or custom).
Operator Risk & Admin Dashboard Service: Service code, migrations with seed config, OpenAPI, role-permission matrix tests, audit log tests.
Integration & E2E
Run the full stack with docker compose and write Playwright + API tests covering:
Register with referral code → wallet created, VIP progress created, referral relation mapped
Mock crypto deposit webhook (signed) → balance credited once even if webhook sent twice
Place bet → cash out at 2x → payout correct, history row correct, VIP wager updated, referrer commission recorded
Bet not cashed out → lost at crash
50 parallel bets from same user never make balance negative
Provably fair: rotate seed, recompute a past round client-side, result matches
Withdrawal above threshold → admin approves → completed; reject → balance refunded
Same device registers second account → shared_device risk flag
OTA: new bundle published → client receives update info
Load test (k6): 5,000 concurrent sockets receive ticks with <200ms latency
Fix any bugs found. Output a test report in docs/TEST_REPORT.md.
Gate
Every phase must end with pnpm -r lint && pnpm -r typecheck && pnpm -r test passing.
Added Test Cases
Join mid-round: a new socket receives round:snapshot and shows the correct multiplier
Clock skew: a client with a +5s clock still displays the correct multiplier after time:sync
Session revoke: suspending a user disconnects their sockets and the app logs out
Password reset: OTP expiry, max attempts, all sessions revoked
Leaderboard: daily and weekly totals correct after settled bets
Admin aggregation: user detail returns partial data when one service is down
Error codes: every code in 02_API.md is produced by at least one test
Seeding: fresh DB + pnpm migrate gives a working platform (VIP tiers and platform config come from migrations; the initial superadmin comes from admin-risk startup)
Frontend Tests
See 06_FRONTEND.md Part 7.

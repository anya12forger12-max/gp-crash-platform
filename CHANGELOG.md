# Changelog

All notable changes to GP Crash. Format follows
[Conventional Commits](https://www.conventionalcommits.org/) and the project
versioning rules in `docs/OPENCODE_VERSION_CONTROL_PROMPT.md`.

## [Unreleased]

### 🚀 Features
- **Phase 18 — AI-inspired command center.** Global Ctrl/Cmd+K command bar with
  deterministic phrase matching, autocomplete and keyboard navigation; only
  statically registered in-app routes are ever opened. A personal dashboard
  (`/command`) with holographic panels, animated numbers, activity timelines,
  VIP progress and game statistics built exclusively from the authenticated
  player's own records and existing REST endpoints. New `/discover`,
  `/favorites`, `/rewards` and `/promotions` screens add searchable game
  discovery, saved favorites, server-reported reward progress and a read-only
  promotions catalogue. Balance, bonuses and activity are clearly labelled demo
  credits / simulated data; failed requests show honest empty states.
- **Richer notification center.** Category filters, relative timestamps,
  read/unread state, working local category preferences, safe in-app links and
  a shared list used by both the bell panel and `/notifications`.
- **Local player preferences.** Favorites, muted notification categories and
  recent commands persist through the existing Capacitor Preferences/localStorage
  bridge with validation on every read; no new REST endpoint or push registration.
- **Crash game platform** — provably-fair crash engine (HMAC-SHA256 seeds, one
  crash point per round), single-currency wallet with idempotent movements.
- **Admin & Risk service** — admin JWT + TOTP, per-endpoint RBAC, and a
  hash-chained audit trail recording the operator's IP and user-agent.
- **Referral & Earn** — unique code per user, 3-tier chain (5% / 2% / 0.5%),
  commission credited on cash-out, self- and same-device referral rejected.
- **Payment rails** — crypto and fiat deposits (wallet credited only after a
  signature-verified webhook and full confirmation depth) and withdrawals with an
  admin review threshold.
- **History & leaderboard** — bet ledger fed by `bet.settled`, masked daily and
  weekly leaderboards.
- **Android APK** — Capacitor 6 wrapper (API 26+), cleartext disabled, hardware
  acceleration, `app://r/<code>` referral deep links.
- **Python landing page** — APK download with resumable range requests, SHA-256
  computed from the served file, sideload guide and referral bridge.

### 🔒 Security
- Admin sessions bound to client IP + User-Agent; 15-minute expiry.
- Gateway separates public (10/min per IP), authenticated and admin rate-limit
  budgets; `X-Forwarded-For` and `User-Agent` forwarded so downstream attribution
  survives the proxy hop.
- `X-Device-Fingerprint` style multi-account clustering at the prompt's `> 2`
  threshold, flagging every linked account.

### 🐛 Bug Fixes
- **The WebView obfuscator broke Capacitor Preferences at runtime, so stored sessions still could not be restored on a cold deep link.** `apps/web/src/lib/native-bridge.ts` imports plugins with dynamic `import("@capacitor/...")` calls. The post-build obfuscator encoded those bare specifiers before Vite's import analysis, leaving a literal `import("@capacitor/preferences")` in the bundle; the WebView then threw `TypeError: Failed to resolve module specifier '@capacitor/preferences'` while `sessionCleared()` tried to remove the stored pair. Every protected deep link fell through to `/login` even though the plugin was installed. `reservedStrings` now preserves every native plugin specifier as well as the lazy route paths, so Vite rewrites and bundles them. Verified in the APK with a fresh signup → `/notifications`, `/wallet`, `/history`, `/crash`, `/settings`, `/support`, reload and logout, with zero runtime errors.
- **Logout answered 400 because the gateway invented a content type for a bodyless POST.** The web client correctly sends `POST /v1/auth/logout` without a body, but the gateway forwarded it with `content-type: application/json`; Fastify rejected the empty JSON body with `FST_ERR_CTP_EMPTY_JSON_BODY` before Auth could revoke the session. The client no longer labels bodyless requests as JSON, and the gateway no longer synthesizes a content type the caller did not send. Regression tests pin both ends.
- **Android deep links logged players out because the native plugins the web bridge calls were not installed in the APK.** `apps/web` declares the Capacitor plugins, but `apps/mobile` — the project `cap sync` actually scans — only declared App, Clipboard, Core, Device and Network. On a cold deep link the splash's `hydrateStoredTokens()` therefore threw `"Preferences" plugin is not implemented on android`, skipped `/v1/auth/me` and cleared the session; haptics, status-bar theming, browser, keyboard, share and toast were equally missing. `apps/mobile` now declares every plugin the bridge imports, so Preferences-backed session restoration works on a fresh APK. This changes native plugins, so the shell is bumped to `versionCode 2` / `versionName 1.1` and a new APK is required.
- **A rakeback claim that failed ambiguously paid out twice — the retry minted a fresh wallet idempotency key and the wallet had never seen it.** `POST /v1/vip/rakeback/claim` derived its key as `rakeback:${userId}:${countClaims(userId)}`, and the claim row survived any wallet failure (`502`, response lost after the wallet committed, connection dropped) while `rakebackAccrued` was only cleared on success. So the retry recomputed a *different* count and therefore a *different* key: the wallet's replay protection — which is keyed on the idempotency key and correctly does nothing else — saw a brand-new request and credited the same accrual a second time. The ambiguity case is the dangerous one precisely because it is invisible: the wallet commits and the caller sees a failure, so the player retries exactly as they should, and the ledger grows to two entries for one accrual with no error anywhere. A second, independent race sat behind it: two concurrent first-claims both read "no claim yet", and the staggered one read the count *after* its twin's insert, minting a different key — so the `UNIQUE(wallet_idempotency_key)` twin-guard, the only conflict target in `ON CONFLICT`, could not catch it.
  - **The fix is a one-pending-per-user invariant, not a cleverer key.** Migration `003_rakeback_claim_status` adds `status` (default `'credited'`, so every historical row is grandfathered as *already paid* — backfilling `'pending'` would have invited a second credit of every orphan) plus a partial unique index on `(user_id) WHERE status = 'pending'` with no conflict target at all: one bare `ON CONFLICT DO NOTHING` in `createClaim` now absorbs *both* unique violations — the twin's key collision **and** the staggered twin's pending collision — returning `null`, which the route turns into 409 `IDEMPOTENCY_CONFLICT`, i.e. "a claim already exists", which is the truth in both cases.
  - The claim route settles before it creates: any existing pending claim is retried with its **stored** key and amount (never re-derived, so the wallet replays instead of re-crediting; never recomputed, because the tier may have moved), and only when nothing is pending does it mint a key and insert. `rakebackAccrued` is no longer wiped to `"0"` — it is subtracted by exactly the settled amount through a `GREATEST(x - amount, 0)` clamp, which fixes a second silent money loss: concurrent activity can raise the accrual above the pending claim's amount between the initial read and the settle, and the old absolute write destroyed the extra coins. The remainder stays claimable, and an accrued balance below the claim amount can never go negative.
  - Four regression tests pin the behaviour: the ambiguous-credit retry (a wallet mock that *commits to a keyed ledger* and then answers `false`, exactly the lost-response case — two credit calls, same key, **one** ledger entry), the one-pending-per-user invariant across different keys, the settle-with-remainder case (pending 5 + 2 accrued during the outage → retry pays the stored 5, leaves 2), and a plain rejection still leaving the claim pending for the same stored key. Non-vacuity proven by three mutations, each restored afterwards: rotating the settle key back to `countClaims` fails the first test with `expected 'rakeback:user-1:0' to be 'rakeback:user-1:1'`; degrading the fake's pending check to key-equality only fails the invariant test with the twin inserted; restoring the wipe-to-zero fails the remainder test with `expected '0.00000000' to be '2.00000000'`. Full suite 23/23, and the whole `check:all` chain green — the 182 integration tests include `vip-repo` (7) and `vip-rakeback-claim` (3) running `PgVipRepository` against real Postgres, which is what proves migration 003 actually applies rather than merely parses.

- **`GET /v1/referral/stats` summed `totalEarned` with JavaScript floats over exact `NUMERIC` money strings.** Each tier's `earned` arrives from the SQL as exact `sum(c.amount)::text`, but the route re-added them with `tiers.reduce((acc, t) => acc + Number(t.earned), 0).toFixed(8)` — float addition again after the database already did the exact thing. The error is invisible at small balances and unavoidable at scale: three realistic tier totals sum to `25539244.32514854` exactly and `25539244.32514855` as floats, i.e. the rendered `totalEarned` disagrees with the sum of the per-tier rows printed right beside it in the same response — a reconciliation mismatch a player or support agent can see. This is the same file's own documented pattern being violated: the commissions route three hundred lines below already accumulates with `acc.plus(toDecimal(r.amount))`. The route now uses that existing `Decimal` shape. The in-memory fake's `tierStatsFor` and `sumUncredited` accumulators carried the same float expressions, which would have let HTTP tests assert the bug's own contract instead of the real repository's Postgres-`NUMERIC` one — they accumulate with `Decimal` now too (the exact lesson the history GGR fix learned one round earlier). A new test seeds three tiers with the adversarial triple and pins both `totalEarned` and `pendingClaim` to `25539244.32514854` with each per-tier row exact as stored. Non-vacuity, both directions: splicing the float reduce back into the route fails with `expected '25539244.32514855' to be '25539244.32514854'`, and splicing the float reduce back into the fake fails the same way on `pendingClaim`.
- **History analytics computed GGR with JavaScript float subtraction, rounding the house's own margin to the wrong 1e-8 digit.** `PgHistoryRepository.gameAnalytics` did `ggr: (wageredNum - payoutNum).toFixed(8)` with both operands from `Number(...)` over the SQL's exact `NUMERIC::text` sums — a textbook catastrophic-cancellation shape: the subtraction of two near-equal totals keeps only the ULP of the *operands*, not of the difference. At USDT magnitudes that absolute error (~4e-9 at 3.7e7) is larger than the 1e-8 resolution GGR is rendered at, so a genuine 32e-8 house margin prints as `0.00000031` — the money is wrong, and wrong in a way `toFixed` cannot hide because cancellation strikes *before* rounding. The correct pattern already existed in the same package (`history.ts` summarises with `Decimal`); the analytics path simply never used it. **Why every prior suite stayed green: the HTTP-level analytics tests drive the in-memory fake, and the fake contained the identical float expression** — the stand-in fabricated the same contract as the code under test, so no assertion could see the difference (round test values 40/60 cancel cleanly anyway). Both the real repository and the fake now accumulate and subtract with `Decimal`, and a new test drives the **real** `PgHistoryRepository` against a pool returning the adversarial NUMERIC pair `37026565.55223963`/`37026565.55223931`, pinning GGR to `0.00000032` (plus a negative-GGR case and the empty-window zero). RTP and winRate were reviewed in the same pass: RTP now divides as `Decimal` for exact parity between real and fake; winRate stays a float ratio of integer counts (no cancellation, not money). Non-vacuity: splicing the original float expression back fails the new test with `expected '0.00000031' to be '0.00000032'`.

- **`@gp/config` used `ioredis` without declaring it, so every service image failed to build.** `packages/config/src/responsible-gaming.ts` (line 1: `import type { Redis } from "ioredis"`) type-only imports ioredis, but `packages/config/package.json` never listed the package. Inside the pnpm workspace the type still resolved — every service package that depends on `@gp/config` also declares `ioredis` itself, and TypeScript walked the hoisted `node_modules` — so local `pnpm -r typecheck` and the full monorepo suite stayed green while every Dockerfile was red. The images build with `pnpm --filter <service> --prod`, which installs only that service's own dependencies plus its workspace packages' *declared* dependencies; under that filtered install `ioredis` is absent from `packages/config/node_modules`, and `tsc` fails at the first real compile with `TS2307: Cannot find module 'ioredis'`. The `dockerfiles` CI job has been red on every recent commit for this reason (`38d9fb1` and parent `b0011f6` both fail at the OTA image's `RUN pnpm --filter @gp/ota-service build` step). The type is now declared at the same pin (5.4.1) every other package uses, so the filtered install matches the workspace install. Verified by building the OTA image and running it under the smoke-check's exact conditions (no Postgres, no Redis, only `.env.example`): the container reaches `healthy` within five seconds, `/health` returns 200, and `/ready` correctly reports 503 for the missing datastore. A second service image (referral) builds under the same filtered install, so this is not OTA-specific.

- **The referral batch-credit timer could never pay a referrer's third commission — permanently.** The wallet idempotency key was built by concatenating every commission id: `referral-batch:<36-char referrerId>:<uuid>,<uuid>,…` is 88 characters for one commission, 125 for two, and **162 for three** — past the wallet schema's `idempotency_key varchar(128)`. From the third uncredited commission onward the wallet rejected the credit, `markCredited` never ran, and because the key is derived from the *same still-uncredited rows*, the next 60-second tick rebuilt the identical oversized key and failed identically forever. One referrer reaching three commissions between ticks was locked out of every payout for good, and the backlog only grew behind it; `listUncredited(500)` let the old expression reach ~18.5 KB for a single wallet call. The keyed claim path in `referral/src/app.ts` was already fixed for exactly this shape — its comment quotes the same 162-char overflow — but the batch path kept the original concatenation.
- **The same batch summed money with JavaScript floats.** `rows.reduce((acc, r) => acc + Number(r.amount), 0)` is verbatim the expression `app.ts` documents as a money bug it removed from the claim route. The error accumulates as a batch grows and is not always hidden by `toFixed(8)`: three real 8-decimal commissions sum to `27113951.38414709` as floats and `27113951.38414708` as `Decimal` — one ulp of `1e-8`, i.e. money credited from the wrong pocket. Money is `NUMERIC(20,8)` and must be added as `Decimal`.
- **Why this survived every prior audit: it was untestable.** Both defects lived in an inline closure inside a `setInterval` in `index.ts`, so no test could reach the production path — the only test references to `listUncredited`/`markCredited` were the fake repository itself. The batch logic is now `referral/src/batch.ts`, exported and driven directly by ten new tests: the key stays under the column limit at the full 500-row backlog, a retry of the same batch yields the identical key while a different batch or referrer does not, the exact three-row total is pinned to the `Decimal` answer, and a wallet double enforcing `varchar(128)` proves a referrer's third commission actually credits. Non-vacuity: restoring both original expressions fails 5 of the 10.
- **Three hand-rolled 32-bit digests were being used to derive references — two of them as money idempotency keys.** `claimReference` (rewards) and `prizeReference` (tournaments) both used a `h * 31 + charCode` digest rendered base36, and that digest was fed straight into the wallet as the idempotency key for a reward credit and a prize payout. A 32-bit space is nothing next to a uuid-keyed table, and colliding pairs are findable in well under a million random ids. Every collision was one of two permanent money faults:
  - two *different* players colliding: the second request reaches the wallet with a key already spent, so it is refused as an idempotency conflict — and refused again on every retry, because the collision never goes away. The prize or reward is never paid.
  - one player, two rewards or tournaments colliding: the wallet *replays* the first credit, so the second is recorded as paid and no money ever moves. Silent under-payment.
- `anonFor` (realtime) was the third copy of the same digest, and its comment claimed it was "not a stable per-user pseudonymous id" — it was one. That one is **cosmetic**: the value is only ever a display name in a bet-feed room every player can already see, so two players sharing an alias discloses nothing. It is fixed alongside the other two because it was the same copy-pasted shape, not because it was money.
- All three now use one shared `stableRef` helper (`@gp/shared-types`), a truncated sha256 with NUL-joined parts so `("ab","c")` and `("a","bc")` cannot collide. One helper rather than three fixes, because three copies of the same mistake is the actual failure here.
- Each test pins the specific pair of real uuids that collided under the old digest, so this cannot quietly regress; all three fail on the old code and pass on the new.

- **An unhandled 500 was invisible while debugging a test.** The shared error handler logs the error with its stack, as it should, but it logs through the service's own logger -- and services under test are configured `LOG_LEVEL: "silent"`, so nothing reached the runner. The response body is deliberately generic ("internal error", and that genericity is a security property worth keeping), so a thrown exception produced *no* trace anywhere. That is not cosmetic: it turned one intermittent money-path failure into three wrong diagnoses in a row, each of which could be neither confirmed nor refuted from anything the harness showed. Under the test environment a 5xx is now also written to stderr, which runners surface. Verified by throwing deliberately with every service silenced: Fastify's own logger emits nothing, and the failure appears once. Production is unaffected -- stdout is collected normally there.

- **Two concurrent movements sharing an idempotency key collided instead of one replaying.** The wallet's replay probe ran *before* `SELECT wallets ... FOR UPDATE`. It is a plain read, so two movements with the same key both saw "nothing here yet", then serialised on the row lock and both went on to insert -- and the second hit the unique index on `wallet_transactions.idempotency_key` and surfaced as an internal error. So a client that fired the same request twice (a retry, a double tap, two replicas racing) was told its money had not moved when it had.
  - **The unique index was the only thing stopping this being a double spend.** With it removed, both inserts succeed. The probe now runs after the row lock, so the second transaction blocks until the first commits, then sees the movement and replays it instead of colliding.
  - This was the true cause of an intermittent crash-socket double-tap failure that had been misdiagnosed twice: first as a lost `betId` from a replay that gave up waiting, then as a replay window that was too short. Widening that window made the symptom rarer without addressing the cause. It only became clear once the failing ack carried its own payload -- `{"ok":false,"reason":"internal error","code":"INTERNAL_ERROR"}`, a generic unhandled 500 rather than the conflict the replay path was written to return.
  - `tests/integration/ledger-balance-read.test.ts` races **twelve** rounds, asserting both halves independently each time (both callers answered, and the key applied once). Twelve, because a race reproducing roughly one time in four cannot prove anything from a single attempt: the first version of this test passed with the defect restored, which is precisely the trap of a test that cannot fail. Non-vacuity confirmed on consecutive runs of the defect restored.
  - The double-tap assertion now carries the whole failing ack in its message, so a recurrence explains itself instead of reporting only "something was missing".

- **A deposit was credited even when the funds arrived at a different address than the one issued for that payment.** Each deposit gets its own derived address, so a provider reporting a different one for a payment id is describing money that arrived somewhere else -- crediting it banks a deposit the player may never have sent, against an address we never handed them, and a crossed-up event would bank one player's funds to another. The webhook now refuses to credit on a mismatch, answers 200 (a receiver answering anything else is retried, and retrying cannot fix this), and records it: the event is already stored, so it is on record for reconciliation. The comparison is case-insensitive, because an EVM address's checksum casing is a presentation detail and a case-sensitive compare would refuse legitimate deposits -- the guard causing the failure it exists to prevent. A provider that reports no address at all is not refused: absence is not a mismatch.
- A deposit whose confirmed amount differs from what the player requested is now logged. The provider's figure is still what is credited -- capping at the requested amount would silently absorb an overpayment, which is worse -- but nothing previously compared the two, so an overpayment was banked and never noticed by anyone.
  - Both were raised as policy calls rather than unambiguous defects, and acted on after being delegated. Flagging was chosen over refusing for the amount, because crediting less than arrived is not an option the player consented to.

- **A withdrawal never took the player's money.** The wallet client the payment service was given had `credit` and nothing else, so the service could not debit at all. A withdrawal below the review threshold is approved on request and a larger one on review -- and neither path charged anything. The balance a player sees never fell, however many withdrawals had been paid out.
  - Nothing subscribes to `withdrawal.reviewed` and neither approval route debits, so there was no second path that might have done it: the capability simply did not exist. The suite passed throughout because its one withdrawal case asserted that the *request* stage does not debit -- which is correct, and is the opposite assertion to the one that mattered. No test ever asserted that the approval does.
  - The wallet client can now debit. A withdrawal approved on request is charged there and then, since "auto-approved" means no human looked at it and nobody downstream will ever take the money. A held withdrawal is charged when it is approved, and **charged before the row records the decision** -- the opposite order marks a withdrawal approved and only then discovers the balance was short, leaving an approved row an operator would pay out against money that was never taken. A failed charge leaves it `awaiting_approval`, so it cannot sit in the queue looking approved-and-unpaid. Debits are keyed on the payment id, so a retried request, a re-sent approval or a second click replays rather than charging twice.
  - The review route also now refuses a withdrawal that is not awaiting review (409). It never looked at the current state, so an already-approved withdrawal could be approved again and an already **rejected** one flipped to approved by a retry.
  - The wallet's own failure reason travels back rather than being flattened to a boolean: a withdrawal that cannot be taken says *why*, instead of the player seeing a generic failure.

- **A legitimate crypto deposit could be answered 401 and never credited, because the webhook signature was verified against a re-serialisation rather than the bytes the provider sent.** `verifyWebhookSignature` was handed `JSON.stringify(req.body)` -- a round trip through the parser and back. That is byte-identical to what the provider sent only when the provider's serialiser happens to match ours, and when it does not the HMAC simply does not match, so a real deposit was refused with nothing to explain why. It is not an exotic case: **Python's `json.dumps` escapes non-ASCII by default**, so a single accented or non-Latin character anywhere in a memo or address changes the bytes; pretty-printed payloads and exponent notation do the same. The webhook routes now verify against the raw request body, captured in a `preParsing` hook scoped to those paths so no other route pays for it. The hook returns a stream rather than a string, because the JSON parser calls `setEncoding` on whatever comes back and throws on a string.
  - The suite could not have caught this: its signature helper was `sign = (body) => HMAC(JSON.stringify(body))`, which re-serialises exactly as the route did -- a fixture that agrees with the defect cannot contradict it. That is the third time this shape has appeared, after the gateway's fake upstream mounted at `/ws`.
  - `tests/integration/deposit-webhook.test.ts` drives the payment service over **real HTTP** into the real wallet, because a real client is what produces bytes that differ from our serialiser. It covers the escaped-unicode payload, a tampered body (so the raw-byte check is proved to still refuse), a replayed event, a **second distinct event for a transaction already banked** -- which `eventId` does not cover and only the wallet's idempotency key does -- and the below-threshold-then-confirmed path. Non-vacuous: restoring the re-serialisation fails exactly the one case that needs the real bytes.

- **Every balance that moved through the wallet row read as zero through the ledger.** `ledger.ts` denominates a player's ledger accounts in the currency on their **wallet row**, and `wallets.currency` defaulted to `'INR'`, while `balancesForUser` filtered on a hardcoded `'COIN'`. Write and read disagreed, and because the two denominations never matched, the ledger read returned zeros for money that had demonstrably arrived: a confirmed deposit wrote one `wallet_transactions` row, `wallets.balance` of 250 and a `ledger_accounts` row of 250, while `GET /internal/wallet/balances/:userId` returned **0** -- no error anywhere, on a real-money path. Nothing caught it because every money assertion in the suite read the denormalised `wallets.balance` column, which is always correct; not one called the ledger read path. The promotional-bonus route escaped by accident, because it posted its journal with an explicit `'COIN'` default and so was internally consistent while every deposit was not.
  - COIN is now the internal balance currency (INR remains the fiat **payment** currency on the `payments` table). Three independent defaults already said COIN -- the `ledger_accounts` column default, the `balancesForUser` default, and the currency the balances endpoint reports -- and the INR on `wallets` was the outlier, so the outlier moved rather than the three. Migration `006_currency_coin` converts existing rows as well as the defaults, because a default change alone would fix new wallets and leave every existing player reading as zero. `createWallet` no longer hardcodes `'INR'` in its INSERT, which had overridden the column default and would otherwise have survived the migration entirely -- a wallet born INR makes its balances unreadable to a reader that asks for the credits currency. The reader derives the currency from the wallet row instead of assuming one, and the endpoint reports the currency it actually read rather than a literal.
  - `tests/integration/ledger-balance-read.test.ts` closes the coverage gap that let this live: it asserts a balance **through the ledger route** after a movement made through the wallet row, pins the currency field to the value actually stored, and asserts a player holds accounts in exactly one denomination -- the invariant that makes a single-currency read safe. Non-vacuous: restoring the hardcoded INR fails three tests across two suites that were already green.

- **The client could give up on a bet that had actually gone through.** The client stops waiting for a bet answer after 8s and then says "the server did not answer in time; nothing was confirmed" -- the worst thing available to a player with real money, because the bet may have succeeded and they cannot tell whether betting again is safe. Every per-hop limit on that chain was individually sensible: the game-service client allowed itself 8s, the responsible-gaming check 3s, the duplicate replay wait 3s. They are spent in series, and the game client alone was allowed the client's entire budget, so putting a player-protection control in front of it pushed the composed worst case to **11s against an 8s client**. The client's budget now outlasts every path the server can take (15s, with 4s of headroom). Lowering a server timeout to make the sum fit would have been worse: abandoning the game service mid-bet converts "the client is unsure" into "the server says it failed" while the bet may still have completed. `scripts/latency-budget-check.sh` reads every one of those numbers out of the source and fails if any of them is raised without raising the client's -- and refuses to report a budget at all if it cannot read an input, since a guard that passes when it cannot verify itself reads as evidence.

- **A self-excluded account could still open a socket and read the live feed.** Gating the bet was necessary but not sufficient. The responsible-gaming service's invariant is that such an account must not be able to "read, bet, deposit, or withdraw -- not even to see its own balance", and a connected socket is a read: it is pushed the round feed and every live win on the platform. An excluded player could sit on that feed indefinitely and simply decline to bet. The handshake now asks the same question, using action `read` -- which the RG service evaluates exclusion against *before* its read early-return, so it asks "may this account exist at all" and, deliberately, does not stop a player who is merely over a loss limit from connecting. They should be able to sign in and see why they cannot bet. The blast radius is larger than refusing one bet: an unreachable control establishes no socket at all. That is the same trade for the same reason -- an outage must not quietly reopen a player protection -- and it costs availability rather than money, since betting is refused either way. The bet-level denial test was rewritten to model the ordinary state this is really about, a player who *may* connect and is refused for wagering, so the handshake gate and the bet gate are proven separately.

- **The responsible-gaming control did not apply to the path players actually bet on.** The gateway documents itself as the single entry point for the control -- "a control that one of eleven services forgot to check is not a control" -- and that assumption is what hid the gap: a WebSocket upgrade is not a request that reaches a hook, so it never passes the gateway's preHandler. The web client places real bets over that socket, and the realtime service had no responsible-gaming dependency at all, so **socket bets carried no exclusion check, no loss limit and no session limit**. The consequence is stated by the responsible-gaming service's own invariant -- "a self-excluded account must not be able to read, bet, deposit, or withdraw" -- so a permanently self-excluded account could open a socket and keep betting. The bet path is now gated in the realtime service, fail-closed like the gateway: an unreachable control refuses the bet rather than letting a dependency outage switch off every player protection at the moment money moves. Cash-out and cancel are deliberately **not** gated, because blocking them would confiscate a stake a player is entitled to recover -- that asymmetry is a decision, not an oversight. The checker moved into `@gp/config` so the gateway and the socket share one implementation: two would drift, and a player protection that one caller interprets differently is not a control. The decision cache is now optional, because the realtime service has no dedicated Redis connection and the RG service recomputes deposits and net loss per call. Non-vacuous: disabling the gate fails exactly the two enforcement cases, and the load-bearing assertion in each is the game service's call count -- refusing the player while still placing the bet would pass an ack-level test and defeat the control.
- Suites that place real bets now state explicitly that their player may play. Being silent is not "unrestricted" under a fail-closed control; it is "no control", which refuses every bet -- nine tests said so by accident.

- **A real-money route was classified as a read, so responsible-gaming limits were never applied to it.** `classify` matched `/v1/game/` and `/v1/bets` -- and the gateway routes neither: its route map sends the plural `games` prefix to the game service, and there is no `bets` prefix at all. So the "play" classification covered two paths that do not exist, while the path that does exist and moves money, `POST /v1/games/instant/:code/bets`, fell through to "read". Because the responsible-gaming service applies wagering limits *by action*, a request it believes is a read is checked for nothing that protects the player: someone past their loss limit, or in a session over the session limit, could still place real instant bets over HTTP. Non-`GET` under `games` is now classified as `play` rather than enumerating betting routes, so a newly added money route cannot appear as a read; that deliberately over-classifies harmless writes such as rotating a fairness seed, which is the conservative direction. The pinned tests use route strings read out of the services' own tables rather than invented ones, since inventing them is precisely how the previous version went wrong.
- **Money routes shared one rate-limit budget with ordinary play.** The authenticated budget is keyed per *user* and sized for the highest-volume thing a player does, which is placing bets -- so play consumed the same allowance as withdrawing, and a player who played hard could rate-limit themselves out of taking their own money out. Worse, because the key is the user, anyone holding a stolen token could spend the owner's whole allowance with a hundred junk requests and lock them out of every authenticated route, withdrawals included: a cheap denial of service against someone's access to their funds. Routes classified as moving money now draw on their own, much smaller budget. The classification is reused from the responsible-gaming taxonomy rather than written again, because a second hand-maintained list of money paths would drift from the list that decides whether a route may move money at all -- and the path that escapes the limiter is exactly the path that would escape.

- **One permitted socket could generate unbounded internal request rate.** The gateway rate-limits *connections* per IP at the handshake, which bounds how many sockets can exist but says nothing about what one of them does afterwards -- and `bet:place`, `bet:cashout` and `bet:cancel` each drive a full round trip to the game service, with database reads and a wallet call. Client events on a connection are now charged against a per-connection budget, enforced once so no intent can skip it, and refused *before* the outbound call: the test asserts the game service's call count, because declining to tell the client while still doing the work would defeat the point. The default ceiling is far above what a human sends, and the refusal goes out on `bet:rejected`, the channel the web client already handles -- an undeclared `server:error` would have left players with silence at the exact moment they needed to know to slow down.
- **The duplicate-bet replay wait was too short, so a slow winner still lost the player's bet id.** The window was 20 x 25ms -- 500ms, a guess -- while the winner still owes three database round trips after its debit commits. Under load that exceeds half a second, so the loser gave up and answered a conflict with no bet id, which is the same symptom the wait was added to remove. Two consecutive clean integration runs did not disprove it; the flake returned about a dozen runs later, which is precisely what a too-tight window looks like. The window is now derived from the constraint that actually bounds it -- the web client abandons an unacknowledged bet after 8s and tells the player nothing was confirmed, which is worse than waiting -- giving ~3s with 5s of headroom. A duplicate is rare and always means the bet *was* placed, so spending a moment to say so is the right trade, and the happy path waits for nothing. A test asserts the default window still finds a winner appearing 2s in, so tightening it fails in CI rather than in production.

- **The root `pnpm migrate` could never have worked.** `pnpm -r` runs workspace scripts in parallel by default and node-pg-migrate takes a migration lock, so every service but one collided on it and exited non-zero with `Another migration is already running`. It read like a broken migration rather than a broken invocation, and the reason it went unnoticed is that the README documents a sequential `for` loop instead -- so nothing exercised the script the root `package.json` advertises. Fixed with `--workspace-concurrency=1`, and `scripts/migrate-check.sh` now fails if the root script is ever made parallel again.
- The full-stack startup instructions said "applying each service's own migrations first" and then showed commands that did not include the step. Omitting it does not fail loudly: 12 of 14 services come up healthy and only the two touching an absent relation crash-loop on `relation "..." does not exist`, which looks like a broken image rather than a skipped step. The documented sequence now runs the migrations, with the symptom spelled out.
- Verified the cumulative change against the real stack rather than only in tests: with `game`, `api-gateway` and `realtime` rebuilt and all twelve schemas migrated, the full 16-container stack comes up **16/16 healthy**.

- **A brief wallet outage could leave a ranked win that was never paid.** The instant games decide their outcome in the same request that places the bet, so there is nothing for a client to retry: one failed credit and the stake is held, the outcome is decided, and the bet is recorded as won with no money behind it. The leaderboard sums recorded `cashed_out` payouts, which makes that a ranked-but-unpaid win rather than merely a stuck escrow. The payout is now retried across a short window, which is safe precisely because the idempotency key is stable across attempts, so a retry replays rather than paying twice. This is scoped honestly: it removes the common case -- a wallet briefly unavailable under load -- and deliberately does **not** pretend to close the gap. A wallet that is genuinely down still fails after the window and stays a logged reconciliation item, because closing that needs a durable retry queue rather than a loop. Non-vacuous at both levels: against the old single attempt the route-level test records a win with zero payouts, and the helper's own cases cover riding out a transient failure, giving up with the wallet's own reason rather than a paraphrase, and holding one idempotency key throughout.

- **A bet that could not be recorded left the player's stake held in escrow against a bet that did not exist.** The stake is debited before the bet row is written, and an insert that failed for a real reason (as opposed to losing an idempotency race) left the money in `ESCROW_LOCK` with nothing to reconcile against — the failure was "logged loudly for reconciliation", which is a log line, not a mechanism. The handler now returns the stake itself, keyed off the same client idempotency key so the refund is replayable and cannot double-refund. Because nothing happened there is nothing to net the refund against, so the stake comes back whole. A retry under the same key is refused rather than quietly taking a second stake, and the round's exposure is never touched because the bet never went live.

- **A double cancel released the round's exposure twice, leaving the round under-reporting its own liability.** The refund was already safe -- its wallet key is derived from the bet id, so a second credit replays rather than paying again -- but releasing the bet from the round was not. `removeLiveBet` deletes the bet from the round hash, which is idempotent, and then decrements the round's Redis exposure, which is not; so two cancels that both read `placed` both decremented, and a double release drove the figure *negative*. That number is what a risk limit is built on, and it is precisely the one that must never drift low. The hazard is the asymmetry: the line that looks safely repeatable is the harmless one. Cancellation is now claimed with a conditional `placed -> cancelled` update, and only the claim winner refunds, releases the exposure and publishes; a failed refund hands the bet back so it stays cancellable. Proven against real Redis and a real socket client by asserting the exposure is released exactly once.

- A tournament settlement could be announced twice. The route's opening `isSettled` check is a pre-read, so two overlapping settles both pass it; the payouts were safe regardless, because each carries a prize reference derived from the tournament and player so the wallet replays rather than pays twice, but `tournament.settled` was published unconditionally. `markSettled` is the real atomic claim -- conditional on `status <> 'settled'`, reporting whether *this* caller made the transition -- and its answer was returned and ignored. The loser now settles nothing new, pays nothing new, and says nothing. Covered by a test that reproduces the interleaving through a seam standing in for the other writer, since sequential requests cannot produce a window where `settle()` sees a settleable tournament while the claim is already taken.

- **A double cash-out could pay once but *record* twice — the bet row ended up reporting a bigger win than the player received.** The status guard (`status !== "placed"`) and the write were both unguarded, so two concurrent cash-outs both passed. The wallet credited only the first, because its idempotency key is derived from the bet id, so the money was right — but the second request then **overwrote the recorded payout with its own, higher, multiplier** and emitted a second `bet.settled`. History, leaderboards and tournament settlement all read that row, so one bet could be counted as two wins and inflate a tournament pool. Settlement is now claimed first, with a conditional `placed -> cashed_out` update that returns the values actually recorded; only the request that wins the claim credits the wallet and publishes, and the loser replays what was really recorded instead of inventing a second answer. If the payout then fails, the claim is released under a guard on both status and the exact multiplier written, so a rollback can never clear a settlement another request has since made, and a failed payout leaves the bet cashable rather than marked won. The realtime layer also carries the game's `replay` flag and no longer pushes a second `bet:cashed_out` frame at the player's room — the same de-duplication the event stream needed, one layer up, since without it a client is told about a payout twice. Proven against real Postgres and a real socket client with three separate assertions for the three separate defects: the balance, the row, and the number of frames.

- **A double-tap could tell the player their bet failed while their stake was in fact held.** The loser of the race is identified by an `IDEMPOTENCY_CONFLICT` from the wallet, and that conflict is raised when the winner's *wallet movement* commits -- which happens **before** the winner inserts its bet row. The replay lookup therefore ran a moment too early, found nothing, and the loser fell through to `409 IDEMPOTENCY_CONFLICT` with no bet id, which the socket layer reports as a failed bet. This surfaced as one intermittent `betId`-less acknowledgement in a double-tap test; the money was debited once and the bet was real, so it was not a double charge -- but a player told their bet failed will place another one, and that second bet does take the money twice. Both replay paths now wait briefly for the winner's row (`findReplayBet`, 20 attempts x 25ms) instead of deciding on a single lookup. The wait distinguishes "not visible yet" from "absent": if every attempt errors, the error is re-thrown so the route answers `503` rather than asserting a conflict it has no evidence for. Proven deterministically against a repository whose winner is slow on purpose (3 of 4 cases fail against the old single lookup), and the socket double-tap test now requires *both* callers to receive a bet id.

- **The password-reset OTP attempt cap could be exceeded by choosing to send guesses in parallel.** The counter increment was already atomic, but the *limit* was not enforced where the counting happened: the route read the reset row, refused if `attempts >= max`, compared the code, and only then let a mismatch increment. Every concurrent request therefore read the same pre-burst value and passed a gate that none of them had yet moved, so all of them went on to evaluate a six-digit code -- the attacker picked the concurrency. Proven against a real database with 25 simultaneous wrong guesses: **all 25 were evaluated against a cap of 5**, and the counter faithfully recorded all 25. The budget is now claimed in the same `UPDATE` that increments it (`claimResetAttempt`), so the row lock serialises the claim and the code is evaluated at most `max` times per reset; a successful reset simply consumes its final attempt, and the legitimate owner is not locked out on the attempt they were still entitled to. Covered by `tests/integration/auth-otp-budget.test.ts` against the route (not the repository), plus the exhaustion path and the last-permitted-attempt success.
- The crash double-tap test asserted the bet-id equality *before* the balance, so an ack that arrived without a `betId` -- observed once under induced load, cause not yet isolated -- failed the test before the balance was ever read. The property the idempotency key exists to guarantee was the one property a timing artefact could hide, including a real double charge. The money invariant is now asserted first and the id comparison second.

- **The deployed websocket path has never worked; every browser client failed to connect.** `apps/web` dials the gateway at `/ws` and the gateway forwarded that path upstream verbatim, but the realtime service mounts Socket.IO at its default `/socket.io/` -- so the upgrade reached a path nothing served and every real client got a failed connection. Two suites missed it because each was individually reasonable: the socket suite dialled the realtime service *directly*, where the default path happened to match, and the gateway's own end-to-end proxy test mounted its **fake** upstream at `/ws` -- the stand-in was configured to agree with the client's view rather than the real service's, so it could never contradict the expectation. The gateway now owns the translation, exactly as it already owns path translation for every HTTP route: `buildUpstreamUrl` maps the public `/ws` to the upstream mount point (`REALTIME_SOCKET_PATH`, default `/socket.io/`) and forwards every query parameter the client sent instead of reconstructing a known subset. The stale `expect(url.pathname).toBe("/ws")` encoded the defect as the contract and is corrected, with a companion test for pass-through of arbitrary handshake params.
- Also verified outside the test harness, against the real container topology: with `postgres redis wallet game realtime api-gateway` up from the generated stack, a real `socket.io-client` on the gateway origin with `path: /ws` (token in both carriers, as `apps/web` sends it) connects and receives `connection:ready`, a bad token is still refused at the upgrade, and the direct route to the realtime service on its own mount point still works -- so the path was not fixed by breaking the direct one. CI covers this through the integration suite below, where containers cannot be booted.
- Proved the corrected path against real infrastructure: `tests/integration/gateway-ws-path.test.ts` builds wallet, game, realtime and gateway in-process and drives a genuine `socket.io-client` through `gateway /ws` -> realtime -> game -> wallet -> Postgres, asserting the upgrade, the greeting, query-string authentication, and a real bet moving the player's money. Non-vacuous: restoring the verbatim-path behaviour fails exactly the three connection cases.

- Referral commission divided by 100 (was paying 100× the intended rate).
- TRC20 deposits using the wrong confirmation depth and address prefix.
- Daily leaderboard window was empty, so the board never returned a row.
- Superadmin config changes were discarded by the game engine instead of applied.
- Multi-account clustering flagged at `> 1` account and only the triggering user.
- **Asset/OTA and VIP services** — bundle registry gated on the native wrapper
  version, with checksum and filename validation and one-active-per-range
  activation; tier progression with rakeback accrual and an idempotent claim.
- **Detection analytics (`tools/detection`)** — labelled synthetic traffic,
  risk features, and a red-team harness that scores our own admin-risk rules
  against a scikit-learn baseline.
- **Red-team & detection analytics** (`tools/detection`) — all ten brief
  capabilities: synthetic player volume, transaction-evasion transforms,
  reserved-address spoofing, evasion analysis with countermeasures, synthetic
  user behaviour, real-world event simulation, an algorithm bake-off, offline
  HTML reporting, real-time alerting, and traffic analytics.

  Three interlocks make the safe formulation safe, each enforced in code rather
  than by convention: transforms refuse any frame not tagged synthetic, generated
  addresses are drawn only from IANA-reserved ranges, and the alert sink has no
  default destination.

  Two of the six simulated evasions break our own detector — `identity_rotation`
  drops recall to exactly 0.000 (every feature we compute is per-account) and
  `amount_splitting` drops it to 0.031 (our 1000-unit withdrawal hold is a
  per-transaction check). Both are documented with concrete fixes in the README,
  and `evasion --max-recall-cost` gates the regression in CI.

  The bake-off also independently confirms the `round_amounts` blind spot in
  `rules:bands`, and refuses to present its near-perfect model scores as
  production-ready: `separability` is measured and reported, and an optimistic
  corpus is flagged in both the CLI and the HTML report.
- **Migration integrity** — every service migration now actually runs, verified
  against a throwaway Postgres by `pnpm migrate:check`.

  Five of nine services could not migrate at all, and nothing in `lint`,
  `typecheck` or `pnpm -r test` had ever noticed, because all three mistakes
  produce plausible-looking JavaScript and only fail on execution:

    * `pgm.createIndex` is `(table, columns, {name})`; the 3-arg
      `(name, table, columns)` form silently treats the *index name* as the
      table and emits `CREATE INDEX "x_y_index" ON "x" ("y")`. 15 call sites
      across history, ota, payment, referral and vip were affected.
    * `pgm.addConstraint` is `(table, name, expr)`; the same swap broke the
      uniqueness guarantees in ota, payment and referral.
    * `ADD CONSTRAINT ... UNIQUE (col) WHERE cond` is invalid SQL — a partial
      unique has to be a `CREATE UNIQUE INDEX ... WHERE`, so the one-active-
      bundle-per-native-range guarantee never existed.
    * `pgm.sql` in 7.9.0 transforms `{key}` from an *object* mapping; passing
      `$1` with an array builds `new RegExp("{0}")` and throws "Nothing to
      repeat", while its `literal()` renders strings double-quoted so Postgres
      reads `Bronze` as a column name.

  Also fixed: the auth, wallet and game `migrate` scripts were missing the `up`
  argument and `--create-schema`, so they printed usage and did nothing.

- **VIP tier ladder** — the spec's five tiers are now seeded, and the ladder
  lives in one canonical `config/tiers.json` read by the migration, the service
  and the tests. Previously the migration created `vip_tiers` empty while
  `ensure()` threw "no vip tiers configured", so every authenticated VIP route
  500'd on a fresh database; the tests passed because the fake hardcoded its own
  four-tier ladder and drifted from the spec's five.
- **Tier upgrades are now persisted** — `vip_progress.tier_id` was recomputed on
  every read and never written, and the spec's `vip_tier_history` table did not
  exist. Upgrades are stored and appended to history once, under a row lock, with
  a ready check that reports `not_ready` when the ladder is unseeded instead of
  answering healthy.
- **Realtime gateway** (`services/realtime`) — the WebSocket surface from
  04_REALTIME_EVENTS.md Part 1, closing the last structural gap: the crash
  screen's "All Bets" and "Live Wins" tabs previously rendered a hardcoded empty
  state and could never show anything.

  Socket.io with the Redis adapter for horizontal scale, handshake-authenticated
  with the same HS256 access token the REST gateway accepts, rooms
  `game:crash` + `user:{id}`, 25s heartbeat with stale-socket disconnect, and
  client `bet:place` / `bet:cashout` / `bet:cancel` forwarded to Game's internal
  endpoints. `round.tick` rides the Redis pub/sub channel (high frequency, not
  durable) while the rest fan out from the streams, per the spec.

  The realtime layer is deliberately a transport: it holds no balance, decides no
  outcome, and never computes a multiplier, so a bug here can delay or misroute
  the news of a result but cannot change one.

  A public bet feed backs the tabs, bounded to 200 rows and carrying a stable
  per-account pseudonym rather than the user id, so the feed leaks neither an
  account identifier nor a directly correlatable value.

- **Web realtime client** — a typed socket.io client and a `feed` redux slice
  (kept out of `session` so a 10Hz tick does not re-render the auth surface).
  The client is created with `autoConnect: false` and every handler is attached
  before `connect()`: the server emits `connection:ready` with the feed backfill
  the instant the connection is established, so a client that awaits `connect`
  before wiring listeners renders an empty feed until the next bet. That ordering
  is asserted by test, and a test covers the mid-round backfill itself.

  Also made `startedAt` optional on the `roundTick` action, because the wire
  format for a tick carries no start time and spreading an absent value was
  clobbering the authoritative start time `round:start` had set, which broke the
  canvas elapsed-time calculation.

- `EventBus.ping()` — a liveness check for the durable side of the bus, so a
  consumer can be truthfully "not ready" rather than listening while blind to
  every round event.
- **WebSocket client is actually connected** — `connectRealtime` shipped fully
  tested but nothing ever called it, so the All Bets / Live Wins tabs would still
  have rendered empty. Added `RealtimeProvider`, mounted above the router so the
  socket outlives navigation between the lobby and the crash screen, with the
  open/close/reopen rule extracted to `realtime/lifecycle.ts` (this project has
  no DOM in its test environment, so the rule is unit-tested directly rather than
  via a render). A source guard asserts the provider is still mounted and that no
  screen opens its own socket, so the dead-code regression cannot recur silently.

  The lifecycle's less obvious case: a **changed token while still authenticated**
  reopens rather than no-ops, because a socket left bound to the previous token
  silently receives nothing once the server starts rejecting it.

- **Every service Dockerfile now builds and starts its own code.** The
  Dockerfiles were copy-pasted and three classes of copy-paste bug had shipped:
  six services ran `pnpm --filter @gp/referral-service build`, so the artifact the
  container starts was never produced inside the image; the realtime image started
  `services/history/dist/index.js` on port 3005, i.e. the wrong service; and
  admin-risk and realtime both defaulted to port 3010, so they could not co-exist.
  `scripts/dockerfile-check.sh` (`pnpm dockerfile:check`, and `pnpm check:all`)
  asserts each Dockerfile's build target, copy target, run target, EXPOSE and
  healthcheck port all agree with that service's own package and env default, and
  that no two services claim the same port. Verified it fails when the bug is
  reintroduced. admin-risk moved to 3011.

- **Build no longer pollutes the source tree.** The shared packages are consumed as
  source (`main`/`types` point at `src/*.ts`), so their `build: tsc` emitted `.js`
  and `.js.map` directly into `src/` and `test/`. eslint then linted the build
  output (a `process is not defined` error in `packages/config`), and `git add -A`
  would have committed 34 artifacts. Those builds are now `tsc --noEmit`, keeping
  them as a type gate that emits nothing, plus a `.gitignore` guard.

  This also inflated the test count: the compiled `*.test.js` copies ran alongside
  the `*.test.ts` originals, so every shared-package test was counted twice. The
  honest total is 367, not 385.
- **The gateway now proxies `/ws`** — the realtime service was unreachable
  through the single entry point. The gateway is a fetch-based HTTP proxy, and a
  fetch cannot carry an HTTP 101 upgrade, so a browser could only reach the
  socket by talking to the realtime service directly: no single origin, no TLS
  termination on that path, and the socket bypassing whatever the gateway does for
  every other route.

  The upgrade is authenticated at the gateway *before* it dials upstream, so an
  unauthenticated client never causes a connection to the realtime service at
  all. The realtime service validates the token again on its own handshake; that
  duplication is deliberate, so the service stays safe if it is ever exposed
  directly. The token is forwarded, not re-minted, and socket.io's `EIO`/
  `transport` handshake params are preserved.

  The web client now sends the token in the **query string as well as** `auth`,
  because socket.io transmits `auth` as a payload frame *after* the 101, where a
  proxy authenticating pre-upgrade cannot see it. Two source guards assert this,
  since getting it wrong fails only at connect time and looks like a network
  fault. The client also defaults to the gateway rather than the realtime service,
  which is what a single-entry-point deployment wants.

  Two bugs the end-to-end test caught in this new proxy, both of which would have
  shipped as "the socket just doesn't connect":
    * the proxy never completed the handshake with the client. Node's `upgrade`
      event hands you a raw socket *before* the 101, so relaying frames first
      queued them into a socket nobody was reading and the client waited forever.
      Fixed with a `noServer` WebSocketServer driving `handleUpgrade`.
    * bytes that arrive in the same packet as the upgrade belong to the upstream
      stream, not the client's, and were being lost.
- **Backend security hardening** — an audit of the service boundary, then fixes
  for the five real findings. The interesting part is what the audit checked
  rather than assumed.

  *Everything already correct*: all SQL is parameterised (the two dynamic
  builders in history and auth emit only hardcoded column and clause names, with
  values always via `$n`); no error path returns a stack or an internal message;
  the idempotency keys on the money mutations are real; admin-risk already binds
  sessions to `SHA256(ip || user-agent)`.

  1. **`realtime`'s `/internal/feed` had no authentication at all.** Every other
     service guards its internal routes; this one shipped open, letting anyone who
     could reach the service read internal state. Now gated on the service token.

  2. **Service-token comparison was timing-unsafe in six services.** Seven
     `===` / `!==` comparisons leaked the token byte-by-byte through response
     timing, while *three* separate "timing safe" implementations already existed
     in the codebase (auth's `timingSafeEq`, admin-risk's `timingEqualHex`, a
     local wrapper in payment). Added one shared `safeEqual` in shared-types and
     routed every call site through `serviceTokenOk`, including auth's OTP
     comparison. A helper that is awkward to call gets bypassed, so
     `serviceTokenOk` takes Fastify's loose `req.headers` type and narrows
     internally rather than making callers cast.

  3. **`/ws` bypassed the gateway's rate limiter entirely.** Rate limiting runs in
     a `preHandler` hook, and a WebSocket upgrade never reaches Fastify's request
     lifecycle, so the socket path was an unthrottled way to open connections --
     each costing an upstream socket, a room membership and a heartbeat timer.
     Added a required `rateLimit` option to the upgrade proxy, checked *before*
     token verification so a flood never reaches the auth path, returning 429
     with `retry-after`. A limiter that throws is treated as allow, because a
     transient Redis blip must not take the whole realtime surface down; auth is
     still enforced behind it.

  4. **The money primitive accepted nonsense.** `toMoney` normalises any Decimal,
     so `-5`, `Infinity` and 40-digit values were all valid, and the shared
     `moneySchema` regex accepted `"0"` and unbounded digits. Added
     `checkMoney` (finite, strictly positive, bounded, canonical 8dp, string-only
     so no float rounding can creep in) and routed `moneySchema` through it, which
     fixes every amount-crossing schema at once rather than one call site at a
     time. Rejection reasons never echo the offending input, because they go into
     a 400 body.

  5. **No security headers anywhere.** Added `@fastify/helmet` at the gateway,
     which fronts every other service, so it is the one place that has to get
     this right on their behalf.

  Two bugs in the new validator were caught by its own tests: `"0"` passed
  despite `allowZero: false`, because the sign/zero checks ran only on the regex
  failure path and `"0"` is a legal match; and an over-long number reported
  `malformed` instead of `too_large`, collapsing two distinct problems into one.

  Also hardened `scripts/migrate-check.sh`, which flaked once on Postgres startup:
  readiness is now confirmed with a real query and retried once, because a gate
  that flakes is worse than no gate.
- **Responsible gaming service** — self-exclusion, deposit/loss/session limits,
  and age/KYC attestation, enforced at the gateway.

  This closes the gap the previous audit recorded as the platform's worst one:
  we had better fraud controls than player-protection controls.

  Enforcement lives in the gateway rather than in each service, because a control
  that one of eleven services forgot to check is not a control, and a service
  added next year inherits it for free. It **fails closed** — an unreachable
  responsible-gaming service refuses real-money requests, because the alternative
  means a dependency outage silently disables every player-protection control. The
  decision is cached for 15s so the check is affordable, and the self-exclusion
  endpoint invalidates its own cache entry so the common case is immediate.

  **Self-exclusion is one-way, enforced three times over:** there is no DELETE,
  PUT, PATCH or lift route (asserted by a test that probes all of them); the
  repository only ever ends a `cooling_off`; and a database CHECK constraint
  rejects any attempt to give a permanent exclusion an end date. Verified against
  real Postgres: the UPDATE is rejected while a cooling-off remains endable.

  A self-excluded account is refused **reads as well as play and money** — a
  blocked player who can still see their balance is a player who can still be
  tempted. A permanent exclusion reports no lifting time, because implying an end
  date would advertise an appeal process that does not exist.

  **Limits a player can only lower.** A value above the platform default is
  clamped to it and no player route raises one. The loss limit is checked *before*
  deposits, because topping the balance back up after hitting a loss cap is the
  most obvious way to defeat one. A hard per-deposit ceiling applies regardless of
  the account's own limit.

  **What this is not:** age verification and KYC are not implemented. There is no
  document capture, no identity match, no sanctions screening. The service records
  the *outcome* of an external provider's check and refuses to serve an account
  that has not passed one, so the refusal path already works on the day a provider
  is integrated. It stores an age *band*, never a date of birth, so it is not a
  holder of KYC data it has no business holding.

  Migration naming: the column is `exclusion_type`, not `type` — `type` is a
  keyword that needs quoting inside a CHECK expression, and node-pg-migrate's
  `addConstraint` third argument is a *column definition*, not a table expression,
  so both the name and the object form (`{ check }`) were needed to express the
  guarantee.
- **Leaderboard categories and game analytics** (`services/history`)

  The single-purpose winnings leaderboard already existed; what it could not do
  was the second example from the brief — rank by *most consecutive wins*. Added
  a closed `LeaderboardCategory` enum (`winnings`, `wagered`, `best_multiplier`,
  `streak`) mapped to a fixed `ORDER BY`, so the category reaches SQL through a
  lookup and is never interpolated from the request. A test submits
  `winnings; DROP TABLE bet_history` and requires a 400.

  Streaks are computed with window functions over the settled history — a loss
  resets the run, so they cannot be summed. The same logic is implemented a second
  time in the fake repository, deliberately: a single implementation would be
  tested by comparing itself to itself, and a disagreement between the SQL and the
  reference is exactly the bug that would otherwise surface as a wrong public
  ranking.

  The category route masks via a new `maskOrdered` rather than reusing
  `rankWinners`. `rankWinners` filters to `totalPayout > 0` **and re-sorts by
  payout**, so reusing it silently overrode the requested category — a
  "most wagered" or "win streak" board came back ordered by winnings. Ordering is
  the query's job; masking is the masker's job.

  **Game analytics** (`/v1/analytics/games`) derives volume, win/loss, RTP, GGR,
  average bet, average payout and win rate **from the bet ledger** rather than
  from any service's self-reported totals. A service's own number is a claim;
  RTP has to be verifiable against settlement records, which is also the number a
  regulator asks about. An empty window reports zero rather than NaN, and the
  test asserts an RTP above 100% is reported honestly rather than clamped.
- **Double-entry ledger with a separate bonus liability** (`services/wallet`),
  closing a prompt requirement the wallet did not implement.

  `OPENCODE_FINANCIAL_INFRASTRUCTURE_PROMPT.md` §C requires balanced journal
  lines, `account_type` separation (`USER_MAIN` / `USER_BONUS` / `ESCROW_LOCK` /
  `PLATFORM_REVENUE` / `AFFILIATE_POOL`), and `SELECT ... FOR UPDATE` on balance
  updates. The wallet was a single `wallets.balance` column.

  This blocks the rewards programme specifically, and not for tidiness reasons:
  **a bonus credited to the main balance is withdrawable**, which is exactly what a
  promotional bonus is not, and it would make every reward a loophole around the
  deposit and loss limits the responsible-gaming service enforces.

  Three invariants are enforced by **Postgres**, not only by application code,
  because an unbalanced journal is precisely the defect an audit exists to find:
  - a deferred constraint trigger rejects any journal whose lines do not sum to
    zero -- verified against a real database, which refuses
    `journal entry ... does not balance: lines sum to 50.00`
  - `balance >= 0` on every account -- a negative balance is rejected
  - one account per (user, type, currency) -- a second `USER_MAIN` is rejected
    rather than silently splitting a player's balance across two rows

  Idempotency is the ledger's own: `journal_entries` is unique on
  (reference_type, reference_id), so a redelivered event replays the original
  entry instead of moving money twice, independent of the caller's idempotency key.
  Accounts are locked in sorted id order to make two concurrent movements across
  the same pair deadlock-free.

  `debitBonusFirst` spends bonus credit before cash, which is what
  "non-withdrawable" means in practice: a player can play with bonus funds but
  cannot convert them at the withdrawal step, and a withdrawal that would have to
  draw on `USER_BONUS` is refused because sufficiency is checked per account
  rather than against a player's combined total.

  Also canonicalised amounts at the ledger boundary: `toMoney` normalises to 8
  decimal places but does not pad, returning `0` where a `NUMERIC(20,8)` column
  renders `0.00000000`, so a balance read back did not match what was written.
- **Rewards service** — milestone rewards, built non-monetary first and bounded
  where they are not.

  The prompt's reward vocabulary ("reach certain milestones", "incentivise
  players") is satisfied by achievements and streaks, which cost nothing and have
  no withdrawal route, so that is what the seeded catalogue is: ten non-monetary
  entries across bets placed, total wagered, best multiplier, winning bets, win
  streaks, and distinct games. Monetary rewards exist but are gated behind
  `MONETARY_REWARDS_ENABLED`, which **defaults to false**.

  A claim against a monetary reward on a deployment without the flag is
  **refused with a distinct code, not silently downgraded** — an operator has to
  learn that a catalogue entry is going unpaid rather than discovering it in a
  reconciliation. Credits land in `USER_BONUS`, never `USER_MAIN`, so they cannot
  be converted at the withdrawal step.

  The eligibility order is itself a property, and it is deliberate: a
  self-excluded player is skipped **before** the milestone is considered, so a
  reward can never become an incentive to keep playing for someone who asked to
  stop. Then the milestone, then the monetary gates.

  Monetary rewards are refused when they exceed the deployment ceiling (so the
  catalogue, not the operator, does not decide the liability), when they exceed a
  configured share of the player's own loss limit, and when they exceed the
  allowance remaining before that limit is reached. Claims are idempotent on
  (user, reward, period), so a double tap or a retried event replays rather than
  paying twice.

  A schema constraint enforces that a monetary reward has an amount and a
  non-monetary one does not, and that no amount is negative — a negative reward
  would be a withdrawal dressed as a prize.

  Two bugs found by the eligibility tests:
    * `checkMoney("0")` fails validation, so the entire loss-limit block was
      skipped for a player with **zero losses** — the most common case, and the
      players a reward is most able to exploit. A zero loss is legitimate and now
      parsed with `allowZero`.
    * a reward could exceed the player's remaining allowance before the loss limit
      bit, while still clearing the share test. Now refused as
      `REWARD_EXCEEDS_REMAINING_LOSS_HEADROOM`.
- **Tournaments service** — entry, standings, and one-time prize settlement.

  **A prize is a winning, not a promotion**, so prizes credit `USER_MAIN` and are
  withdrawable. That is the deliberate difference from the rewards service, where
  promotional credit lands in the non-withdrawable `USER_BONUS`. Conflating the two
  would have been the easy mistake and it would have made every tournament prize
  either withdrawable when it should not be, or stuck when it should be.

  Entry gates run in a fixed order, and the order is the design: an excluded
  account is skipped before anything is charged, then the fee must be positive,
  match the tournament, and sit within the deployment ceiling, then the stake
  must fit inside the allowance remaining before the player's own loss limit
  (entering is play, so it is bounded like play), then affordability. A catalogue
  therefore cannot set a stake above the cap.

  **Settlement pays exactly once.** `tournament_prizes` is unique on
  (tournament, user) and the wallet journal reference is derived from the
  tournament and the player, so a settlement timer firing while an operator also
  triggers settlement pays the same prizes once rather than twice.

  Ranking ties break on best multiplier and then on user id. Without the final
  tiebreak the order depends on the query plan, so the same data could pay two
  different players on two runs of the same settlement.

  The payout ladder is normalised so a ladder that does not sum to 100% still
  distributes the pool exactly once, amounts are floored to the 8dp of the
  NUMERIC(20,8) column so a non-terminating share cannot strand dust, and the
  undistributed remainder is **reported rather than discarded** so a
  reconciliation can see it. Settlement refuses a pool below the documented
  minimum share of the staked total, because a tournament that pays less than it
  takes is a fee with a leaderboard attached and a different regulatory reading.
- **`GameEngine` abstraction with a second game** (`services/game/src/engines`),
  closing the last structural gap from the feature list.

  The interface is shaped around the one axis on which games genuinely differ:
  **`timed`** engines reveal their outcome gradually and may cash out mid-run
  (crash), and **`instant`** engines resolve fully at bet placement with no tick
  and no cash-out window (a reel slot). `assertEngineShape` enforces that
  correspondence at registration, so an instant engine that claims auto-cashout,
  a timed engine that resolves bets early, and an instant engine that cannot
  resolve at all are all rejected rather than running. That is what makes the
  abstraction load-bearing instead of decorative: a second game cannot be a
  special case of the first, and a "reel spin" reporting a ticking multiplier
  would not type-check.

  The slot engine derives every reel from its own 8-hex window of
  `HMAC-SHA256(serverSeed, clientSeed:nonce)`, so a second game inherits provable
  fairness and a player can recompute any spin from the published seed exactly as
  they verify a crash point. The crash adapter reuses the shared
  `computeCrashPoint` rather than reimplementing the formula — an earlier draft
  did reimplement it, got it wrong, and would have given crash a different
  unverified fairness property from the rest of the platform.

  **Three bugs the tests caught, all invisible to per-spin assertions:**

  * Deriving per-reel symbols by multiplying the 52-bit value by `2^13` per reel
    and calling `toNumber()` overflows `Number.MAX_SAFE_INTEGER` at the third
    reel, so the low bits the modulo reads became garbage and **every reel drew
    the same symbol**.
  * Doing the same rotation in Decimal overflows decimal.js's default 20-digit
    precision at `2^52 * 2^26`, so the multiplication rounded the low digits to
    zero and **reels two and three were permanently symbol 0 — every spin a
    loss**. Slicing the digest directly needs no arithmetic and is exact.
  * The first paytable had a per-reel expected value of 5.71, so a three-reel spin
    returned **186x the stake — a 19,664% return to player**, bankrupting the house
    on the first hundred spins while every spin-level test passed, because each
    individual spin was arithmetically correct.

  That last one is the general lesson and is now enforced rather than assumed: a
  paytable is an economic decision, so the primary RTP guard computes expected
  value **from the paytable** — deterministic, and impossible to flake. A sampled
  estimate is a poor gate here because the distribution is heavy-tailed: 20,000
  spins measured 97.6% and 300,000 measured 95.25%, so a threshold on a small
  sample is a coin flip. The sampled test is now a *convergence* check instead.

  The registry reports `timedGames()` and `instantGames()` so a client can hide
  the live multiplier and the cash-out control for a slot, where neither exists.
  Adding a game is a registration rather than an edit to the round loop.
- **Cross-service integration tests** (`tests/integration/`, `scripts/integration-test.sh`),
  the layer between "unit tested" and "deployed".

  Every suite until now tested a service against a stand-in for its neighbour.
  That is right for unit tests and **blind for wiring**: if the wallet renames a
  route, changes its response envelope, or shifts an error code, both sides of
  the broken conversation still pass and the whole gate stays green. The failure
  would only ever appear at runtime.

  The suite runs the real `HttpWalletClient` the game service ships against the
  real wallet service, over real HTTP, on a real port, against real Postgres and
  a real Redis. It lives at the repo root because the game service drives the
  wallet without depending on it, and adding that dependency to reach its source
  would invert the architecture; `vitest.integration.config.ts` supplies the
  `@gp/*` aliases and imports service *sources*, so a stale build cannot produce
  a false green.

  **It found four real defects on the first run, and caught a regression I caused while fixing them:**

  * **Every service leaked raw database errors to callers.** No service set an
    error handler, so an unexpected failure returned Fastify's default 500
    *including the driver's own code and message*:
    `{"statusCode":500,"code":"22P02","message":"invalid input syntax for type uuid: \"it-fund-7\""}`
    — a Postgres error code, a column type, and the offending value, on
    service-token routes. `registerErrorHandler` in `@gp/config` now logs the real
    error with its stack and returns a stable envelope that says only that it
    failed, echoing the request id so an operator can still join a user report to
    the log. Wired into all 12 services.
  * **`referenceId` accepted any string, but the column is `uuid`.** Bad input
    therefore became a 500 instead of a 400, so a caller could not tell "you sent
    nonsense" from "we are broken". Now validated as uuid **or** ULID (the
    platform mints ULIDs for internal entities, so a uuid-only rule would have
    been too strict) and nullable.
  * **The wallet's own unit tests used reference ids the real database rejects**
    (`"ref-1"`). They passed because they test a fake repository, which never
    parses a uuid. Corrected to valid ids.
  * **My own uuid fix broke every bet debit, and only the integration test saw
    it.** `HttpWalletClient` sends `referenceId: null`, and `.optional()` accepts
    `undefined` but rejects `null` — so tightening to `.optional()` would have
    failed every debit in production while 604 unit tests stayed green. The field
    is `.nullish()`. This is the clearest argument for the suite existing.

  The tests also record two things that were assumptions rather than facts:
  Postgres returns `numeric(20,8)` with trailing zeros stripped (`0.7`, not
  `0.70000000`), so balances are compared by value rather than by string; and a
  wallet row is created by the `user.registered` event rather than by a balance
  change, which is asserted through a real Redis-Streams consumer group so the
  auth -> wallet wiring is proven rather than stubbed.

  Gate: 604 TS tests, 28 landing, 98 detection, 10 integration, 57 OpenAPI
  contracts; lint 0, typecheck 0, build clean, 14 services, migrations and
  dockerfile checks green.
- **Tournaments are a running service** (`services/tournaments/src/{repo,app,index}.ts`).

  Same shape of gap as rewards: the mechanics, migration and OpenAPI contract
  existed and were unit tested, but there was no repository, no routes and no
  entrypoint, so no tournament could be created, entered, played or paid. Its
  Dockerfile CMD also named a `dist/index.js` that was never built.

  The parts that move money are ordered deliberately: reserve the entry under a
  `SELECT ... FOR UPDATE` row lock, *then* take the fee, so the capacity check
  and the prize-pool growth see each other and a player is never charged for a
  seat that does not exist. Settlement computes the ladder, pays each prize
  independently, and deliberately does **not** mark the tournament settled if any
  payout failed — one bad account must not strand the rest of the pool, and
  leaving it settleable means a retry collects exactly the outstanding rows
  instead of paying the successful ones twice.

  A client-supplied entry fee is never trusted: it must match the tournament's
  own fee or the request is refused, so nobody can enter a paid tournament for
  free by sending `0`.

- **Rewards and tournaments are routed through the API gateway**, and the gateway's
  responsible-gaming classifier learned the two routes that matter.

  The classifier defaulted every unrecognised path to `"read"`, the least
  restrictive action, so taking a tournament entry (which debits a fee) and
  claiming a reward (an incentive to keep playing) were both reachable by a
  player already over their loss limit. Both now classify as `play`, while
  reading the catalogue and the standings stays `read` — excluding someone from
  *seeing* what they could have won is obstruction, not protection.

- **Dockerfile gate now verifies entrypoints exist**, not just that the CMD string
  is well formed. Proven non-vacuous by deleting `services/rewards/src/index.ts`
  and watching the gate fail.

- **`BetStatus` in the history service now includes `"placed"`**, which the column,
  the shared type and every query already knew about. The narrower type meant a
  not-yet-settled bet could not be recorded through the service's own API.

Gate: 653 TS tests, 28 landing, 98 detection, 10 integration, 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, 14 services, migrations and
dockerfile checks green.
- **The second game is now playable** (`POST /v1/games/instant/:code/bets`), which
  is what the `GameEngine` abstraction was for.

  The registry existed and was unit tested, but nothing in the service consulted
  it: every route was `/v1/games/crash/*` bound to a single `CrashRoundEngine`, so
  a client could not discover the slot, let alone bet on it. Advertising it
  through `/v1/games` without a bet route would have been a lie of exactly the kind
  this changelog keeps catching.

  The instant path is shaped around the difference from a crash round rather than
  pretending a slot is a crash round with a short timer — there is no round
  window to check, no cash-out, and no ticker, so there is no round for the bet to
  attach to. Idempotency is checked *before* the wallet is touched, so a retried
  request replays the stored outcome instead of betting the stake twice. The
  outcome is derived from the same `serverSeed/clientSeed/nonce` commitment the
  fairness endpoints already expose, so the second game inherits provable
  fairness rather than needing its own proof surface, and a single `bet.settled`
  publish is what rewards and tournaments advance from — publishing it twice
  would double a player's bet counters.

  A timed game reached through the instant route is refused rather than
  half-handled, since it has no round to attach to.

- **Every service can now actually be run.** None of the 14 had a `start` script,
  so the root `pnpm dev` (`pnpm -r --parallel dev`) resolved nothing and started
  nothing. Each now has a `start` that mirrors its Dockerfile `CMD` exactly, so
  the local command and the container command cannot drift apart.

- **Fixed a date-dependent leaderboard test.** `ranks by a win streak` stamped its
  bets with literal `2026-09-28` dates while the route defaults to a *daily*
  window, so it passed only while that was the current day and failed for a reason
  unrelated to streaks the moment the date rolled over. Its siblings already used
  a `today()` helper.

Gate: 664 TS tests, 28 landing, 98 detection, 10 integration, 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, 14 services, migrations and
dockerfile checks green.
- **Every gateway prefix is now tested, and one of them was dead.**
  (`services/api-gateway/test/routing.test.ts`)

  The rewards, tournaments and responsible-gaming routes were added to
  `ROUTE_MAP` with no test that they proxy anywhere. `ROUTE_MAP[prefix]`
  *existing* proves nothing: the value can name an env key that is unset, or a
  key that never matches a path. The new suite asserts the whole chain per prefix
  — the right upstream, the path preserved, and the identity headers a
  player-scoped service needs.

  It immediately caught that the responsible-gaming entry was keyed `responsible`
  while the route is `/v1/responsible-gaming/...`, so it never matched and the
  surface was dead on arrival. The classifier's allow-list uses the same prefix,
  which is exactly what made the mismatch easy to miss.

- **Protection lookups no longer fail open.** The rewards and tournaments services
  asked "is this player excluded?" and got a boolean, so an unreachable
  responsible-gaming service was indistinguishable from "not excluded" and a
  missing loss window from "no limit". Both readings **grant money**: a badge, or
  worse, a paid tournament entry that debits a fee.

  The lookup is tri-state now — `not-excluded` / `excluded` / `unknown` — and an
  unanswered question is not permission. A monetary claim, and any tournament
  entry, is refused with 503 when the state is unknown. The rule is scoped to
  money and to entries on purpose: a badge costs the platform nothing, and
  refusing it because a dependency was down would be a worse product for no safety
  gain. An unknown loss window is read as "limit already spent" rather than "no
  limit".

Gate: 685 TS tests, 28 landing, 98 detection, 10 integration, 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, 14 services, migrations and
dockerfile checks green.
- **Three live defects in the player-protection path, all found by running the real
  services against each other** (`tests/integration/protection-path.test.ts`).

  Every unit test injected a fake for the responsible-gaming dependency, which is
  correct for unit tests and completely blind to the most damaging possible
  defect: **calling a URL that does not exist.** A fake answers whatever it is
  asked; only a real server returns 404 for a path it does not have.

  * **Rewards and tournaments called routes the RG service does not serve.**
    Both used `/v1/responsible-gaming/exclusions/<userId>` and
    `/limits/<userId>`; the service mounts them at `/v1/player/exclusions` and
    `/v1/player/limits`, taking the user from a header. In production every
    exclusion check was a 404 read as "not excluded" — **a protection control
    silently inert, the worst kind of failure because it looks healthy** — and
    every loss-window read was null, which with a monetary claim meant a 503 for
    all of them. Now calling the real routes with the real identity header.

  * **`POST /v1/internal/check` — the endpoint the gateway uses to enforce every
    responsible-gaming control — returned 500.** `depositedSince` and
    `netLossSince` read the wallet's `wallet_transactions` unqualified, from the
    `responsible_gaming` search path. Two independent causes, both fixed: the
    schema was never qualified, and the column is `wallet_id` (joining
    `wallets.id`), not `user_id`. Because the gateway correctly **fails closed**,
    this would have refused *every authenticated request in the platform* — and
    fail-closed is exactly what makes a total outage indistinguishable from a
    working security posture.

  * **No bonus or prize could ever be paid.** Paying a promotional bonus posts
    `USER_BONUS +10` against `PLATFORM_REVENUE −10`, and a blanket
    `balance >= 0` CHECK made the contra leg impossible — the constraint forbade
    a system account from going negative, which is precisely what a contra account
    *is*. Every reward claim and every tournament payout would have failed. The
    invariant that matters is about players, whose balances are liabilities, so
    the constraint is now scoped to accounts that have a `user_id`.

  Plus a fourth, in the ledger's schema: `journal_entries.reference_id` was a
  `uuid`, but a reward claim reference is a derivation of (user, reward, period)
  and a prize reference of (tournament, player). Neither parses as a uuid, so the
  column is now `varchar(120)`. A reference identifies a *cause*, not a row.

  The new suite also asserts the ledger's invariants **in the database that
  enforces them**: a player balance cannot go negative, a contra account can, an
  unbalanced journal is rejected by the deferred trigger, and the reference
  column is a string. The wallet's own ledger tests run against a fake pool,
  which is right for testing logic and useless for testing schema — two of the
  three invariants that make double entry safe are CHECK constraints and a
  trigger in Postgres, and a fake pool cannot have them.

Gate: 685 TS tests, 28 landing, 98 detection, 19 integration, 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, 14 services, migrations and
dockerfile checks green.
- **The public edge is now tested end to end** (`tests/integration/gateway-chain.test.ts`):
  a real client, the real gateway, the real enforcement service, the real wallet.

  Every gateway test injected a fake `proxy` and a fake `responsibleGaming`. That
  is the right way to test the gateway's own logic and it is blind to everything
  *between* the parts — which is where this project has repeatedly turned out to
  be broken. The suite now proves a request carries a real JWT, reaches a real
  upstream, and comes back with a balance read out of real Postgres; that a
  self-excluded player is actually stopped, by the real RG decision rather than
  by the classifier's opinion; and that enforcement runs *before* routing, so a
  deployment which has lost its player-safety service refuses all traffic rather
  than passing some of it through unaudited.

- **Tournaments are settled against a real wallet**, which found two more defects:
  `recordPlay` passed a stray `null` as `$3` to a query that only references
  `$1, $2, $4, $5`, so Postgres could not infer a type for it and **every call
  failed** with "could not determine data type of parameter $3". And the
  affordability gate was inert for the case that matters most: `checkMoney`
  rejects zero unless told otherwise, so a player holding exactly `"0"` failed
  the parse, the `bal.ok` guard was false, and the check was skipped for the most
  common unaffordable player there is. The wallet's own debit still refused them,
  so no money moved — but the service-level check was decorative.

- **Named a gap rather than hiding it.** The double-entry ledger is only reached
  by the promotional-bonus route. Deposits, bet debits, payouts, withdrawals,
  tournament entry fees and tournament prizes all still use the older
  `applyMovement` path, so a prize is paid correctly and leaves no journal entry
  behind. The project's own invariant says every financial movement creates
  balanced journal lines; that is currently true only for bonuses. A test asserts
  the gap exists, so closing it is a deliberate change to a failing assertion
  rather than a silent one.

Gate: 689 TS tests, 28 landing, 98 detection, 32 integration, 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, 14 services, migrations and
dockerfile checks green.
- **Every wallet movement is now double entry.** The last remaining gap in the
  platform's own invariant.

  Only the promotional-bonus route posted a journal. Deposits, bet debits,
  payouts, withdrawals, tournament entry fees and tournament prizes all updated
  `wallets.balance` and posted nothing, so the ledger saw a fraction of the money
  that moved and could not reconcile any of it — which is the one job it exists
  for.

  * **`movement.ts`** names the account pair for all nine movement types, so the
    pairing is data rather than something each call site re-derives. A type with
    no mapping throws at the boundary: admitting it as "no journal required"
    would reintroduce the very bypass the table exists to remove.
  * **`postMovement`** writes the journal, applies the lines, updates the wallet,
    writes the transaction row, and then **cross-checks the ledger against the
    read model before committing**. A mismatch aborts the whole transaction. That
    is why `wallets.balance` is kept as a read model rather than replaced: the
    two are written by the same code, in the same transaction, and cannot
    silently diverge.
  * The ledger is now **mandatory**. Without one the service throws rather than
    moving money unrecorded.
  * **Migration 005** gives every pre-existing wallet an opening journal entry
    rather than writing a number straight into an account, so the opening
    position is itself auditable. Without it the cross-check would refuse the
    first transaction of every returning player.

  **ESCROW_LOCK is a net position, not a holding account.** It is tempting to
  expect escrow to return to zero each round, but a payout is stake *plus*
  winnings and a single `payout` amount does not carry the split, so a win larger
  than the stake drives it negative. That is the correct reading: a negative
  balance means the house owes players more than is in flight, and the system
  still nets to zero. Making it stake-aware would need a second field to be
  correct; a net account needs only the amount that actually moved.

  Two things this work got wrong first time, both caught rather than shipped:

  * The idempotency replay returned the stored `balance_after` without checking
    it belonged to the same player. The key is global, so that would hand one
    player's balance to another caller that guessed or reused a key — the worst
    thing the method could do. The old single-balance path guarded this, and the
    guard came with the move.
  * The first version of the integration block asserted on aggregate sums, so a
    mismatch said only that a number was wrong. Every assertion now reports the
    full ledger state, which turned a mystery that cost a whole round into a
    thirty-second fix.

  Eight new integration tests assert the invariant for real: each movement type
  produces a two-line journal that nets to zero, the escrow and affiliate
  accounts land where the mapping says, the read model and the ledger agree, a
  corrupted ledger makes the next movement *fail* rather than compound, and one
  player's key never returns another's balance. **Proven non-vacuous**: pointing
  `bet` at the wrong contra account fails two of them.

Gate: 689 TS tests, 28 landing, 98 detection, 41 integration, 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, 14 services, migrations and
dockerfile checks green.
- **The history service's SQL is now executed by Postgres** (`tests/integration/history-sql.test.ts`),
  which found three live defects in the leaderboard.

  The categorised leaderboard is the most intricate query in the platform: a
  categorised `ORDER BY` built from aggregate expressions, a three-stage CTE, a
  `FILTER` clause on an aggregate, and a window function over a running total to
  group streak runs. It had been tested exclusively against an in-memory fake I
  wrote alongside it — and I had written both, so they could agree with each other
  while both were wrong. That is exactly what happened the first time.

  * **Every categorised leaderboard query failed outright.** The `streaks` CTE did
    not project `status`, but the stage after it referenced it, so Postgres raised
    *column "status" does not exist* for all four categories. The endpoint would
    have 500'd in production; no unit test could see it, because the fake does not
    execute SQL.
  * **The streak was never published at all.** The column was aliased
    `best_streak` while the declared return type and `maskOrdered` both expect
    `bestStreak` — and `maskOrdered` drops a field it cannot find. So the board
    ranked correctly in SQL and then returned no streak to any client. The fake
    returned the camelCase key directly, which is precisely why the mismatch was
    invisible.
  * **A loss did not reset the streak.** `row_number()` inside a `CASE` is
    evaluated over every row in the partition *before* the `CASE` can discard any,
    so the loss consumed a position and the win after it was numbered 2 — a streak
    of 2 for a single win that followed a loss. A conditional `count(*) FILTER`
    applies the filter inside the aggregate, so only the wins are counted.

  **Proven non-vacuous**: reverting the conditional count to the `row_number()`
  form fails the test that distinguishes them.

  The suite also pins behaviour the fake could not: every category executes, an
  empty window returns no rows rather than a bad one, a heavy better ranks below
  an actual winner, cancelled and unsettled bets neither extend nor break a run,
  analytics agree with the board, a replayed bet is a no-op, two players may bet
  on one round, and a category outside the closed set is a 400 rather than a
  fragment interpolated into the `ORDER BY`.

Gate: 689 TS tests, 28 landing, 98 detection, 53 integration, 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, 14 services, migrations and
dockerfile checks green.
- **The game repository's SQL is now executed by Postgres** (`tests/integration/game-repo.test.ts`),
  which found a fairness-integrity defect.

  This service holds the bets, so its SQL is the most consequential in the
  platform after the wallet's, and it had been exercised only through an
  in-memory fake. Two rounds ago the tournaments repository turned out to have an
  unreferenced `$3` that made *every* call fail; the history leaderboard turned
  out to return no streak and then the wrong one. Both were invisible until a
  database ran the query.

  * **A player's fairness record could fragment across duplicate rows.**
    `user_seeds` carried only a *non-unique* index on `(user_id, server_seed_id)`,
    and `getOrCreateUserSeed` did a check-then-insert — so six concurrent calls
    all saw "none exists" and all inserted, leaving six rows for one player and
    one server seed.

    That row is the player's half of the fairness commitment: it records which
    client seed and nonce were in play, and that is what makes a past bet
    verifiable once the server seed is revealed. Fragmented, "which client seed did
    this player use?" has six answers and a dispute cannot be settled — and
    `getUserSeed`, which reads one row, becomes non-deterministic.

    Now a unique index plus a single upsert, with the deduplication in migration
    002 (which had to find the original index by its definition, since it was
    created without a name and node-pg-migrate generated one). An existing row is
    left alone on conflict, so a player who already chose a client seed keeps it;
    rotation goes through `setUserSeedClientSeed`, deliberately.

    The in-memory fake could never have exposed this: it is a Map keyed by a
    single id and is structurally incapable of duplicating a row.

  The suite also pins the fairness property that matters most, by racing it:
  **twelve concurrent nonce requests receive twelve distinct, contiguous
  nonces.** A repeated nonce is not cosmetic — the player could bet twice, see
  both outcomes, and learn the curve for a nonce they will be offered again.

  Plus what a fake cannot check: a duplicate idempotency key is refused by the
  unique index rather than silently inserting a second bet, settled states are
  durable, a placed bet has no `settled_at`, and deleting a round with bets is
  refused by the foreign key — so the record of a round players rely on cannot be
  quietly removed.

  **Proven non-vacuous**: reverting the upsert to the check-then-insert form fails
  the concurrency test.

Gate: 689 TS tests, 28 landing, 98 detection, 67 integration, 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, 14 services, migrations and
dockerfile checks green.
- **The payment repository's SQL is now executed by Postgres** (`tests/integration/payment-repo.test.ts`),
  which found a live availability defect in crypto deposits.

  This was the last repository never run by a database, and it handles the money
  with the least room for interpretation: a crypto deposit works by giving the
  player a fresh address and crediting whatever arrives to it, so the *uniqueness*
  of that address is the whole mechanism.

  * **A double-clicked Deposit button could 500.** The index was obtained by
    counting the addresses the player already had, then used to derive an address
    and store it — a check-then-insert with no lock. Concurrent deposits read the
    same count, derived the same index, and because the derivation is
    deterministic in (seed, userId, coin, network, index) they produced the *same
    address*. `crypto_addresses.address` is unique, so the second insert died with
    a unique violation that nothing handled.

    Worth stating precisely: the constraint **protected the integrity** — two
    payments could never quietly share one address — but nothing protected the
    availability, so a player who double-clicked got one success and one 500. A
    fake could never show this: it is a Map, and it is not subject to a unique
    constraint.

    Now `allocateAddress` reserves the index, derives the address and stores it
    under a per-(player, coin, network) transaction-scoped advisory lock, so
    issuance for one key is serialised while different players, coins and networks
    stay fully concurrent. The unique constraint remains as the backstop.

    The derivation is passed in as a callback rather than called before the
    reservation, because the address depends on the index — deriving outside the
    lock would reopen the same window. That keeps the repository from needing to
    know how an address is derived, which belongs to the payment domain.

    The index is now `MAX(derivation_index) + 1` rather than `COUNT(*)`: a row
    deleted from the middle would make `COUNT` hand back an index still in use and
    derive an address that already existed.

  **Proven non-vacuous**: removing only the advisory lock reproduces the exact
  production failure — `duplicate key value violates unique constraint
  "crypto_addresses_address_key"`.

  The suite also pins what a fake cannot: amounts held as `numeric(20,8)` with no
  float drift (`0.1 + 0.2 + 0.3` is `0.60000000`, not `0.60000001`), a replayed
  provider webhook is refused so a retry cannot credit a wallet twice, a
  withdrawal records who approved it, deposits are found by transaction hash, and
  one player's list contains only their own payments.

Gate: 685 TS tests, 28 landing, 98 detection, 79 integration, 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, 14 services, migrations and
dockerfile checks green.
- **The auth service is now executed by Postgres and by a real signer**
  (`tests/integration/auth-repo.test.ts`), which found a brute-force guard that
  could be raced away.

  This is the front door: every request in the platform carries an identity this
  service minted, and the gateway trusts it.

  * **`incrementResetAttempts` set an absolute value instead of incrementing.** The
    caller passed `reset.attempts + 1`, computed from a row read moments earlier —
    a read-modify-write. Two concurrent wrong-OTP requests both read 2 and both
    wrote 3, so the counter advanced by *one for two attempts*. The lockout at
    `RESET_OTP_MAX_ATTEMPTS` is the brute-force guard for a six-digit code, and
    sending guesses in parallel defeated it: 20 concurrent attempts moved the
    counter by 1 instead of 20.

    The increment is now done by the database in one statement, with no `attempts`
    parameter, so a caller cannot reintroduce the race by passing a stale figure.

    The in-memory fake did the same absolute write, so the double *agreed with the
    bug* instead of catching it — the recurring lesson, and the one that only a
    database can arbitrate. **Proven non-vacuous**: reverting the atomic increment
    to the absolute set fails three tests.

  * **`refreshTokenMatches` was documented as timing-safe and was not.** It hashed
    `candidate + storedHash` and `storedHash + candidate` and compared the two
    results with `===`, which is an ordinary string comparison that returns on the
    first differing character. The concatenation trick is a common folk attempt at
    a constant-time compare and it does not work: the timing signal lives in the
    `===`, not in what is being compared. Measured over 400k iterations, the old
    form took 9.7us for a near miss against 13.6us for a total miss — a 40% swing
    driven purely by *where* two hashes differ, which is exactly what
    `crypto.timingSafeEqual` exists to remove. It guarded the one credential an
    attacker would try to recover a byte at a time. Now `safeEqualHex`, the shared
    helper that already existed.

  The suite also pins what a Map cannot: a login resolves for a user whose email
  and phone are both NULL without matching a different account, uniqueness is
  enforced by the database rather than a racy check, a refresh token is stored
  only as a hash, a duplicate refresh hash cannot produce two live sessions, a
  used password reset is excluded from the open listing so a consumed OTP cannot
  be replayed, a partial profile patch does not drop the fields it did not
  mention, and removing a user cascades to their sessions and devices.

Gate: 692 TS tests, 28 landing, 98 detection, 99 integration, 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, 14 services, migrations and
dockerfile checks green.
- **The realtime service has been connected to by a real client for the first time**
  (`tests/integration/realtime-socket.test.ts`).

  Real-time results are a headline feature, and until now nothing had ever
  connected to them. Every existing realtime test called the handlers or reached
  into the server object, which cannot see the two things that actually break a
  websocket: whether Socket.io is bound to the socket the client dials, and whether
  the handshake a real client performs is accepted.

  It is not a hypothetical class. `buildRealtimeService` never passed
  `httpServer` to `buildRealtime`, so production Socket.io was constructed against
  no listening socket: the service answered `/health` correctly and served **zero
  websockets**. Every test passed, because the tests supplied their own server via
  `createServer` — the fake was standing in for exactly the thing that was missing.
  That is the pattern this suite keeps finding, and it is why "the tests are green"
  was never the same claim as "the feature works".

  A genuine `socket.io-client` now dials the service over a real handshake, with a
  real JWT minted the way auth mints one. Three things fall out of using a real
  client rather than the service's own object graph:

  * **The wire contract is namespaced, and a test that guessed it saw nothing.**
    The greeting is `connection:ready`, not `hello`; the client ping is `app:ping`,
    not `client:ping`. Asserting through the exported `SERVER_EVENTS` /
    `CLIENT_EVENTS` constants means the client and the server cannot drift apart
    silently again.

  * **`connection:ready` is emitted synchronously inside the connection handler.**
    A listener attached after the `connect` event has already missed it, which is
    indistinguishable from the server never sending it. The client buffers every
    frame from socket creation — where a real client library subscribes — so an
    early frame is checked before any waiting begins. Two of my own tests failed
    here before the buffering existed, and a real client library would have shipped
    the same bug.

  * **A service token is not accepted, and that is correct.** The handshake verifies
    a JWT against `JWT_ACCESS_SECRET`, so the test now mints a real token. That
    turns it into a test of the auth → realtime trust boundary the gateway depends
    on, rather than of a stand-in. A token signed with a different secret and a
    token with no subject are both refused.

  The feed is exercised through its real transport: a separate `EventBus` on the
  same Redis publishes `round.tick` on the channel, as the game service does from
  its own process, and the connected client receives it with the round intact.
  `round.tick` rides a channel rather than the durable stream, so this is the
  genuine fan-out path rather than a call into the realtime service's own graph.

  Privacy is verified the only way it can be: two clients with different
  identities connect simultaneously, each is greeted as itself, and neither
  receives the other's `bet:accepted` / `bet:cashed_out` / `bet:rejected` frames.
  Rooms are the boundary, and the gateway's `/ws` proxy is the other one.

  **Proven non-vacuous**: removing the single `httpServer: app.server` argument
  fails six of these tests, starting with "connects over the wire".

Gate: 692 TS tests, 28 landing, 98 detection, 107 integration, 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, migrations and dockerfile checks
green.
- **The admin audit trail can fork under concurrent admin actions, and an action
  could leave no trace of having happened** — `tests/integration/admin-risk-repo.test.ts`
  against a real database.

  This log is the answer to "who did this, and can they have changed the record".
  Its entire guarantee is the hash chain: entry N's hash commits to entry N-1's
  hash, so removing or editing an entry breaks every hash after it.

  `audit()` read the tail and then inserted a child of it. Read-then-write, with no
  transaction and no lock. `sequence_number` is `bigserial`, so the inserts never
  conflicted — they simply interleaved.

  **Measured: 20 concurrent audits produced 14 separate chain roots.** Fourteen
  entries claiming no predecessor, and two lineages neither of which leads to the
  other.

  Why that is worse than an ordering artifact: each branch is internally
  well-formed, so **nothing looks tampered with**. A verifier walking
  `previous_hash -> current_hash` finds two chains, follows one, and the action
  recorded on the other branch never appears to have happened at all. No row was
  altered; an action simply vanishes from the trail. And concurrency is not a rare
  edge here — it is what a bulk enforcement sweep, a refund batch, or an incident
  response *is*. The actions most likely to be questioned weeks later are the ones
  most likely to be missing.

  The append now takes a transaction-scoped advisory lock, making the read of the
  tail and the insert indivisible with respect to each other — the same
  `pg_advisory_xact_lock` pattern payment already uses for address allocation. It is
  transaction-scoped rather than session-scoped on purpose: it releases
  automatically when the transaction ends, so a failed append cannot wedge the log
  and leave every later audit write blocked.

  The suite also pins what the chain is *for*, from the reader's side rather than
  the writer's: exactly one root; every entry's `previous_hash` equal to the
  immediately preceding entry's `current_hash`; no two entries claiming the same
  parent; each stored hash reproducible by recomputing over what is actually
  persisted; and **an edited entry detected as broken** rather than silently valid —
  which is the only test here that a tampered log cannot pass.

  Two of my own test bugs were fixed rather than worked around: `createAdmin`
  requires an `id` and a TOTP secret, so omitting them is a constraint violation
  rather than a defaulted column, and `risk_flags.user_id` is a real `uuid`.

Gate: 692 TS tests, 28 landing, 98 detection, 112 integration, 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, 14 services, migrations and
dockerfile checks green.
- **`pnpm dev` started no backend at all** — all 14 services now have a `dev`
  script, and a CI gate asserts it.

  The root `dev` script is `docker-compose ... up -d postgres redis && pnpm -r
  --parallel dev`. Every service declared only `start`, and `pnpm -r` **skips any
  workspace project with no matching script** — silently, with no error. So the
  documented way to run the platform brought up Postgres, Redis and the web app,
  and then started zero backend services. auth, wallet, game, the gateway: none of
  them. `pnpm -r --parallel dev` output was `apps/web dev$ vite` and nothing else.

  This is the same shape as the six missing `start` scripts it was meant to fix, one
  level up: a fix that was verified by reading a script rather than by running the
  command, so the command it was supposed to enable stayed broken. No test caught
  it because not one test starts the platform the way a developer does — and no test
  was going to, since that is precisely the assumption being questioned.

  Each service now declares `dev` as `tsx watch src/index.ts`: sources reloaded on
  change, which is what `dev` should mean, kept distinct from `start`, which runs
  the built output. Verified by actually booting one: `ota` under its own `dev`
  script, against a real Postgres, answered `/health` 200 and logged its listening
  address. It also failed correctly first -- `SERVICE_TOKEN: Required; CDN_BASE_URL:
  Required` -- which is the fail-closed config check doing its job, not a
  regression.

  Because a missing script is invisible by construction, the only defence is to
  assert it. `scripts/service-scripts-check.sh` requires `dev`, `start` and `build`
  from every service, and `migrate` from those that own a schema -- api-gateway is
  pure routing and realtime is Redis-only, so neither has migrations to apply and
  requiring one would be demanding a lie. It runs in CI and in `check:all`, and
  names the offending service and script rather than exiting quietly.

  **Proven non-vacuous**: removing `dev` from `vip` alone fails the check with
  `vip missing script(s): dev`, and restoring it passes.

Gate: 692 TS tests, 28 landing, 98 detection, 112 integration, 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, migrations, dockerfile and
service-scripts checks green, 14 services.
- **The VIP service executed by Postgres: concurrent volume cannot be lost, a claim
  cannot be taken twice, and its errors now name the call that failed**
  (`tests/integration/vip-repo.test.ts`).

  VIP is where wagering volume becomes tier, and tier becomes rakeback, so the
  counters *are* the mechanism. A player can easily have several bets settling at
  once, so concurrent `addWagered` is the normal case rather than an exotic one --
  and losing volume there does not throw. It silently slows a player's progression
  and lowers the rakeback they are entitled to, which is the kind of defect that
  surfaces months later as a complaint rather than as an alert.

  The increments turned out to be correct: `total_wagered = total_wagered + $2`,
  done by the database in one statement. So this suite exists mainly to **pin** that,
  because the natural refactor -- read the row, add in application code, write it
  back -- passes every sequential test and quietly loses money.
  **Proven non-vacuous**: changing that one `+` to an absolute set fails two tests,
  with `expected '10.00000000' to be '200.00000000'` for 20 concurrent settlements
  and `expected '0.20000000' to be '0.30000000'` for the two-increment case.

  Also proven here, because only a database can arbitrate them:

  * **A rakeback claim cannot be taken twice.** The idempotency key is the only
    thing between a retried request and a double-spend. A retry returns null and
    leaves exactly one row -- and so do eight *concurrent* identical claims, which
    a check-then-insert could not survive.
  * **Money stays exact.** `0.1 + 0.2` is `0.30000000000000004` in binary floating
    point; a loyalty counter that drifts disagrees with the wallet. The stored
    values come back as the exact 8-decimal strings.
  * **The seeded tier ladder is a ladder.** Levels and thresholds strictly increase,
    because selection reads this table and a ladder that doubled back would make a
    player's tier depend on row order.
  * **A tier change is recorded once.** `applyTierChange` locks the row, so a
    replayed transition is a no-op rather than duplicated history.

  One real defect, small but the kind that costs an engineer time at the worst
  moment: **all five progress methods reported the previous method's name in their
  errors.** Copy-paste, so `addWagered` on a missing row threw
  `VipRowMissingError: addRakeback ...` -- pointing at a call that was never made.
  In a money path the error's job is to say which call to look at. The labels are
  now correct, and a test asserts each one so they cannot drift apart again.

  Two migration-ordering notes worth recording: `vip_tier_history` is created in
  migration **002**, not 001, and the migration file already carries a comment
  noting it was missing from the schema spec; and the threshold column is
  `min_wager`, not `threshold_wagered`. Both cost a test author a wrong assumption
  first.

Gate: 692 TS tests, 28 landing, 98 detection, 119 integration, 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, 14 services, migrations,
dockerfile and service-scripts checks green.
- **Self-referral was blocked in one HTTP handler and nowhere else — now the
  database refuses it** (`services/referral/migrations/002_no_self_referral.cjs`).

  Referral is the one place a user can generate money for another user, so its
  invariants are financial invariants. Two were already in the schema where they
  belong: `referred_id` is UNIQUE, so a player is referred once and by one person,
  and `referral_commissions` is UNIQUE on `(bet_id, referrer_id)`, so a
  redelivered `bet.settled` cannot pay the same referrer twice. The event bus
  guarantees at-least-once delivery, so that second one is a routine path rather
  than an edge case -- eight concurrent identical settlements still leave one row.

  The third was enforced in the signup handler, and **only** there.
  `insertRelations` is the method that actually writes these rows, and the one the
  batch mapping job calls. It wrote `referrer_id = referred_id` without complaint.
  A user has exactly one code of their own; entering it at their own signup would
  have started them earning commission on their own betting.

  The part that makes it worth a constraint rather than another guard: the row it
  produces is **unrecoverable**. `referred_id` is UNIQUE, so once a user is
  recorded as referred, every later legitimate referral for them conflicts and is
  swallowed by the `ON CONFLICT DO NOTHING`. That player loses their referrer's
  commission permanently, and no error is ever reported.

  A CHECK constraint holds for every writer -- a future batch import, a script, a
  direct repository call -- and cannot be bypassed the way a handler check can.
  **Proven non-vacuous**: with the constraint removed from the migration the insert
  resolves successfully and the test fails.

  The handler check stays. It also rejects same-*device* referral via a second
  auth call, which no constraint can express; this closes the path that had no
  check at all rather than replacing the one that has a broader job.

Gate: 692 TS tests, 28 landing, 98 detection, 126 integration, 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, 14 services, migrations,
dockerfile and service-scripts checks green.
- **OTA ranked a prerelease as newer than its release, so a stable client would
  have been offered the beta of the version it already runs**
  (`tests/integration/ota-repo.test.ts`, `services/ota/src/bundle.ts`).

  `compareVersions` filled absent segments with `?? 0`, which is what made the whole
  thing wrong. `1.2.0-beta.1` parses to `[1, 2, 0, "beta", 1]` and `1.2.0` to
  `[1, 2, 0]`, so the fourth segment put a *string* on one side and the *number 0* on
  the other. The two then fell through to a string comparison -- and digits sort
  before letters, so `"beta" > "0"` and the function returned 1. **The prerelease
  came out newer than the release.**

  OTA is where that costs the most. `resolveVersion` offers a bundle when
  `compareVersions(bundle.version, client.current) > 0`, so a client on a stable
  `1.2.0` would have been offered `1.2.0-beta.1`: unreleased code, downloaded and
  installed over a working app, with a checksum to make it look deliberate. Nothing
  else in the comparison was wrong -- segments were already compared numerically, so
  `1.10.0 > 1.9.0` held, which is the other case this kind of helper usually gets
  backwards.

  An absent segment now means "this side is the release", and the side carrying the
  prerelease is the lower version. Numeric identifiers rank below alphanumeric ones
  as semver requires, so `1.2.0-1` precedes `1.2.0-beta`, while `1.2` and `1.2.0`
  remain equal. **Proven non-vacuous**: with the prerelease branch removed the
  comparison fails.

  The rest of OTA's invariants were already sound and are now pinned against a real
  database rather than a Map: **one active bundle per native-version range**,
  enforced by the partial unique index the schema already carried, so two concurrent
  activations resolve to one winner with no rejection rather than a raw constraint
  violation; **a client never offered a bundle its wrapper is too old to run**,
  checked before anything else, including the `2.10.0` versus `2.5.0` boundary; **a
  client never offered the bundle it already runs**, which would otherwise re-download
  tens of megabytes on every launch; and **checksums lower-cased on the way in**, so a
  case-sensitive comparison on the client cannot pass on a differently-cased digest
  and skip verification. That last one is validated at the API layer with
  `isSha256`, and the repository trusting that is correct -- so the test sends a real
  64-character digest rather than the 32 I first wrote.

Gate: 692 TS tests, 28 landing, 98 detection, 134 integration, 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, 14 services, migrations,
dockerfile and service-scripts checks green.
- **"Every service is exercised by the integration suite" is now a CI check, not a
  claim in a changelog** (`scripts/integration-coverage-check.sh`).

  The suite grew one file at a time, and this round produced a good example of why
  that matters. Asked whether wallet, responsible-gaming, rewards and tournaments had
  database coverage, the honest-looking answer from filenames was no -- when in fact
  all four are exercised by `money-path`, `protection-path` and `gateway-chain`.
  Filename reasoning gives the wrong answer, and the fix is to check what the tests
  actually import: each service must be imported by at least one file under
  `tests/integration/`, matched against `services/<name>/src` so a same-named package
  elsewhere cannot satisfy it.

  It also refuses to pass on an empty suite, since "every service is covered" is
  trivially true of zero tests. **Proven non-vacuous**: removing `ota-repo.test.ts`
  fails with `ota not exercised by any integration test`.

  Current state: **14 services, 12 integration test files**, all of them executed by
  Postgres, Redis, a real Socket.io client, and a real JWT rather than by a
  stand-in.
- **No Docker image had ever been built. All 14 now build, migrate, boot and report
  healthy** — and running them found four defects nothing else could see.

  The only check that had ever touched a Dockerfile verified that the file named as
  the entrypoint exists. Its own success message claimed *"every Dockerfile builds,
  runs, and exposes its own service"* — it did none of those three things, which is
  the same overclaim as a green gate that verifies nothing, one layer down. The
  message now says what it actually checks, and says who runs the images.

  `scripts/image-smoke-check.sh` does the real thing: build, apply the service's own
  migrations, start the container, and assert **the container's own HEALTHCHECK
  reaches `healthy`**. A successful build is not a working image.

  1. **Every healthcheck probed `localhost`, which on Alpine resolves to `::1`
     only**, while the server binds IPv4 — so the probe got connection-refused
     forever. The containers served perfectly and were marked unhealthy
     permanently, which in compose `depends_on: service_healthy`, a Kubernetes
     liveness probe or ECS is a restart loop. Now `127.0.0.1`, in all 14.

  2. **api-gateway probed `/health` while serving `/v1/health`.** `/health` is not
     exempt from the auth hook, so the probe got **401** on every attempt: a
     permanently unhealthy gateway that was in fact routing traffic correctly.

  3. **`@gp/config` imported `@gp/shared-types` without declaring it.** Harmless on
     a full workspace install, fatal under the filtered install a Dockerfile does —
     so **the image build failed outright**. A real undeclared dependency, hidden by
     hoisting.

  4. **The responsible-gaming container could not start at all.** It was the only
     file in the repository using `import { Pool } from "pg"`; `pg` is CommonJS, and
     Node's native ESM loader cannot detect its named exports, so the container died
     with `SyntaxError: The requested module 'pg' does not provide an export named
     'Pool'`. Every other service uses the default import, and `tsx` is lenient
     enough locally to hide it — 692 unit tests, typecheck and lint all green over a
     service whose production entrypoint threw on line 2.

  Also: **four services had no `.env.example`** (realtime, responsible-gaming,
  rewards, tournaments), so they could not be configured from the repo at all. The
  keys are now generated from each service's own env schema, so they cannot drift;
  realtime's is Redis-only and does not claim a `DATABASE_URL` it does not have.

  And a missing discipline: every service validates its *configuration* at boot and
  names the variable, but none checked its *dependencies*. The wallet container died
  with `MaxRetriesPerRequestError` from inside ioredis and nothing anywhere said the
  cause was Redis. `assertDependenciesReachable` now runs in `@gp/config` and fails
  by name. Its position matters and is commented as such: it must run before the
  first dependency *use*, because `await bus.subscribe(...)` at module scope is
  itself a Redis round trip — the first version of this fix sat in `start()` and was
  never reached, since the process was already dead.

  Finally, `dockerfile-check.sh` gained the cheap static half of the lesson: a
  HEALTHCHECK must probe a path `src/app.ts` actually registers, and must not use
  `localhost`. That is a static check and cannot be the proof — the smoke test is —
  but catching a path typo costs nothing instead of a five-minute build.
  **Proven non-vacuous**: pointing api-gateway back at `/health` fails the check.

  All 14 services verified individually: built, migrated, started, `healthy`.

Gate: 692 TS tests, 28 landing, 98 detection, 134 integration, 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, migrations, dockerfile,
service-scripts and integration-coverage checks green, plus a real image built and
health-verified in CI.
- **The platform can now be run as one thing — and running it found a URL that
  routed admin actions to the wrong service** (`infra/docker-compose.stack.yml`,
  `scripts/compose-generate.sh`, `scripts/stack-check.sh`).

  Every service had been verified individually by this point, which is exactly the
  state in which a system can be green end to end and still not run. There was no
  full-stack compose file at all: `infra/docker-compose.yml` defined Postgres, Redis
  and MinIO and nothing else, so the documented way to run the product brought up
  datastores and stopped.

  **`docker-compose up` could not start either.** MinIO's image cannot be pulled
  here (`pull access denied`), and nothing in the platform consumes S3 -- no service
  reads a bucket and no env schema has one. So an unused service was making the
  committed local environment fail outright. It now sits behind a `profiles` entry
  rather than being deleted, so `up --profile s3` still works if an object store is
  ever wanted.

  **The `.env.example` was pointing admin traffic at the wrong service.**
  `ADMIN_RISK_URL` advertised port **3010**, which is *realtime's* port -- so an
  admin action was routed to a different service and appeared to succeed, which is
  worse than a 404. `REALTIME_URL` pointed at **3004**, which is nobody's port at
  all, and `responsible-gaming`, `rewards` and `tournaments` had no entry and could
  not be addressed by name. Ports drift silently: nothing tests, types or builds
  against a number written in a document.
  `scripts/service-url-check.sh` now asserts every advertised service URL matches
  that service's real port, and deliberately ignores external endpoints such as
  `CDN_BASE_URL` which legitimately point outside the platform.
  **Proven non-vacuous**: restoring `ADMIN_RISK_URL` to 3010 fails with
  `ADMIN_RISK_URL points at 3010, service runs on 3011 -- 3010 is realtime's port`.

  The stack file is **generated**, because a hand-maintained 14-service compose file
  is a second source of truth that rots. `scripts/compose-generate.sh` reads each
  service's **own env schema** and derives a value that satisfies the zod rule
  beside each key, so a service that gains a required variable gets one rather than
  `"local"`. Getting there cost three iterations of my own bugs, each of which is a
  way a generated file silently misleads:

  * every required variable was set to the string `"local"`, shorter than the
    schema's own minimum, so all 14 containers crash-looped on
    `SERVICE_TOKEN: String must contain at least 16 character(s)`
  * `REDIS_URL` was passed through the generic resolver and became
    `http://redis-url.localhost:9999`; ioredis read the path as a filename and every
    service died with `connect EACCES /`. Connection URLs are now set from the
    stack's own service names, after the resolver runs
  * `OTA_URL` resolved to `ota-url.localhost` because the lookup was case-sensitive
    against lower-case service names, and `auth`/`api-gateway` were missing the JWT
    secrets and base service URLs **entirely** -- those come from `baseEnvSchema` in
    `@gp/config`, which a scan of the service's own file cannot see. Both are now
    handled, and the gateway resolves all 14 upstreams to real services

  `scripts/stack-check.sh` asserts the generated file still describes something that
  can start: every Dockerfile has a stack service, every service has a healthcheck
  so readiness is observable, and every `DATABASE_URL` selects the schema that
  service's **own migrate script** declares. That last one is not the directory
  name -- `responsible-gaming` owns the schema `responsible_gaming`, and the
  mismatch only surfaces when a query touches a table.

  **A note on that check, because it is the whole theme of this repository**: its
  first version compared the search_path as a **substring**, and `search_path%3Dgame`
  is a prefix of `search_path%3Dgames` -- so pointing a service at the wrong schema
  passed. A gate that cannot fail is exactly what I have been hunting all round, and
  I wrote one in the same breath. It now decodes and compares exactly.

  **Verified, all 16 containers healthy at once**: Postgres, Redis and all 14
  services. A public route resolves `gateway -> ota -> Postgres` and returns 200. A
  request with a valid JWT traverses `gateway -> wallet -> Postgres` and returns the
  domain answer (`404 wallet not found`, for a user who has no wallet yet) rather
  than a routing failure, and the same request with a malformed token is rejected
  **401 at the gateway**, never reaching the wallet.

  README's getting-started had its own gaps: it started Redis but never Postgres,
  and its migration loop listed 10 of the 12 schema-owning services, so following it
  exactly produced a half-migrated platform. Both rewritten.
- **The package that ships the APK had no tests, and the suite reported success
  while skipping it** (`apps/mobile`).

  `apps/mobile` is the Capacitor shell that becomes the shipped artifact:
  `apk:release` assembles an APK gated by `pnpm -r build`. It also had **no `test`
  script**, so `pnpm -r test` skipped it and printed nothing --
  `pnpm --filter @gp/mobile test` exits 0 having run zero tests.

  That is the same silent skip as `pnpm -r dev`, in the same workspace, one level
  over, and the same fix applies: assert the script exists rather than trust the
  summary line. `service-scripts-check.sh` now requires a `test` script from every
  app and service. **Proven non-vacuous**: removing it reports
  `mobile no test script, so pnpm -r test silently skips it`.
  `packages/` is exempt by design -- library code with no behaviour of its own.

  There is no application source in this package by design: `webDir` points at the
  web app's build, so the package's entire surface is its configuration, and several
  of those fields are security properties of a WebView holding a real-money
  session. Nothing asserted any of them:

  * `webContentsDebuggingEnabled: false` -- on, and anyone who can plug a device in
    reads the DOM, the localStorage session and every in-page token of an
    authenticated player
  * `allowMixedContent: false` -- otherwise plaintext loads inside an https WebView,
    downgrading the origin the session runs under
  * `androidScheme: "https"` -- a plaintext scheme changes the origin and breaks
    secure-context assumptions
  * `appId` is a legal, already-released package name, since a published package id
    cannot change without becoming a different app
  * `CapacitorHttp` stays off, because it rewrites every authenticated request
    through the native layer, changing cookie and CORS behaviour

  **The APK it builds was also assembling whatever happened to be in
  `apps/web/dist`** -- nothing built the web app first, and no CI job builds the APK
  at all, so on a clean checkout `apk:release` packaged an empty directory: a
  shipping artifact whose WebView opens to nothing, discoverable only on a device.
  Both apk scripts now build the web app before syncing. The corresponding test
  asserts the *structure* -- that `webDir` resolves to the web app's `dist` and that
  the web app has a `vite build` -- rather than that `dist/` exists right now, since
  whether it exists is a build-order question and CI runs tests before builds.

  And the same stale-config class again, this time in the web client.
  `.env.example` documented **`VITE_WS_URL`**, which **nothing in `apps/web` ever
  reads** -- the code reads `VITE_REALTIME_URL` and `VITE_REALTIME_PATH` -- and its
  value pointed at **3004, which is not any service's port**. Following the
  documented example configured nothing at all, and the socket fell back to its
  compiled-in default. `VITE_APP_VERSION` and `VITE_CDN_URL` were documented and
  referenced nowhere; both removed rather than wired to invented uses.

  `service-url-check.sh` now closes the loop in both directions: every
  `import.meta.env.VITE_*` the web client reads must be documented, **and** every
  documented `VITE_*` must actually be read. A build-time variable cannot be caught
  by a type error or a failing test, because a missing one is exactly what `?? "..."`
  is written to handle -- so the only defence is to compare what the code reads
  against what the example documents.

Gate: 698 TS tests (was 692), 28 landing, 98 detection, 134 integration, 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, and six artefact-level checks green.
- **The web client's mandatory-update gate was a message, not a gate — and the OTA
  checksum it discarded was decorative end to end** (`apps/web`).

  `apps/web/src` contained **no occurrence of "checksum", "sha256", "digest" or
  "integrity"** anywhere. The OTA service goes to real trouble to compute a SHA-256,
  store it, and lower-case it on the way in — an integration test proves all three
  against a real database — and the client threw it away.

  The API client's declared response type listed only
  `{ updateAvailable, version, mandatory }`, so `checksum` and `bundleUrl` were
  discarded **at the type boundary** and nothing downstream could check anything.
  Typing a response down to the three fields you happen to read is how an integrity
  mechanism becomes decoration.

  **The gate itself was the worse finding.** On every load, the splash screen asked
  the OTA service for its version and, when the answer was `mandatory`, set the
  message *"A mandatory update is downloading. This may take a moment…"* — and then
  **fell straight through to `endpoints.me()` and logged the user in.** Nothing was
  downloaded. No checksum was checked. The one control that exists to keep a
  known-vulnerable build out of a real-money app was a string, and it announced work
  that never happened.

  It now stops: no session is established, the screen renders as an `alertdialog`
  with the required version and a reload, and that reload is the only affordance
  because the remedy *is* the new bundle. And an update that arrives without a
  well-formed digest is **refused rather than shown** — honouring an unverifiable
  `mandatory` notice means trusting whoever answered the request, and the endpoint
  answering it is reachable by anything that can spoof one response. An update notice
  with no checksum, a malformed one, or an upper-case one is rejected; a client with
  no update is not, since that legitimately carries an empty digest.

  **The version it reported was the literal `"1.0.0"` while `package.json` said
  `0.1.0`.** Since the service decides what to offer with
  `compareVersions(bundle.version, client.current) > 0`, a client claiming 1.0.0 is
  offered every bundle built since 1.0.0 forever, and a client genuinely on 0.9.0
  would never be told about a bundle it needs. The version is now injected at build
  time from `package.json`, so bumping the version and reporting it are the same act
  and cannot drift apart.

  This is also the first time the web client has rendered a component in a test: it
  had **no DOM test environment at all**, so the component gating a real-money app
  had never been executed. `@testing-library/react` and `jsdom` are added and the
  gate is driven through the real component with only the API client mocked.
  **Proven non-vacuous**: restoring the message-and-carry-on behaviour fails the two
  tests that assert the user is stopped.

  Two test-authoring mistakes worth recording, because both produced a false
  failure that looked like a product bug: the store's default export is the
  *session slice alone*, so wrapping it directly gave a state with no `.session`
  (`Cannot read properties of undefined (reading 'accessToken')`); and because vitest
  runs with globals disabled, testing-library does not auto-register its cleanup, so
  one render leaked into the next and the second query found two copies of the same
  element. A third was mine rather than the code's: with no access token in the
  store, `endpoints.me()` is *correctly* not called, and my assertion that it was
  was simply wrong.
- **"Provably fair" was displayed and never verified — now a player can check it
  themselves** (`apps/web/src/features/fairness/`).

  Third instance of the same shape, and the most consequential for a player. The app
  shell advertised a **"Provably Fair"** destination, the splash screen announced
  **"Provably fair · instant payouts"**, the crash screen showed a truncated
  server-seed hash next to chips linking to `/fairness/verify` — and that route
  rendered a spinner placeholder. `apps/web/src` contained **no hashing at all**.

  So the commitment was published, displayed, and never checked. That is the worst
  version of a fairness claim: it looks like an assurance while offering no way to
  test it, and a player who wanted to verify a round had no mechanism to do it.

  The page now performs the real check: it fetches the commitment the server
  published for the current round, takes a revealed seed, recomputes `SHA256(seed)`
  **in the browser**, and reports honestly either way — including the computed digest
  so the two can be compared side by side.

  Two design points worth recording, because both were easy to get wrong:

  * **The verification is not shared with the server, deliberately.**
    `packages/shared-types` already implements `serverSeedHash` and `hmacSha256Hex`,
    but on `node:crypto`, which does not exist in a browser. Reusing it would mean
    bundling a Node shim into a player-facing bundle — and a verifier that ships
    *inside* the thing it verifies is not the independent check anyone wants to run.
    So there are now two implementations, and `fairness-verify.test.ts` cross-checks
    the browser's against the server's real functions over seven vectors, including
    empty, unicode and 1 KiB inputs. If the two ever diverge, honest seeds start
    being rejected — which a player reports as *"the game is rigged"* — so the
    divergence has to be caught by a test rather than in production.

  * **One divergence is recorded rather than papered over.** Web Crypto refuses a
    zero-length HMAC key with a bare `DataError`; Node's `createHmac` accepts one.
    The server never issues an empty seed, so there is nothing for the two to agree
    about, but the boundary is now explicit and asserted, so it fails with the
    browser's own explanation instead of an opaque error from inside WebCrypto.

  "Could not check" is also kept distinct from "did not verify" throughout: a missing
  seed, a malformed commitment and an unavailable Web Crypto each report *why*, and
  none of them can read as a pass. A verifier that always says "verified" would be
  worse than none, because it launders the operator's word into something that looks
  like evidence. **Proven non-vacuous**: making the comparison always return `ok`
  fails four tests.

  Also fixed: the crash screen's chips pointed at `/fairness/verify?round=N`, a route
  that has never existed, so they now go to `/fairness`.

  Three of my own mistakes here, each caught by a gate rather than by reading: I
  asserted the verifier should *reject* an upper-case commitment while also asserting
  it should *normalise* it, and normalising is correct — the service lower-cases on
  write precisely so a client cannot skip the check by comparing case-sensitively,
  so a stricter verifier would refuse honest seeds. I asserted `endpoints.me()` was
  called on a path where correctly it is not. And the empty-key vector surfaced a
  real cross-implementation difference that I had assumed did not exist.
- **The settings screen told players to "set deposit limits" and "take breaks".
  Neither was possible.** (`apps/web/src/features/responsible-gaming/`)

  `apps/web` contained **no reference at all** to `/v1/player/limits`,
  `/v1/player/exclusions` or `/v1/player/attestation`. There was no navigation entry
  for them, only a "Play responsibly" card in settings whose entire content was
  prose: *"Set deposit limits, take breaks, and never chase a loss. If gambling stops
  being fun, take a break."*

  Every control that sentence names was unreachable. That is a different class of
  defect from an unfinished feature: the product was describing, in its own interface,
  protections it did not offer. For a real-money business the misrepresentation and
  the missing control are the same finding.

  The service had implemented all of it, and implemented it properly — a player may
  only ever **lower** a limit, because raising is deliberately absent from the player
  surface and the upsert clamps to the platform default, which is the correct rule for
  a limit rather than a starting point. None of it was reachable.

  So there is now a **Play Responsibly** screen that shows the player's real deposit,
  loss and session limits, lets them tighten any of them, and offers self-exclusion
  for 24 hours, 7 days or 30 days. It is in the navigation, and the settings copy that
  names the controls now links to them.

  Two details in the copy are deliberate:

  * **Self-exclusion is described as irreversible before the player commits**, not
    after. The service exposes no lifting route and deliberately implies no end date,
    because a "lifting point" would invite an appeal process that does not exist. The
    button says so rather than letting a player discover it afterwards.
  * **The client cannot raise a limit, and says so.** There is no field for it, and
    the confirmation states the rule rather than leaving the player to wonder why a
    larger number did not take.

  The negative tests are the ones that matter, because a responsible-gambling control
  that fails **open** is worse than one that is absent: a player who cannot read their
  limits must never be shown something that reads as "unbounded" or "platform
  default". So an unread state renders as an explicit *unknown* with the block
  withheld, a service rejection surfaces as an alert rather than a success message,
  and only the fields the player actually filled in are sent — an untouched limit is
  left alone rather than echoed back.

  **That test caught a fail-open in my own work.** When `playerLimits()` rejected, I
  had the block still rendering with `limits === null`, which displays "platform
  default" in all three fields — exactly the false statement the test exists to
  prevent, written by me, two minutes earlier. Fixed with a `loaded` flag distinct
  from `limits`, because "not read" and "no personal limit" must never render the same
  thing.
  **Proven non-vacuous**: removing that one guard fails the test.

  My first non-vacuity attempt was **invalid and I discarded it**: the mutation broke
  the file's syntax, so the suite reported 82 tests instead of 90 — a load failure I
  briefly read as a result. Re-done as a single-token change (`{loaded ?` to
  `{true ?`), it fails exactly the one test it should.

  And a correction to something I said mid-round: I claimed no route existed to set a
  deposit limit. That was my grep deduplicating `GET /v1/player/limits` and
  `PUT /v1/player/limits` to the same string. `PUT` does exist, with exactly the
  correct monotonicity rule. The gap was that the client never called it.
- **The crash screen let a player "bet" and showed them a payout the server never
  computed. It now places real bets over the socket.**

  The whole client had no money path. `POST /v1/games/instant/:code/bets` was never
  called, and the socket's `bet:place` / `bet:cashout` / `bet:cancel` were never
  emitted — the only frame the client ever sent was `app:ping`. The client *read*
  `/v1/wallet/balance` and never wrote to it.

  The interface, meanwhile, presented a complete betting experience. "🚀 Place bet"
  called `setInFlight("1.00")`, a local React string. "💰 Cash out ₹18.50" called
  `setInFlight(null)` and painted `"₹18.50"` onto the canvas, where the amount was
  computed as `Number(amount) * (elapsedRef.current + 1)` — a floating-point
  calculation to display **money**, which the project's own rules forbid ("decimal.js,
  never JS floats"). So the flagship screen showed a player a payout that was never
  earned, never computed by the server, and never paid by the wallet.

  The server side had been complete the entire time. `bet:place`, `bet:cashout` and
  `bet:cancel` were declared with correct payloads and acknowledgement shapes in the
  client's own socket layer, `newIdempotencyKey()` existed, `ownBetIds()` existed, and
  the realtime service already called `game.placeBet` / `cashoutBet` / `cancelBet` with
  idempotency keys and responsible-gambling enforcement. What was missing was one link:
  **`RealtimeProvider` opened the socket and exposed nothing**, so no component could
  emit.

  That is now the missing link, and deliberately a *betting API* rather than the raw
  socket — a screen should not hand-roll acknowledgements:

  * `useBetting()` returns `placeBet` / `cashout` / `cancel`, each a promise.
  * Every emit has an 8s timeout, and on timeout the answer is explicitly
    **"nothing was confirmed"** — never `ok`. A connected-but-wedged socket would
    otherwise leave the button spinning and the player assuming their stake was placed.
  * The stake is sent as the exact string typed, never through `Number(...)`.
  * A fresh idempotency key per attempt, so a double-tap or reconnect-retry cannot
    become two bets.
  * `betting.connected` disables the button outright, so the client never offers a bet
    it cannot place.
  * Every figure the player sees — accepted stake, payout, balance — now comes from
    the server. `bet:cashed_out` carries what the wallet actually paid and is displayed
    verbatim. Nothing in the screen multiplies an amount by a multiplier any more.

  Responsible-gambling refusals now say what happened rather than whatever generic text
  the transport produced: `SELF_EXCLUDED`, `COOLING_OFF`, `AGE_UNVERIFIED`,
  `DEPOSIT_LIMIT_*`, `LOSS_LIMIT_REACHED`, `SESSION_LIMIT_REACHED` and
  `INSUFFICIENT_FUNDS` each get a message, and the limit ones point at the Play
  Responsibly control. The server's own reason text is preferred wherever it exists,
  because the service is the authority on why a bet was refused and duplicating that
  wording in the client would be a second place for it to drift.

  **Proven non-vacuous**: restoring the fabricated `₹(amount × elapsed)` payout fails
  the test that asserts the cash-out button carries no monetary figure.

  **A note on the tests' own scope, because it is the line I have kept drawing.** PixiJS
  is stubbed in this suite — it needs a WebGL context jsdom does not provide, and it is
  not what is being tested. A stub is the right tool for a canvas renderer and the wrong
  tool for a wallet, so the wallet is asserted through the **real** acknowledgement
  contract rather than a fake result: what is tested is what the client sends, what it
  displays, and that it displays only what the server said.

  Three of my own errors, all caught by running rather than reading: `roundStarted` does
  not exist (only `roundSnapshot`); `feedReducer` lives in `realtime/feed-slice.ts` and
  is *not* re-exported from `store.ts`, so my test store silently had no `feed` slice;
  and my first "amount" query matched two inputs. The Pixi stub then needed `mount`,
  `onFrame`, `draw` and `tickEffects` — which is why the stub is declared as the shape
  the screen actually calls, rather than guessed at.
- **A bet over a real socket has never worked, and a double-tap took the player's
  money twice.** `tests/integration/crash-bet-socket.test.ts` drives the whole chain
  with a real client and asserts on stored money.

  Last round wired the crash screen to the socket. A wiring fix is only as good as the
  proof the wire carries anything, so this suite runs the production path end to end:

    socket.io-client → realtime → game → wallet → Postgres NUMERIC(20,8) + Redis

  Every layer is real and in production form. The assertions read
  `wallets.balance` back out of Postgres, because a passing acknowledgement proves
  the plumbing and only the database proves the money moved. It found three defects.

  1. **The realtime client and the game service disagreed on the response envelope, so
     every bet was read as a refusal.** The game returns `{ data: { bet: { id }, balance } }`;
     `HttpGameClient` read `data.betId`, a field the game has never returned. So a
     **200 with the money already debited** fell through to the failure branch, and the
     player was told their bet was refused while the wallet had taken the stake. Each
     side was individually reasonable and both were tested, which is exactly the
     conversation-breakage this suite exists to catch.

  2. **A double-tap debited the wallet twice.** `/internal/bets/place` checks for an
     existing bet, then debits, then inserts — a check-then-act with money in the
     middle. Two requests with the same idempotency key both saw "no existing bet" and
     both debited, because the wallet key was `bet:${betId}` with a **fresh uuid** each
     time, so the wallet's own idempotency could not dedupe them. Only then did the
     unique constraint fire and turn the whole thing into a 500.
     **Proven non-vacuous**: reverting just that key derivation drops a double-tap from
     `ledger holds 90.00000000` to **`ledger holds 80.00000000`** — the money gone
     twice. The key is now a uuid derived *deterministically* from the client's key, so
     two requests produce the same wallet key and the loser is deduped. It has to stay
     uuid-shaped as well, because the wallet client derives `referenceId` from the part
     after the colon and that column is a uuid — passing the raw client key through
     produced `VALIDATION_ERROR` on every bet, which is how this surfaced rather than
     being reasoned out. A losing insert now replays the twin's bet instead of 500ing,
     because telling a player their bet failed when it succeeded is its own lie.

  3. **`ota.activate()` was three untransacted statements, and the test I wrote for it
     two rounds ago was asserting something untrue.** "Only one active bundle per
     native-version range" is a real invariant with a partial unique index enforcing
     it, but retire-then-promote let two concurrent activations both pass the retire
     step, and the index rejected the loser with a raw constraint violation. My test
     asserted that concurrent activations resolve cleanly; it passed twice by
     scheduling luck and failed on this run. That is the definition of a test asserting
     something the code does not guarantee — the same mistake as a green gate that
     verifies nothing, committed by me. The range's rows are now locked `FOR UPDATE`
     inside a transaction, so the second caller observes the first one's result.

  Also proven over the real socket: a cash out pays into the stored balance at exactly
  held-stake + the server's payout, and a bet larger than the balance is refused with a
  code the client can act on **and takes nothing** — the half that matters, because a
  player must not lose money on a refusal they can see.

Gate: 753 TS tests, 28 landing, 98 detection, **139 integration** (was 134), 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, six artefact-level checks green.
- **The slot bet debited the player and then returned a 500 — it has never once
  worked.** `tests/integration/instant-bet.test.ts`, and a gate so no money route goes
  unexecuted again.

  Last round proved the socket path and found three defects in it. The obvious next
  question was the one I should have asked first: **which money-moving routes has any
  test actually executed?** Ten routes move money across the platform. Eight had been
  driven. Two had never been run at all — and the slot bet turned out to be one of the
  broken ones.

  `POST /v1/games/instant/:code/bets` recorded the bet against
  `repo.getLatestRoundNumber(game.id)` — a round **number** — into `bets.round_id`,
  which is a **uuid** with a foreign key to `game_rounds(id)`. So every slot spin
  debited the player's stake, failed its insert with a uuid syntax error, and returned
  a 500 with the shared handler's opaque `"internal error"`.

  **The player's money left the wallet and nothing was delivered.** The first probe
  showed it plainly: a 500 with the balance already down from 1000 to 990.

  Nothing caught it because `getLatestRoundNumber` is annotated `Promise<string>` and
  returns a bigint rendered as text, so **the type checker had nothing to object to** —
  a round number and a round id are interchangeable at the call site and are not
  interchangeable in the column. The method is now `getLatestRoundId`, named for what
  it returns, and the route resolves it **before** the debit rather than after, because
  a bet that cannot be recorded must not be able to take the money first.
  **Proven non-vacuous**: putting the round number back reproduces the 500 with the
  money already debited.

  The suite also pins what the engine owes the player: stake and payout combine to the
  cent against the stored balance, the bet lands in Postgres with a settled status
  rather than only being answered, a retried spin is one stake, an over-balance spin
  takes nothing, and a timed game on the instant route is refused rather than fudged.
  The payout is deliberately not asserted to a fixed number — it comes from the
  engine's outcome, and pinning it here would assert the engine's constants rather than
  the money path.

  ### `scripts/money-route-check.sh`

  The gate exists because **a route nobody executes cannot be found broken**, and
  "it is unit tested" says nothing about whether two sides of an HTTP conversation
  agree. All three of last round's defects lived in exactly that gap.

  Two things about it are worth recording, because both are ways a coverage gate
  manufactures work instead of finding it:

  * **It first reported that *nothing* was covered.** `grep -q` against a `printf` pipe
    exits on the first match and closes the pipe, so under `set -o pipefail` the
    pipeline returned **141 (SIGPIPE)** and every route looked unexercised. Ten false
    negatives from a gate meant to find false negatives. It greps a file now.
  * **It then reported that everything *was* covered**, including the two routes that
    genuinely are not, because it matches on a route's final path segment and the word
    "claim" occurs in the corpus for unrelated reasons — a `createClaim` method and a
    `rakeback_claims` table.

  So `/v1/vip/rakeback/claim` and `/v1/referral/claim` are **left out of the list**
  rather than counted as covered, with the reason in the script. A gate that cries wolf
  gets switched off, which is worse than not having one.

  ### Known gaps, recorded rather than papered over

  * **`POST /v1/referral/claim` has never been executed.** It pays real money.
  * **`PUT /v1/vip/rakeback/claim` has never been executed.** It pays real money.
    The repository method underneath it *is* covered — the unique idempotency key and
    its 8-way concurrent-claim test both pass — but the route, its request schema and
    its wallet credit are not.
  * Both bet routes **debit before they persist**. Any failure between the debit and
    the insert loses the stake. That ordering is unchanged by this round: it is now at
    least *detectable* (the instant route refuses before the debit when no round
    exists), but making it safe in general means claiming the bet before touching the
    wallet, which is a schema change and a deliberate decision rather than a patch.
  * **`apps/admin` does not exist**, though the documented monorepo layout lists a
    React admin dashboard, and `admin-risk`'s audit and RBAC work therefore has no UI.

Gate: 753 TS tests, 28 landing, 98 detection, **144 integration** (was 139), 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, seven artefact-level checks green.
- **A rakeback claim told the player they had been paid, wiped their accrual, and
  sent no money.** `tests/integration/vip-rakeback-claim.test.ts` drives it end to end.

  Last round I listed `/v1/vip/rakeback/claim` as a money route no test had ever
  executed, and left it out of `money-route-check.sh` rather than let the gate claim
  it was covered. This is that gap closed.

  The layer beneath was well tested — the unique idempotency key, an 8-way concurrent
  claim test — which is precisely what made the gap easy to miss. What was untested was
  the layer that pays.

  The wallet key was derived from the **accrued balance**:
  `rakeback:${userId}:${progress.rakebackAccrued}`. That makes a *retry* of one claim
  safe, and it silently breaks the *next* claim: a player who claims 5.00, accrues
  another 5.00 and claims again presents a key the wallet has already seen. The wallet
  replays — correctly, that is what idempotency means — and moves no money. The route
  then cleared the accrual regardless and answered **200**.

  The test states the failure in the terms a player would experience it:

    second claim returned 200 and told the player they were paid 5.00000000,
    but the balance is unchanged at 5.00000000

  Money gone, accrual wiped, success reported, and because the wallet had "already"
  paid that key **no retry could ever recover it**. Worst combination available: silent
  loss with a confirmation.

  The fix rests on the claim row rather than on the balance. Each real claim now takes
  a key from a **per-claim sequence** (`countClaims`), so a new claim is always
  distinct while a retry before the row exists still computes the same one. The row is
  written **first**, so a concurrent twin is detected before any money moves, and a
  loser gets a 409 rather than a false success. And the accrual is cleared **only after
  the credit has actually succeeded**, so a wallet outage leaves the rakeback claimable
  instead of turning it into accrual-shaped dust.
  **Proven non-vacuous**: putting the accrued-balance key back fails the test.

  `/v1/vip/rakeback/claim` moves into `money-route-check.sh`'s list, which now covers
  nine money routes. The exclusions are meant to shrink rather than accumulate.

  ### Still open

  * **`POST /v1/referral/claim` remains unexercised.** It pays commission out of a
    player's earnings, so the stakes are the same as the bug just fixed, and it is the
    last known money route with no end-to-end coverage.
  * **Both bet routes still debit before they persist**, so a failure between the two
    loses the stake. Making that safe means claiming the bet before touching the wallet:
    a schema change and a deliberate decision, not a patch.
  * **`apps/admin` does not exist**, though the documented layout lists it, so all the
    `admin-risk` audit and RBAC work has no UI.

Gate: 753 TS tests, 28 landing, 98 detection, **147 integration** (was 144), 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, seven artefact-level checks green.
- **The referral claim summed money in floating point, and past two commissions it
  could not be claimed at all.** `tests/integration/referral-claim.test.ts`.

  `POST /v1/referral/claim` was the last money-moving route in the platform with no
  end-to-end coverage — the single entry `money-route-check.sh` refused to count,
  because "claim" appears in the corpus for unrelated reasons and listing it would
  have been a false positive.

  Uncovered is not the same as broken, so the point of driving it was to find out which
  it was. **Both defects were there.**

  **1. A payout blocked by an identifier.** The claim's wallet idempotency key embedded
  every commission id, so it grew by 37 characters each time:

    1 commission  -> 88 characters   accepted
    2 commissions -> 125             accepted, by luck
    3 commissions -> 162             rejected

  The wallet's schema caps a key at 128 characters. So a player who had earned **three
  or more** uncredited commissions could not claim *anything*: the wallet rejected the
  payload as invalid, the route answered 502 "wallet rejected the credit", the
  commissions stayed uncredited, and every retry failed identically forever. Nothing
  anywhere explained why a player who had earned commission could not be paid — a
  payout blocked by an identifier, for exactly the players who had earned most.

  The key now hashes the sorted id set: stable for a retry of the same claim, distinct
  for a different one, and fixed length.
  **Proven non-vacuous**: restoring the concatenation fails two tests with 502s.

  **2. Money added up in JavaScript floats.** The route asked Postgres for an exact
  `sum(amount)` over `numeric(20,8)` — then ignored it and re-added the same amounts as
  floats to decide what to pay:

      const total = mine.reduce((acc, r) => acc + Number(r.amount), 0);

  In a project whose own rule is "Money: decimal.js, never JS floats", and while the
  exact answer sat one line above, unused. Three commissions of `99999999.99999999`,
  `88888888.88888889` and `77777777.77777778` sum to `266666666.66666666`; the float
  path produced `266666666.66666670` — **four units in the last decimal place, paid out
  as money.** It is now summed with `Decimal`, and the exact SQL total is no longer
  discarded.
  **Proven non-vacuous**: restoring the float sum fails with
  `expected '266666666.66666670' to be '266666666.66666666'`.

  Also pinned: the exact commission is paid, paid commissions are marked so they cannot
  be claimed twice, a retried claim pays once, an empty claim is refused rather than
  paying zero, and **a caller only ever receives their own commission** — the last of
  these matters because the route reads all uncredited rows and filters in application
  code, which is exactly where a filtering mistake becomes someone else's payout.

  `money-route-check.sh` now covers **ten routes, and its exclusion list is empty** —
  every money-moving route in the platform is driven end to end against real Postgres.

  ### Still open, unchanged

  * **Both bet routes debit before they persist**, so a failure between the two loses
    the stake. Fixing it means claiming the bet before touching the wallet: a schema
    change and a deliberate decision rather than a patch.
  * **`apps/admin` does not exist**, though the documented layout lists it, so the
    `admin-risk` audit and RBAC work has no UI.
  * Age/KYC verification, sports odds licensing, and an independent pen test all need
    someone other than this codebase.

Gate: 753 TS tests, 28 landing, 98 detection, **154 integration** (was 147), 57 OpenAPI
contracts; lint 0, typecheck 0, build clean, seven artefact-level checks green.

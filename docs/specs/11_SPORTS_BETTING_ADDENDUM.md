# Sports Betting Addendum (DRAFT — not authorized for build)

> **Status:** Planning draft, 2026-11-05. This document describes how a
> sports book *would* sit on the existing crash platform. It is **not** a
> build authorization. Per `AGENTS.md`, implement only what the specs
> describe; this addendum becomes a spec only when the three decisions in
> `docs/DECISIONS.md` (Sports-betting proposal) are recorded and every
> human-gated item in `docs/TODO_HUMAN.md` it depends on is closed.
>
> The existing platform remains crash-only (`services/game`, code `crash`;
> README Known Limitations: "The game catalogue is a single crash game").

## 0. What this addendum assumes

- The wallet remains the **sole** writer of balances (AGENTS.md). Sports
  debits/credits go through the existing `/internal/wallet/debit|credit`
  endpoints with idempotency keys, exactly as crash bets do today.
- Auth, gateway (JWT + rate limit + responsible-gaming check), and the
  `responsible-gaming` service (fail-closed at the gateway) are reused
  unchanged. A sports bet is a `play` action at the gateway.
- Money is canonical 8dp strings (`decimal.js`, `NUMERIC(20,8)`), never
  floats. Odds are stored as decimal `NUMERIC(10,2)` (two decimals) and
  parsed as strings; combined odds for accumulators are computed with
  `decimal.js` and floored to 2dp to match the crash-point convention
  (`DECISIONS.md` Game Service: "2dp floored").

## 1. Service topology (proposed)

A sports book is a **new service**, not a mode inside `services/game`.
ROADMAP §1 recommends a `GameEngine` interface with crash as the first
implementation and a deterministic second game (simple slot) before sports;
the sports book still does not fit that interface (see §4), so it lives
beside it.

| Service | Port | Responsibility |
|---|---|---|
| `sports` (new) | 3013 | Fixtures, markets, odds ingestion from provider feed, bet placement/acceptance, leg settlement, void/postponed handling, exposure by selection |
| `sports-feed` / provider adapter (inside `sports`) | — | Normalize provider odds/results into internal events; reconcile provider sequence numbers; detect stale feed (no update in N seconds → suspend affected markets) |

Unchanged: `api-gateway` (new `/v1/sports` route), `auth`, `wallet`,
`realtime` (new rooms/events), `history`, `payment`, `vip`, `referral`,
`ota`, `admin-risk`, `responsible-gaming`.

Why a separate service: crash settlement is per-round provably-fair;
sports settlement is per-event, feed-driven, multi-leg. Putting both in
`services/game` would couple two uncorrelated lifecycles and break the
"one game code" assumption that `history`, `vip`, and `referral` already
bake in (they consume `bet.placed` / `bet.settled` with a `game` column —
the column exists, the multi-leg semantics do not).

## 2. Data model (proposed; requires Decision 3 to finalize)

All tables in the `sports` schema; UUID PKs; `TIMESTAMPTZ` UTC; money
`NUMERIC(20,8)`; `created_at TIMESTAMPTZ DEFAULT now()` on every table
(per `02_API.md` conventions). Cross-service refs are plain UUIDs, no FKs.

```sql
sports (
  id SERIAL PK,               -- integer: matches games.id style in 03_DATABASE
  code VARCHAR UNIQUE,        -- 'soccer', 'tennis', ... (provider taxonomy)
  name VARCHAR,
  enabled BOOLEAN
)

leagues (
  id UUID PK, sport_id INT FK -> sports.id,
  provider_league_id VARCHAR UNIQUE,  -- provider's id; redistribution terms
  name VARCHAR, country VARCHAR NULL
)

events (
  id UUID PK, league_id UUID FK -> leagues.id,
  provider_event_id VARCHAR UNIQUE,
  home_team VARCHAR, away_team VARCHAR NULL,  -- null for outrights
  starts_at TIMESTAMPTZ,
  status VARCHAR,  -- scheduled|live|postponed|abandoned|settled|voided
  home_score INT NULL, away_score INT NULL,
  settlement_source VARCHAR NULL,  -- provider id that settled this event
  settled_at TIMESTAMPTZ NULL
)
INDEX events(league_id, starts_at) WHERE status IN ('scheduled','live')

markets (
  id UUID PK, event_id UUID FK -> events.id,
  provider_market_id VARCHAR UNIQUE,
  type VARCHAR,  -- moneyline|spread|total|btts|... (provider taxonomy)
  status VARCHAR, -- open|suspended|closed|settled|voided
  UNIQUE (event_id, type)
)

selections (
  id UUID PK, market_id UUID FK -> markets.id,
  provider_selection_id VARCHAR UNIQUE,
  label VARCHAR,            -- 'Home', 'Over 2.5', 'Yes', ...
  odds NUMERIC(10,2),       -- current decimal odds
  odds_version BIGINT,      -- provider sequence; rejects stale writes
  status VARCHAR            -- active|suspended|won|lost|pushed|voided
)

sports_bets (
  id UUID PK,
  user_id UUID,
  bet_type VARCHAR,  -- single|accumulator|system|teaser|future
  stake NUMERIC(20,8),
  combined_odds NUMERIC(10,2),
  potential_payout NUMERIC(20,8),   -- stake * combined_odds, computed once
  status VARCHAR,  -- placed|accepted|won|lost|void|pushed|cashed_out?
  idempotency_key VARCHAR UNIQUE,
  placed_at TIMESTAMPTZ, settled_at TIMESTAMPTZ NULL
)
INDEX sports_bets(user_id, placed_at DESC)

sports_bet_legs (
  id UUID PK, bet_id UUID FK -> sports_bets.id,
  selection_id UUID FK -> selections.id,
  odds NUMERIC(10,2),        -- price taken at acceptance (immutable)
  status VARCHAR,            -- pending|won|lost|pushed|voided
  UNIQUE (bet_id, selection_id)
)

sport_bet_audit (             -- legs are never updated in place silently
  id UUID PK, bet_id UUID FK -> sports_bets.id,
  from_status VARCHAR, to_status VARCHAR, reason VARCHAR,
  settled_by VARCHAR,        -- 'provider:<id>' | 'operator:<admin_id>'
  created_at TIMESTAMPTZ
)
```

System bets (e.g. 2/3, 3/4) and teasers (price transform with a spread,
per published rules) are **out of v1 scope** until Decision 3 names them:
they need their own payout math and their own audit rows. Singles +
accumulators + futures (outright = one selection on a multi-team
`event`) fit the schema above.

## 3. Odds feed and settlement (the part that is actually hard)

**Feed.** One adapter per provider behind a single normalization
interface (mirrors the payment adapter pattern in `05_SERVICE_LOGIC.md`):

```
getFixtures(), getMarkets(eventId), subscribeOdds(), getResults(),
getSettlement(eventId) -> { home, away, voided?, postponed? }
```

Rules the **operator must publish** before build (human-gated, in
`TODO_HUMAN.md`, not engineer-invented):

- Odds format and rounding at acceptance; whether a price move between
  slip display and acceptance rejects, re-prices, or accepts at the old
  price ("bet taken" rules).
- Stale-odds threshold: if the feed is silent for N seconds, affected
  markets auto-suspend. N is a business decision.
- Suspended markets: injury/news triggers, or operator-initiated from
  `admin-risk`. Suspended selections reject new bets with a specific error.

**Settlement.** On a final result from the provider:

1. For each leg: compare result to selection → `won | lost | pushed | voided`.
2. `pushed` legs return their stake contribution; `voided` legs (event
   abandoned/voided) are removed and the combined odds recomputed;
   if **all** legs void, the whole bet is `void` and the stake is refunded.
3. If any leg `lost` → bet `lost`, no payout. If all legs `won` or
   `pushed/voided` → payout = `stake × combined_odds` (recomputed if
   legs were voided).
4. Every transition writes `sport_bet_audit` with `settled_by` naming
   the provider event id. Payout goes through Wallet
   `/internal/wallet/credit` with idempotency key `payout:<betId>`
   (same pattern as crash `cashout:{betId}`).

Postponed events park bets (`status = placed`, `event.status = postponed`)
until rescheduled or voided at the published deadline. No cash-out in v1
unless Decision 3 adds it: crash cash-out computes from a live multiplier;
sports cash-out requires a priced quote from the provider/exposure model
and is a separate liability surface.

## 4. Events and real-time (proposed extensions to `04_REALTIME_EVENTS.md`)

Internal (Redis Streams, one consumer group per service, idempotent,
DLQ after 5 retries — unchanged rules):

| Event | Publisher | Payload |
|---|---|---|
| `odds.updated` | sports | `{ selectionId, marketId, eventId, odds, oddsVersion }` |
| `market.suspended` / `market.reopened` | sports | `{ marketId, eventId, reason }` |
| `event.started` / `event.settled` / `event.voided` | sports | `{ eventId, homeScore, awayScore }` |
| `sportsbet.placed` / `sportsbet.accepted` / `sportsbet.settled` | sports | `{ betId, userId, stake, combinedOdds, status, payout }` |

Consumers: `history` (bet ledger), `vip` (wager), `referral`
(commission), `admin-risk` (abnormal win), `realtime` (feed). All treat
the payload like `bet.placed`/`bet.settled` today.

WebSocket (Socket.io, rooms `sports:{eventId}` + `user:{userId}`):

- Client → server: `sportsbet:place` (with ack, idempotency key),
  `sports:watch` / `sports:unwatch`.
- Server → client: `odds:update` (throttled/batched like the crash feed,
  200–500ms), `market:suspended`, `sportsbet:accepted` /
  `sportsbet:rejected` / `sportsbet:settled`, `sports:snapshot` on join.

The crash `round.tick` transport rule (Pub/Sub, not Streams, for high
frequency) applies to live odds deltas; settlement events go on Streams.

## 5. API (proposed extensions to `02_API.md`)

Gateway: new prefix `/v1/sports` → `sports` service. Errors reuse the
existing codes; three new codes are required and must be added to the
shared error table when the service is built:

| HTTP | Code | When |
|---|---|---|
| 422 | MARKET_SUSPENDED | Selection/market suspended |
| 422 | ODDS_CHANGED | Taken price moved beyond tolerance |
| 422 | EVENT_POSTPONED | Event postponed; bet parked per published rules |

Public:

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/v1/sports` | Enabled sports |
| GET | `/v1/sports/:sport/events?from=&to=` | Scheduled + live events (paginated, cursor) |
| GET | `/v1/sports/events/:id` | Event + markets + selections with odds |
| POST | `/v1/sports/bets` | Place bet (legs with client-seen odds + idempotencyKey) |
| GET | `/v1/sports/bets` | My bets (paginated, filters: status, type) |
| GET | `/v1/sports/bets/:id` | Bet detail incl. legs and audit trail |

Internal (service token): `POST /internal/sports/bets/accept`,
`POST /internal/sports/bets/:id/settle` (called by the settlement worker,
not the client), `GET /internal/sports/stats/live` (open exposure for
`admin-risk`). Clients never settle their own bets.

## 6. Frontend (proposed; `apps/web` today is crash-only)

`apps/web/src/features/` today: `auth, crash, fairness, lobby, referral,
responsible-gaming, settings, wallet`. A sports feature adds:

- **Home**: reuses the existing shell (top bar + bottom nav in `06_FRONTEND.md`).
  Current Home shows the games grid + live-wins ticker. Sports adds
  "Live Now" / "Upcoming" sections reading `/v1/sports` + events. No new
  shell; two new sections.
- **Sports menu**: sport tabs → leagues → events → market grid (odds
  buttons reference `selectionId` + `oddsVersion`). Odds update in place
  via `odds:update`; a selection whose price moved while in the slip
  shows the new price and the slip re-confirms before placement
  (never silently accepts at a moved price).
- **Bet slip**: dynamic list (add/remove/reorder), stake input,
  combined odds, potential payout, single vs accumulator type switch.
  Placement goes through the ack pattern (no optimistic money: show the
  result only after `sportsbet:accepted`). This is the correct analogue
  of the crash bet panel, not a copy of it.
- **Account dashboard**: existing wallet/transactions + history screens
  already cover balance, transactions, and history; sports bets appear in
  the same history ledger (filtered by `game = 'sports'`) rather than a
  new screen.
- **Push notifications / live streaming**: the WebSocket path already
  exists; sports uses additional rooms/events on it. Native push (FCM)
  is a new human-gated item (credentials, store consent) — see
  `TODO_HUMAN.md`. In-app real-time does not need it.

## 7. Exposure and admin (proposed)

`admin-risk` today computes crash liability from
`round:{id}:exposure`. For sports, `sports` maintains per-selection
exposure in Redis (`spexp:{selectionId}` = open stake on that selection)
and `admin-risk` reads it the same way: potential liability at current
odds, live. Abnormal-win detection (`admin-risk` rule on `bet.settled`)
consumes `sportsbet.settled` identically. Every operator action
(suspend market, void event, manual settle) writes the hash-chained
audit log via the existing `admin.audit_logs` path.

## 8. Testing (extends `08_TESTING.md`)

- Unit: leg settlement (won/lost/pushed/void/all-void → refund),
  accumulator recomputation on voided leg, system-bet math if in scope,
  odds-version staleness, stale-feed suspension.
- Integration: provider mock → fixture → odds → bet → result →
  settlement → wallet credit → history row → VIP/referral consumption.
  Idempotency: same `idempotencyKey` twice credits once.
- E2E (Playwright): sports menu → odds grid → slip → place →
  odds move → rejected/accepted per published rule → settle → history.
- Load: odds-update fan-out to watchers (reuse the realtime k6 harness:
  5,000 concurrent sockets, <200ms) with a sports room added.

## 9. Hard prerequisites (human-gated; see `TODO_HUMAN.md`)

1. Gaming licence for real-money; jurisdiction list; player-funds
   segregation policy; KYC/AML provider; independent RNG/odds
   certification; tax/accounting treatment (README Licensing §).
2. Odds/results data licence with the provider: fixture + odds + result
   redistribution, latency tier, low-margin/stale-odds handling,
   termination rights.
3. The three decisions in `docs/DECISIONS.md` recorded (crash-only vs
   book; real-money vs free-play; v1 sports/bet types/provider).
4. Published rules of engagement: odds/rounding, stale-price rule,
   postponement/void deadlines, cash-out (if any), max stake/payout
   per selection and per user, geofencing.
5. Store distribution decision (direct APK vs free-play only) — real-money
   sports betting is prohibited by Apple and restricted by Google Play
   (README Store distribution §).

Until 1–4 are closed, this addendum authorizes no code.

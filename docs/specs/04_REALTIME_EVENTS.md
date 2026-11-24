# Real-Time & Events

Part of the OpenCode build docs. Read [`00_shared_contracts.md`](00_shared_contracts.md) and [`../00_MASTER_INSTRUCTIONS.md`](../00_MASTER_INSTRUCTIONS.md) first. The WebSocket protocol between app and server, and the internal event bus between services.

# Part 1 — WebSocket (App ↔ Realtime Gateway)

### Connection

- `wss://<host>/ws?token=<JWT>` — validate JWT on handshake, bind socket to `userId`
- Socket.io with Redis adapter for horizontal scaling
- Rooms: `game:crash` (all players), `user:{userId}` (private)
- Heartbeat/ping every 25s; disconnect stale sockets

### Client → Server Events

| Event | Payload | Action |
|---|---|---|
| `bet:place` | `{ roundId, amount, autoCashout?, idempotencyKey }` | Forward to Game `/internal/bets/place` |
| `bet:cashout` | `{ betId }` | Forward to Game `/internal/bets/:id/cashout` |
| `bet:cancel` | `{ betId }` | Forward to Game `/internal/bets/:id/cancel` |

### Server → Client Events

| Event | Room | Payload | Source |
|---|---|---|---|
| `round:waiting` | game:crash | `{ roundId, serverSeedHash, startsAt }` | `round.waiting` |
| `round:start` | game:crash | `{ roundId, startedAt }` | `round.started` |
| `round:tick` | game:crash | `{ roundId, multiplier, elapsedMs }` | `round.tick` |
| `round:crash` | game:crash | `{ roundId, crashPoint }` | `round.crashed` |
| `bet:accepted` | user | `{ betId, amount, balance }` | Game response |
| `bet:rejected` | user | `{ reason }` | Game response |
| `bet:cashed_out` | user | `{ betId, multiplier, payout, balance }` | Game response |
| `wallet:update` | user | `{ balance }` | `wallet.updated` |
| `feed:all_bets` | game:crash | `{ username, amount, multiplier?, payout? }` | `bet.placed` / `bet.settled` |
| `feed:live_wins` | game:crash | `{ username, game, payout, multiplier }` | `bet.settled` where payout > 0 |

# Part 2 — Internal Event Bus (Service ↔ Service)

| Event | Publisher | Payload |
|---|---|---|
| `user.registered` | Auth | `{ userId, referralCode?, deviceId }` |
| `user.login` | Auth | `{ userId, deviceId, ip }` |
| `round.waiting` | Game | `{ roundId, game, serverSeedHash, startsAt }` |
| `round.started` | Game | `{ roundId, startedAt }` |
| `round.tick` | Game | `{ roundId, multiplier, elapsedMs }` |
| `round.crashed` | Game | `{ roundId, crashPoint }` |
| `bet.placed` | Game | `{ betId, userId, roundId, game, amount }` |
| `bet.settled` | Game | `{ betId, userId, roundId, game, amount, multiplier, payout, status }` |
| `wallet.updated` | Wallet | `{ userId, balance, direction?, amount?, reason?, bonus? }` |
| `payment.confirmed` | Payment | `{ paymentId, userId, direction, amount, currency }` |
| `withdrawal.reviewed` | Admin | `{ paymentId, decision, adminId }` |
| `config.updated` | Admin | `{ key, value }` |

`wallet.updated.balance` is the withdrawable main balance and is always present.
`direction` (`credit` / `debit` / `update`), `amount`, `reason` and `bonus` are
optional. Only Wallet Service publishes it: a bonus credit reports the unchanged
main balance plus the new `bonus` balance, and other services must not publish
this event for tier or profile changes.

## Producers & Consumers by Service

### Auth Service — Events Published

`user.registered`, `user.login`

### Wallet Service — Events

- Consumes: `user.registered`
- Publishes: `wallet.updated`

### Game Service (Crash Engine + Provably Fair) — Events

- Publishes: `round.waiting`, `round.started`, `round.tick`, `round.crashed`, `bet.placed`, `bet.settled`
- Consumes: `config.updated`

### Realtime Gateway (WebSocket + Live Activity Ticker) — Events Consumed

`round.*`, `bet.placed`, `bet.settled`, `wallet.updated`

### History Service (Game History & Bet Ledger) — Events Consumed

`bet.placed`, `bet.settled`

### Payment Service (Financial Integration Modules) — Events

- Publishes: `payment.confirmed`
- Consumes: `withdrawal.reviewed`, `config.updated`

### VIP Club & Loyalty Service — Events

- Consumes: `user.registered` (create progress row at base tier), `bet.settled`

### Refer & Earn Service — Events

- Consumes: `user.registered`, `bet.settled`, `config.updated` (depth, percentages)

### Operator Risk & Admin Dashboard Service — Events

- Consumes: `user.registered`, `user.login`, `bet.placed`, `bet.settled`, `payment.confirmed`
- Publishes: `withdrawal.reviewed`, `config.updated`

## Event Bus Rules

- Redis Streams with one consumer group per service
- Handlers are idempotent (dedupe by event id / business id)
- Failed events retried 5 times, then moved to `dlq:{event}`

# VIP rakeback claim: key-rotation double-pay (audit + fix plan)

## Confirmed defects

### V1 — ambiguous-retry double-pay (primary)

Trace, `services/vip/src/app.ts:141-203`:

1. `claimKey = rakeback:${userId}:${await repo.countClaims(userId)}`
2. `createClaim` inserts a row (UNIQUE on `wallet_idempotency_key`), returns row or null.
3. `deps.wallet.credit({…, idempotencyKey: claimKey})` — the VIP wallet client
   (`services/vip/src/index.ts:16-34`) does `fetch` and `catch { return false }`.
   So *network failure* and *real rejection* both surface as `false`.
4. On `false` → route returns 502. **Claim row stays, accrual NOT cleared.**
5. Retry: `countClaims` now returns a higher number → `claimKey` rotates →
   `createClaim` succeeds (new key, no conflict) → `wallet.credit` with the NEW key.

The wallet's replay protection (`services/wallet/src/ledger.ts:326-345`) keys on
`wallet_transactions.idempotency_key` and is solid — but it only fires when the
key is *identical*. Key rotation defeats it. If the first credit actually
committed (ambiguous network: wallet wrote the ledger, VIP's fetch timed out),
the retry credits a second time: **double pay**.

### V2 — staggered concurrent double-pay

The `ON CONFLICT (wallet_idempotency_key) DO NOTHING` twin-guard only catches
when two requests compute the *same* count-derived key. A staggered race — B's
`countClaims` runs after A's insert commits — yields a different key for B, so
both claims insert and both credit the same accrual.

## Fix design

### Schema (migration `003_rakeback_claim_status.cjs`)

- `ALTER TABLE rakeback_claims ADD COLUMN status varchar(16) NOT NULL DEFAULT 'credited'`.
  Existing rows default to `credited` — no worse than current behavior for the
  historical ambiguous case (an orphan whose key WAS credited becomes
  `credited`; a truly-rejected orphan becomes `credited` but its key was never
  in the ledger, so a subsequent fresh-key claim still credits correctly).
- Partial unique index `(user_id) WHERE status = 'pending'` → **at most one
  pending claim per user**, enforced by Postgres. Catches V2 at the storage
  layer (a second insert blocks on the uncommitted index entry, then violates).

### Repo (`services/vip/src/repo.ts`)

- `RakebackClaim.status: string`.
- `createClaim` inserts `status = 'pending'` (new claims start pending).
- New `findPendingClaim(userId): Promise<RakebackClaim | null>` — the user's
  single pending row, or null.
- New `markClaimCredited(id): Promise<void>` — `pending → credited`.
- New `subtractRakebackAccrued(userId, amount)` — atomic
  `SET rakeback_accrued = GREATEST(rakeback_accrued - $amount, 0)`.
  Replaces the route's `setRakebackAccrued(userId, "0")`, which zeroes the
  field and would wipe rakeback that accrued during the wallet round-trip.
  (`setRakebackAccrued` has no other caller — safe to remove.)

### Route (`services/vip/src/app.ts`)

```
1. progress = ensure(userId); accrued = Decimal(progress.rakebackAccrued)
2. pending = repo.findPendingClaim(userId)
3. if (pending) {                      // settle path — retry the SAME key
     ok = wallet.credit({amount: pending.amount, idempotencyKey: pending.walletIdempotencyKey, …})
     if (!ok) return 502               // still pending, will retry again
     markClaimCredited(pending.id)
     subtractRakebackAccrued(userId, pending.amount)   // floor 0
     addLoyaltyCoins(userId, pending.loyaltyCoins)
     return 200 {claimed: pending.amount, loyaltyCoins: pending.loyaltyCoins}
   }
4. if (accrued <= 0) return 422
5. coins = loyaltyFor(accrued, tier.loyaltyCoinRate)
   claimKey = rakeback:${userId}:${countClaims(userId)}
   claim = createClaim({amount: accrued, loyaltyCoins: coins, walletIdempotencyKey: claimKey})
   if (!claim) return 409              // V2: lost the one-pending race
6. ok = wallet.credit({amount: accrued, idempotencyKey: claimKey, …})
   if (!ok) return 502                 // stays pending
7. markClaimCredited(claim.id)
   subtractRakebackAccrued(userId, accrued)
   addLoyaltyCoins(userId, coins)
8. return 200 {claimed: accrued, loyaltyCoins: coins}
```

Settle path uses `pending.amount` and `pending.loyaltyCoins` (fixed at claim
time) — tier changes between attempts don't alter the settled payout.

### Fake (`services/vip/test/fake-repo.ts`)

Mirror: `status` on the claim shape, `createClaim` inserts pending,
`findPendingClaim`, `markClaimCredited`, `subtractRakebackAccrued` (floor 0),
`countClaims` counts all rows (monotonic keys).

## Tests (new, in `vip.test.ts`)

1. **ambiguous-retry double-pay** — wallet mock has `ambiguousNext()` mode
   (commits to an internal ledger keyed by idempotency key, then returns
   `false`, simulating "wallet wrote, response lost"). First claim → 502,
   ledger has key0, row pending, accrual intact. Second claim → settle path
   retries key0 → wallet replays (ledger already has it) → 200, accrual 0.
   Assert: two `credit` calls, same key0; ledger has exactly 1 entry.
   Mutation: remove settle path → second claim uses key1 → ledger has 2 → fail.
2. **one-pending-per-user invariant** — `createClaim` twice without
   `markClaimCredited` → second returns null. Mutation: drop the status/index
   from the fake → second succeeds → fail.
3. **settle-with-remainder** — seed pending amount=5, accrual grown to 7.
   Settle → 200 claimed=5, accrual=2 (subtraction, not zeroing).
4. **settle-fails-stays-pending** — wallet rejects (real `false`, no ledger
   commit) → 502, row still pending, accrual intact. Next attempt with wallet
   up → settles.
5. Existing tests (claim, 422, 503, idempotent-retry) must still pass — the
   idempotent-retry test's second claim now hits the 422 path (accrual 0,
   no pending) rather than the old count-rotation path; same assertion
   (one credit, one claim row).

## Out of scope / notes

- Historical ambiguous orphans (pre-migration) are unfixable — no signal
  distinguishes "committed, response lost" from "rejected." Migration marks
  them `credited`; the next fresh-key claim is correct in both cases
  (rejected → fresh credit is the first payment; committed → the fresh key is
  a new key so it credits again — same exposure as today, not worse).
- Response for the settle path returns the settled claim's amount/coins (what
  was actually paid), not the current accrued.

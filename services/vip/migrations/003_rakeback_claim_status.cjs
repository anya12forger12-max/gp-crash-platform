// 03_DATABASE.md — rakeback claims become a two-phase (pending → credited) flow.
//
// Two double-pay defects in the claim route are closed at the storage layer:
//
//  1. Ambiguous retry (V1): a claim that got a 502 from the wallet left its row
//     in place with the accrual uncleared. The retry's count-derived idempotency
//     key rotated (countClaims had increased), so the wallet saw a *new* key and
//     credited again — its replay protection, which keys on an identical key,
//     never fired. A pending status means the retry re-uses the *same* row's key.
//  2. Staggered concurrent claim (V2): two requests racing on the same accrual
//     could compute different count-derived keys (B's count read ran after A's
//     insert committed), so the UNIQUE(wallet_idempotency_key) twin-guard did
//     not catch them and both credited. The partial unique index below makes the
//     one-pending-per-user invariant a database constraint rather than a
//     check-then-insert.
//
// Existing rows default to 'credited': we cannot distinguish an ambiguous
// orphan that was actually paid from one that was not, and marking them pending
// would re-credit historical claims. Defaulting to credited is no worse than
// the previous behaviour (the row existed and the key was potentially spent).
const up = (pgm) => {
  pgm.addColumn(
    "rakeback_claims",
    {
      status: { type: "varchar(16)", notNull: true, default: "credited" },
    },
    { ifNotExists: true },
  );

  // At most one pending claim per user. A second insert while one is pending
  // violates this index; the route treats the resulting null as a 409 so the
  // client retries and settles the existing row instead of racing it.
  pgm.createIndex(
    "rakeback_claims",
    "user_id",
    {
      name: "rakeback_claims_one_pending_idx",
      unique: true,
      where: "status = 'pending'",
    },
  );
};

const down = (pgm) => {
  pgm.dropIndex("rakeback_claims", "rakeback_claims_one_pending_idx", { ifExists: true });
  pgm.dropColumn("rakeback_claims", "status", { ifExists: true });
};

module.exports = { up, down };

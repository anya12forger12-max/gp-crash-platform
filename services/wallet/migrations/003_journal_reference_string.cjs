// Widen journal_entries.reference_id from uuid to varchar.
//
// The column was modelled as a uuid, on the assumption that every journal entry
// is caused by some entity with a uuid primary key. That assumption is false,
// and the integration suite found it by making a real reward claim:
//
//   invalid input syntax for type uuid: "claim-1a2b3c-c"
//
// The callers that reference a journal entry do not share a uuid id space. A
// reward claim is a derivation of (user, reward, period); a tournament prize is
// a derivation of (tournament, player); an operator adjustment is a reason
// string. Forcing those into a uuid column would mean either rejecting them or
// inventing a uuid for each, and the second is worse: it would replace a
// meaningful, stable, human-debuggable reference with a synthetic id that means
// nothing and has to be looked up elsewhere.
//
// A reference is an identifier for a *cause*, not for a row, so it is a string.
// varchar(120) covers the current derivations with room to spare, and it is
// still a bounded, indexable column.
//
// This was a live defect rather than a latent one: every monetary reward claim
// and every tournament prize payout would have failed with a 502 on first use,
// because the reference could never parse as a uuid.
const up = (pgm) => {
  pgm.alterColumn("journal_entries", "reference_id", {
    type: "varchar(120)",
    using: "reference_id::text",
    notNull: true,
  });
};

const down = (pgm) => {
  // Not reversible: existing references are opaque strings that do not parse as
  // uuids, so a down migration could not restore the column without destroying
  // the ledger. Failing loudly here is preferable to a lossy one.
  throw new Error("003_reference_string is not reversible: stored references are opaque strings");
};

module.exports = { up, down };

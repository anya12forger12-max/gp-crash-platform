// Right-to-erasure: the ledger is retained for audit/compliance, but a closed
// wallet must reject every further movement. Ledger rows are never deleted.
const up = (pgm) => {
  pgm.addColumn("wallets", {
    closed_at: { type: "timestamptz" },
  });
};

const down = (pgm) => {
  pgm.removeColumn("wallets", "closed_at");
};

module.exports = { up, down };

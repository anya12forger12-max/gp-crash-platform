// bet.settled is delivered at least once. Accruing wagered volume and rakeback
// twice made rakeback claimable on money the player never won. The envelope id
// is claimed in the same transaction as the accrual, so neither a crash between
// two separate writes nor a redelivery can pay twice or lose the event.
const up = (pgm) => {
  pgm.createTable(
    "processed_bet_events",
    {
      event_id: { type: "varchar(64)", primaryKey: true },
      processed_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
};

const down = (pgm) => {
  pgm.dropTable("processed_bet_events", { ifExists: true });
};

module.exports = { up, down };

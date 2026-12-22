// The event bus is at-least-once: the same envelope is redelivered after an
// acknowledgement failure. Player progress is an incrementing counter, so a
// redelivery used to advance milestones twice and unlock monetary rewards on
// inflated progress. The dedupe row and the progress update commit together.
const up = (pgm) => {
  pgm.createTable(
    "processed_bet_events",
    {
      // envelope ids are ULIDs (26 chars); the column leaves room for future ids.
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

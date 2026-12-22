// The durable event bus is at-least-once: a handler can commit and then fail
// to XACK, so the same `bet.settled` envelope is delivered again. Tournament
// winnings are additive, so replaying one would pay prize money against a
// stake that was only won once. Claim each envelope id in the same database
// transaction as the standings update, making the effect exactly-once.
const up = (pgm) => {
  pgm.createTable(
    "processed_bet_events",
    {
      event_id: { type: "text", primaryKey: true },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
};

module.exports = { up };

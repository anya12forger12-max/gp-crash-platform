// Dual-control approval for large withdrawals.
// Adds first_approver_id and second_approver_id to payments.
const up = (pgm) => {
  pgm.addColumn("payments", {
    first_approver_id: { type: "uuid" },
    second_approver_id: { type: "uuid" },
  }, { ifNotExists: true });
};

const down = (pgm) => {
  pgm.dropColumn("payments", ["first_approver_id", "second_approver_id"], { ifExists: true });
};

module.exports = { up, down };

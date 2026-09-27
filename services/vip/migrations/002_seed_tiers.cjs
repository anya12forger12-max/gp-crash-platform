// 03_DATABASE.md — seed the VIP tier ladder and add tier-change history.
//
// Two gaps this closes:
//
//  1. `vip_tiers` was created empty by 001, and src/app.ts's `ensure()` throws
//     "no vip tiers configured" when the ladder is empty. So on a fresh database
//     every authenticated VIP endpoint 500s. The unit tests never caught it
//     because the fake repository hardcoded its own tiers.
//  2. `vip_tier_history` is in the spec (03_DATABASE.md) but was never created.
//
// The ladder is read from config/tiers.json — the same file the service loads —
// so the seeded rows and the validated ladder cannot drift apart.
const path = require("node:path");

const config = require(path.join(__dirname, "..", "config", "tiers.json"));

const up = (pgm) => {
  // --- tier-change history, which the spec requires and 001 omitted ---
  pgm.createTable(
    "vip_tier_history",
    {
      id: { type: "bigserial", primaryKey: true },
      user_id: { type: "uuid", notNull: true },
      from_tier_id: { type: "integer", references: "vip_tiers(id)" },
      to_tier_id: { type: "integer", notNull: true, references: "vip_tiers(id)" },
      total_wagered: { type: "numeric(20,8)", notNull: true },
      changed_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
  pgm.createIndex("vip_tier_history", ["user_id", "changed_at"], { name: "vip_tier_history_user_idx" });

  // --- seed the ladder ---
  // Ordered by level so the serial ids line up with the levels, which is what
  // src/tiers.ts assumes when it maps level -> id.
  //
  // Inlined as pre-validated literals rather than going through pgm.sql's
  // transformer. In node-pg-migrate 7.9.0 that transformer replaces `{key}`
  // from an object mapping and routes strings through `literal()`, which emits
  // "Bronze" -- double-quoted, so Postgres reads it as an identifier and fails
  // with 'column "Bronze" does not exist'. Inlining keeps the generated SQL
  // unambiguous; the assertions below are what make it safe, since
  // config/tiers.json is a repo file but a bad edit must not become an
  // injection point in a migration.
  const tiers = [...config.tiers].sort((a, b) => a.level - b.level);

  const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,31}$/;
  const NUM_RE = /^\d{1,15}(\.\d{1,8})?$/;
  const int = (v, field) => {
    if (!Number.isInteger(v) || v < 1) throw new Error(`vip tier config: ${field} must be a positive integer, got ${v}`);
    return String(v);
  };
  const num = (v, field) => {
    if (!NUM_RE.test(String(v))) throw new Error(`vip tier config: ${field} must be a non-negative decimal, got ${v}`);
    return String(v);
  };
  const name = (v) => {
    if (!NAME_RE.test(String(v))) throw new Error(`vip tier config: unsafe tier name ${JSON.stringify(v)}`);
    return `'${v}'`;
  };

  tiers.forEach((tier) => {
    pgm.sql(
      `INSERT INTO vip_tiers (name, level, min_wager, rakeback_percent, loyalty_coin_rate)
       VALUES (${name(tier.name)}, ${int(tier.level, "level")},
               ${num(tier.min_wager, "min_wager")}::numeric,
               ${num(tier.rakeback_percent, "rakeback_percent")}::numeric,
               ${num(tier.loyalty_coin_rate, "loyalty_coin_rate")}::numeric)
       ON CONFLICT (level) DO NOTHING`,
    );
  });

  // Coherence is enforced in code at load time too (src/tiers.ts assertCoherent),
  // but failing the migration is the better place to learn about a bad ladder.
  const levels = tiers.map((t) => t.level);
  if (new Set(levels).size !== tiers.length) {
    throw new Error(`vip tier config has duplicate levels: ${levels.join(", ")}`);
  }
  for (let i = 1; i < tiers.length; i++) {
    if (Number(tiers[i].min_wager) <= Number(tiers[i - 1].min_wager)) {
      throw new Error(
        `vip tier config: min_wager must increase, ${tiers[i].name} (${tiers[i].min_wager}) ` +
          `<= ${tiers[i - 1].name} (${tiers[i - 1].min_wager})`,
      );
    }
  }
  if (Number(tiers[0].min_wager) !== 0) {
    throw new Error(`vip tier config: base tier min_wager must be 0, got ${tiers[0].min_wager}`);
  }
};

const down = (pgm) => {
  pgm.dropTable("vip_tier_history", { ifExists: true });
  // only remove rows this migration inserted, matched by level
  const levels = [...config.tiers].sort((a, b) => a.level - b.level).map((t) => t.level);
  pgm.table("vip_tiers")
    .delete()
    .where("level", "IN", levels);
};

module.exports = { up, down };

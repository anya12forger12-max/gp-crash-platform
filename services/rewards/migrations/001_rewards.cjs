// Milestone reward catalogue and per-player progress.
const up = (pgm) => {
  pgm.createTable(
    "reward_definitions",
    {
      code: { type: "varchar(64)", primaryKey: true },
      name: { type: "varchar(64)", notNull: true },
      description: { type: "text" },
      // 'achievement' and 'streak' cost nothing; 'monetary' creates a liability
      // and is only reachable when MONETARY_REWARDS_ENABLED is on
      kind: { type: "varchar(16)", notNull: true, default: "achievement" },
      metric: { type: "varchar(32)", notNull: true },
      target: { type: "numeric(20,8)", notNull: true },
      amount: { type: "numeric(20,8)" },
      repeatable: { type: "boolean", notNull: true, default: false },
      active: { type: "boolean", notNull: true, default: true },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
  pgm.addConstraint("reward_definitions", "check_reward_kind", {
    check: "kind IN ('achievement','streak','monetary')",
  });
  // a monetary reward must name an amount, and must not name one if it is not
  pgm.addConstraint("reward_definitions", "check_reward_amount_matches_kind", {
    check: "(kind = 'monetary' AND amount IS NOT NULL) OR (kind <> 'monetary' AND amount IS NULL)",
  });
  // a negative amount would be a withdrawal, not a reward
  pgm.addConstraint("reward_definitions", "check_reward_amount_positive", {
    check: "amount IS NULL OR amount > 0",
  });

  pgm.createTable(
    "player_progress",
    {
      user_id: { type: "uuid", primaryKey: true },
      bets_placed: { type: "integer", notNull: true, default: 0 },
      total_wagered: { type: "numeric(20,8)", notNull: true, default: 0 },
      distinct_games: { type: "integer", notNull: true, default: 0 },
      winning_bets: { type: "integer", notNull: true, default: 0 },
      deposit_count: { type: "integer", notNull: true, default: 0 },
      referrals: { type: "integer", notNull: true, default: 0 },
      best_multiplier: { type: "numeric(10,2)", notNull: true, default: 0 },
      best_streak: { type: "integer", notNull: true, default: 0 },
      updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );

  // one claim row per (user, reward, period). This is the reward programme's own
  // idempotency: a double tap or a retried event cannot pay twice.
  pgm.createTable(
    "reward_claims",
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      user_id: { type: "uuid", notNull: true },
      reward_code: { type: "varchar(64)", notNull: true },
      period_key: { type: "varchar(16)", notNull: true },
      kind: { type: "varchar(16)", notNull: true },
      amount: { type: "numeric(20,8)", notNull: true, default: 0 },
      wallet_reference: { type: "varchar(120)" },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
  pgm.addConstraint("reward_claims", "reward_claims_unique", {
    unique: ["user_id", "reward_code", "period_key"],
  });
  pgm.createIndex("reward_claims", ["user_id", "created_at"], { name: "reward_claims_user_idx" });

  // Seed the non-monetary catalogue only. Monetary entries are deliberately not
  // seeded: they create a liability and must be added deliberately, with the
  // deployment flag on, after someone has decided the ceiling.
  pgm.sql(`
    INSERT INTO rewards.reward_definitions (code, name, description, kind, metric, target, repeatable, active)
    VALUES
      ('first-bet',     'First Steps',  'place your first bet',              'achievement', 'bets_placed',   1,     false, true),
      ('ten-bets',      'Getting Started','place ten bets',                  'achievement', 'bets_placed',   10,    false, true),
      ('century-bets',  'Century',      'place one hundred bets',            'achievement', 'bets_placed',   100,   false, true),
      ('thousand-bets', 'Persistent',    'place one thousand bets',           'achievement', 'bets_placed',   1000,  false, true),
      ('ten-thousand',  'Committed',    'wager ten thousand in total',       'achievement', 'total_wagered', 10000, false, true),
      ('big-multiplier','Big Hit',      'cash out at 10x or better',         'achievement', 'best_multiplier',10,   false, true),
      ('fifty-multiplier','Very Big Hit','cash out at 50x or better',        'achievement', 'best_multiplier',50,   false, true),
      ('ten-wins',      'Ten Wins',     'win ten bets',                     'achievement', 'winning_bets',  10,    false, true),
      ('streak-5',      'On a Roll',    'win five in a row',                'streak',      'winning_bets',  5,     false, true),
      ('all-games',     'Well Rounded', 'play three different games',        'achievement', 'distinct_games',3,     false, true)
    ON CONFLICT (code) DO NOTHING;
  `);
};

const down = (pgm) => {
  pgm.dropTable("reward_claims", { ifExists: true });
  pgm.dropTable("player_progress", { ifExists: true });
  pgm.dropTable("reward_definitions", { ifExists: true });
};

module.exports = { up, down };

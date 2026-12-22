// Player-owned preferences and minimal activity events.
//
// Two structural controls are expressed here rather than relying on callers:
//  * user_id is the primary key / indexed column, so there is no way to address
//    another player's row through a request body;
//  * the CHECK constraints reject unknown enum values even if a future code
//    path forgets to validate before writing.
const up = (pgm) => {
  pgm.createTable(
    "user_preferences",
    {
      user_id: { type: "uuid", primaryKey: true },
      theme: { type: "varchar(16)", notNull: true, default: "system" },
      language: { type: "varchar(16)", notNull: true, default: "en" },
      region: { type: "varchar(16)" },
      theme_intensity: { type: "varchar(16)", notNull: true, default: "standard" },
      animation_intensity: { type: "varchar(16)", notNull: true, default: "system" },
      dashboard_density: { type: "varchar(16)", notNull: true, default: "standard" },
      accent: { type: "varchar(16)", notNull: true, default: "cyan" },
      favorite_games: { type: "jsonb", notNull: true, default: pgm.func("'[]'::jsonb") },
      favorite_categories: { type: "jsonb", notNull: true, default: pgm.func("'[]'::jsonb") },
      muted_categories: { type: "jsonb", notNull: true, default: pgm.func("'[]'::jsonb") },
      notification_types: { type: "jsonb", notNull: true, default: pgm.func("'[]'::jsonb") },
      accessibility: { type: "jsonb", notNull: true, default: pgm.func("'{}'::jsonb") },
      personalization_enabled: { type: "boolean", notNull: true, default: true },
      recommendations_enabled: { type: "boolean", notNull: true, default: true },
      dashboard_layout: { type: "jsonb", notNull: true, default: pgm.func("'[]'::jsonb") },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
      updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );

  pgm.addConstraint("user_preferences", "user_preferences_theme_check", {
    check: "theme IN ('dark','light','system')",
  });
  pgm.addConstraint("user_preferences", "user_preferences_language_check", {
    check: "language IN ('en','hi','te')",
  });
  pgm.addConstraint("user_preferences", "user_preferences_intensity_check", {
    check: "theme_intensity IN ('subtle','standard','immersive') AND animation_intensity IN ('system','reduced','full') AND dashboard_density IN ('compact','standard','spacious')",
  });
  pgm.addConstraint("user_preferences", "user_preferences_arrays_check", {
    check: "jsonb_typeof(favorite_games) = 'array' AND jsonb_typeof(favorite_categories) = 'array' AND jsonb_typeof(dashboard_layout) = 'array'",
  });

  pgm.createTable(
    "activity_events",
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      user_id: { type: "uuid", notNull: true },
      event_type: { type: "varchar(48)", notNull: true },
      path: { type: "varchar(120)" },
      game_code: { type: "varchar(32)" },
      category: { type: "varchar(32)" },
      result_count: { type: "integer" },
      feature_id: { type: "varchar(48)" },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
  pgm.createIndex("activity_events", ["user_id", "created_at"], { name: "activity_events_user_time_idx" });
  pgm.createIndex("activity_events", ["created_at"], { name: "activity_events_created_idx" });
  pgm.addConstraint("activity_events", "activity_events_type_check", {
    check: "event_type IN ('page_view','game_view','favorite_change','dashboard_change','search','preference_update','feature_engagement')",
  });
  pgm.addConstraint("activity_events", "activity_events_counts_check", {
    check: "result_count IS NULL OR result_count >= 0",
  });
};

const down = (pgm) => {
  pgm.dropTable("activity_events", { ifExists: true });
  pgm.dropTable("user_preferences", { ifExists: true });
};

module.exports = { up, down };

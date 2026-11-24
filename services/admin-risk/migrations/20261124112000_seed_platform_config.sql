-- up migration
-- The admin service owns platform config; the game service mirrors the keys it
-- consumes at startup. Seed the documented defaults here so a superadmin sees
-- the real values on day one instead of an empty map, and so a fresh game
-- process reconciles from an authoritative source rather than its own defaults.
INSERT INTO admin.platform_config (key, value) VALUES
  ('min_bet', '1'),
  ('max_bet', '1000000'),
  ('max_payout', '1000000'),
  ('house_edge', '0.01'),
  ('betting_window_ms', '5000'),
  ('tick_interval_ms', '100')
ON CONFLICT (key) DO NOTHING;

-- down migration
DELETE FROM admin.platform_config WHERE key IN (
  'min_bet', 'max_bet', 'max_payout', 'house_edge', 'betting_window_ms', 'tick_interval_ms'
);

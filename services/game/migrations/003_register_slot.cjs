// Register the instant game that the engine abstraction already
// implements. 001_game seeds only crash; the slot engine existed
// in code and tests but had no row in the games table, so
// /v1/games (which reads from games) could not list it and a
// registered-engine lookup could not resolve it to a game_id.
exports.up = (pgm) => {
  pgm.sql("INSERT INTO games (code, name) VALUES ('slot', 'Reel Slots') ON CONFLICT (code) DO NOTHING;");
};

exports.down = (pgm) => {
  pgm.sql("DELETE FROM games WHERE code = 'slot';");
};

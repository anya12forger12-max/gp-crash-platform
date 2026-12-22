// Register the second casino game the engine abstraction implements.
// The roulette engine exists in code and tests, but /v1/games reads the
// games table and the instant-bet route resolves the code to a game_id
// through it, so the engine is unreachable until a row exists.
exports.up = (pgm) => {
  pgm.sql("INSERT INTO games (code, name) VALUES ('roulette', 'Roulette') ON CONFLICT (code) DO NOTHING;");
};

exports.down = (pgm) => {
  pgm.sql("DELETE FROM games WHERE code = 'roulette';");
};

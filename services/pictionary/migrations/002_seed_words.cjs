// The words a pictionary round can be drawn from.
//
// The table existed and was always empty: `getRandomWord` selects a row with
// `ORDER BY random() LIMIT 1` and the caller dereferences the result, so the
// first player to try to create a round got a 500 -- there was never a word to
// draw. The words are seeded here rather than by a script, because a game with
// no words is not a game that works "once someone runs the seeder".
//
// Difficulty and category are what the round's hint surface reads, so a word
// without them is not usable.
const up = (pgm) => {
  const words = [
    ["sun", "easy", "nature"],
    ["boat", "easy", "object"],
    ["spoon", "easy", "object"],
    ["tree", "easy", "nature"],
    ["star", "easy", "object"],
    ["cake", "easy", "food"],
    ["clock", "easy", "object"],
    ["fish", "easy", "animal"],
    ["chair", "easy", "object"],
    ["bird", "easy", "animal"],
    ["sword", "medium", "object"],
    ["rocket", "medium", "object"],
    ["cactus", "medium", "nature"],
    ["pizza", "medium", "food"],
    ["horse", "medium", "animal"],
    ["bridge", "medium", "place"],
    ["diamond", "medium", "object"],
    ["telescope", "medium", "object"],
    ["volcano", "medium", "nature"],
    ["penguin", "medium", "animal"],
    ["lighthouse", "hard", "place"],
    ["submarine", "hard", "object"],
    ["magnet", "hard", "object"],
    ["microscope", "hard", "object"],
    ["avalanche", "hard", "nature"],
    ["scorpion", "hard", "animal"],
    ["rainbow", "hard", "nature"],
    ["pyramid", "hard", "place"],
    ["skyscraper", "hard", "place"],
    ["chandelier", "hard", "object"],
  ];

  for (const [word, difficulty, category] of words) {
    pgm.sql(
      `INSERT INTO pictionary_words (word, difficulty, category)
       VALUES ('${word}', '${difficulty}', '${category}')
       ON CONFLICT DO NOTHING`,
    );
  }
};

const down = (pgm) => {
  pgm.sql("DELETE FROM pictionary_words");
};

module.exports = { up, down };

"use strict";

/**
 * Initial migration for Aviator Bot database.
 * Creates the bubble_data table used by the database layer. Raw SQL keeps the
 * migration compatible with the MySQL driver used by database/database.js.
 */
exports.up = async (db) => {
  await db.raw(`
    CREATE TABLE IF NOT EXISTS bubble_data (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      value DOUBLE NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
};

exports.down = async (db) => {
  await db.raw('DROP TABLE IF EXISTS bubble_data');
};

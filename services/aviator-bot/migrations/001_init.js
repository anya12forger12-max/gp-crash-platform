"use strict";

/**
 * Initial migration for Aviator Bot database.
 * Creates the bubble_data table used by the database layer.
 */
exports.up = async (db) => {
  await db.createTable("bubble_data", {
    id: { type: "serial", primaryKey: true },
    value: { type: "double precision", notNull: true },
    created_at: { type: "timestamptz", notNull: true, defaultTo: db.fn.now() },
  });
};

exports.down = async (db) => {
  await db.dropTable("bubble_data");
};

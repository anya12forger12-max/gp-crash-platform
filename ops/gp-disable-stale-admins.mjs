#!/usr/bin/env node
/**
 * Disable and re-hash every superadmin other than the one seeded from the
 * runtime secrets file.
 *
 * The seed helper only creates the initial admin row; changing
 * SEED_ADMIN_PASSWORD later does not touch an older row. On this runtime the
 * original `admin@example.com` still matched the documented example password,
 * which is a standing privileged credential. Disabling the row prevents login
 * immediately, and replacing the hash means a later accidental re-enable does
 * not restore the known password. Nothing is printed except the row count: no
 * email, hash, or password reaches the log.
 *
 * Usage:
 *   node ops/gp-disable-stale-admins.mjs [--apply]
 *
 * Without --apply the script reports how many rows it would change. The
 * candidate set is deliberately explicit: only superadmins whose email differs
 * from SEED_ADMIN_EMAIL are touched.
 */
import { readFileSync, statSync } from "node:fs";
import { randomBytes } from "node:crypto";
import pg from "pg";
import bcrypt from "bcryptjs";

const SECRETS_FILE = process.env.GP_RUNTIME_SECRETS_FILE ?? "/home/anya/.gp-runtime-secrets.env";
const DATABASE_URL =
  process.env.GP_ADMIN_DATABASE_URL ??
  "postgres://gaming@127.0.0.1:5432/gaming?options=-csearch_path%3Dadmin";
const apply = process.argv.includes("--apply");

const mode = statSync(SECRETS_FILE).mode & 0o777;
if (mode & 0o077) {
  console.error("refusing to read runtime secrets: file must be mode 600 or 400");
  process.exit(2);
}
const env = Object.fromEntries(
  readFileSync(SECRETS_FILE, "utf8")
    .split("\n")
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const i = line.indexOf("=");
      return [line.slice(0, i).trim(), line.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);
const seedEmail = (env.SEED_ADMIN_EMAIL ?? "").toLowerCase().trim();
if (!seedEmail) {
  console.error("SEED_ADMIN_EMAIL is missing from the runtime secrets file");
  process.exit(2);
}

const client = new pg.Client({ connectionString: DATABASE_URL });
await client.connect();
try {
  const { rowCount } = await client.query(
    "SELECT id FROM admins WHERE role = 'superadmin' AND lower(email) <> $1 AND active = true",
    [seedEmail],
  );
  if (!apply || !rowCount) {
    console.log(`stale superadmins: ${rowCount ?? 0} (${apply ? "disabled" : "would disable"})`);
    process.exit(0);
  }
  // A random hash nobody knows is Defence in depth: a re-enabled row cannot
  // fall back to an old default password.
  const replacement = await bcrypt.hash(randomBytes(32).toString("hex"), 12);
  const updated = await client.query(
    "UPDATE admins SET active = false, password_hash = $2 WHERE role = 'superadmin' AND lower(email) <> $1 AND active = true",
    [seedEmail, replacement],
  );
  console.log(`stale superadmins disabled: ${updated.rowCount ?? 0}`);
} finally {
  await client.end();
}

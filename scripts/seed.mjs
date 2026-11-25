#!/usr/bin/env node
/**
 * Make `pnpm seed` a real, idempotent deployment step.
 *
 * The command has been in the deployment runbook since the first spec, but the
 * file it called never existed. Seed rows are owned by migrations (games,
 * platform_config, vip_tiers) and by the admin-risk service at startup (the
 * superadmin), so this script must not invent a second seeding path that can
 * drift from them. It applies migrations and then verifies their result.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const requireFromService = createRequire(path.join(ROOT, "services/game/package.json"));

const USAGE = `Usage: pnpm seed [--verify-only]

  Applies every service migration, then verifies the rows the platform needs to
  boot: the crash game, platform config defaults, and the VIP ladder. The
  superadmin is seeded by services/admin-risk at startup from
  SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD.

  --verify-only   skip migrations and only check the seeded rows
`;

export async function run(argv = process.argv.slice(2), env = process.env) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(USAGE);
    return;
  }
  const verifyOnly = argv.includes("--verify-only");
  if (argv.some((a) => a !== "--verify-only")) throw new Error(`unknown option: ${argv.find((a) => a !== "--verify-only")}`);

  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required (see .env.example)");

  if (!verifyOnly) {
    const migrate = spawnSync("pnpm", ["migrate"], { cwd: ROOT, stdio: "inherit", env });
    if (migrate.status !== 0) throw new Error("migrations failed; seed verification skipped");
  }

  const { Client } = requireFromService("pg");
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const tiers = JSON.parse(readFileSync(path.join(ROOT, "services/vip/config/tiers.json"), "utf8")).tiers;
    const configKeys = ["min_bet", "max_bet", "max_payout", "house_edge", "betting_window_ms", "tick_interval_ms"];
    const checks = [
      { name: "crash game", sql: "SELECT count(*)::int AS n FROM game.games WHERE code = 'crash'", expected: 1 },
      {
        name: "platform config defaults",
        sql: "SELECT count(*)::int AS n FROM game.platform_config WHERE key = ANY($1::text[])",
        params: [configKeys],
        expected: configKeys.length,
      },
      { name: "VIP tier ladder", sql: "SELECT count(*)::int AS n FROM vip.vip_tiers", expected: tiers.length },
    ];
    for (const check of checks) {
      const { rows } = await client.query(check.sql, check.params ?? []);
      const actual = rows[0]?.n ?? 0;
      if (actual !== check.expected) {
        throw new Error(`${check.name}: expected ${check.expected} row(s), found ${actual}; run \`pnpm migrate\``);
      }
      console.log(`✓ ${check.name} (${actual})`);
    }
    const { rows: admins } = await client.query("SELECT count(*)::int AS n FROM admin.admins WHERE role = 'superadmin'");
    if ((admins[0]?.n ?? 0) === 0) {
      console.log("note: no superadmin yet; admin-risk seeds one at startup when SEED_ADMIN_* is set");
    }
  } finally {
    await client.end();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  run().catch((err) => {
    console.error(`seed: ${err.message}`);
    process.exitCode = 1;
  });
}

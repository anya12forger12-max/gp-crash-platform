#!/usr/bin/env node
/**
 * Fail early when a documented deployment command points at a missing file.
 *
 * Both `pnpm seed` and `pnpm ota:publish` were advertised in the runbook while
 * their scripts did not exist. Lint, tests and builds all stayed green because
 * nothing parsed package.json scripts as paths. This check is deliberately
 * static and needs no services or credentials.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT_REF = /(?:^|[&;|]\s*)(?:bash|sh|node)\s+([A-Za-z0-9_./-]+\.(?:mjs|js|sh))/g;

export function findMissingScripts(root = ROOT) {
  const issues = [];
  const packages = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "dist") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === "package.json") packages.push(full);
    }
  };
  walk(root);
  for (const pkg of packages) {
    const scripts = JSON.parse(readFileSync(pkg, "utf8")).scripts ?? {};
    for (const [name, command] of Object.entries(scripts)) {
      // Compose v2 ships `docker compose`; the standalone `docker-compose`
      // binary is not installed on current hosts and makes `pnpm dev` fail
      // before it ever starts Postgres or Redis.
      if (/(?:^|[&;|]\s*)docker-compose\s/.test(String(command))) {
        issues.push(`${path.relative(root, pkg)} ${name}: uses legacy docker-compose binary`);
      }
      for (const match of String(command).matchAll(SCRIPT_REF)) {
        const target = path.resolve(path.dirname(pkg), match[1]);
        if (!existsSync(target) || !statSync(target).isFile()) {
          issues.push(`${path.relative(root, pkg)} ${name}: ${match[1]}`);
        }
      }
    }
  }
  return issues;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const issues = findMissingScripts();
  if (issues.length) {
    for (const item of issues) console.error(`deploy-readiness issue: ${item}`);
    process.exitCode = 1;
  } else {
    console.log("deploy-readiness: every scripted local file exists and Compose v2 is used");
  }
}

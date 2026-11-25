import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { findMissingScripts } from "./deploy-readiness-check.mjs";

test("package scripts must point at files that exist and use Compose v2", () => {
  const root = mkdtempSync(path.join(tmpdir(), "gp-deploy-check-"));
  try {
    writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { ok: "node scripts/exists.mjs" } }));
    mkdirSync(path.join(root, "scripts"));
    writeFileSync(path.join(root, "scripts/exists.mjs"), "");

    assert.deepEqual(findMissingScripts(root), []);

    writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({
        scripts: {
          missing: "bash scripts/gone.sh",
          legacy: "docker-compose -f infra/docker-compose.yml up -d",
        },
      }),
    );
    const issues = findMissingScripts(root);
    assert.ok(issues.some((issue) => issue.includes("gone.sh")));
    assert.ok(issues.some((issue) => issue.includes("legacy docker-compose binary")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { findDeployArtifactIssues, findEnvExampleIssues, findMissingScripts, findServiceEnvExampleIssues } from "./deploy-readiness-check.mjs";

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

test(".env.example matches local Postgres and the real OTA/web variables", () => {
  const root = mkdtempSync(path.join(tmpdir(), "gp-env-check-"));
  try {
    mkdirSync(path.join(root, "infra"));
    writeFileSync(
      path.join(root, "infra/docker-compose.yml"),
      "services:\n  postgres:\n    environment:\n      POSTGRES_USER: gp\n      POSTGRES_PASSWORD: gp_dev_password\n      POSTGRES_DB: gp\n",
    );
    writeFileSync(
      path.join(root, ".env.example"),
      [
        "DATABASE_URL=postgres://gp:gp_dev_password@localhost:5432/gp",
        "POSTGRES_USER=gp",
        "POSTGRES_PASSWORD=gp_dev_password",
        "POSTGRES_DB=gp",
        "S3_ENDPOINT=http://localhost:9000",
        "S3_BUCKET=bundles",
        "S3_KEY=gp",
        "S3_SECRET=gp_dev_password",
        "S3_PREFIX=",
        "CDN_BASE_URL=http://localhost:9000/bundles",
        "SERVICE_TOKEN=dev-token",
        "VITE_REALTIME_URL=http://localhost:8080",
        "VITE_REALTIME_PATH=/ws",
      ].join("\n"),
    );
    assert.deepEqual(findEnvExampleIssues(root), []);

    writeFileSync(
      path.join(root, ".env.example"),
      [
        "DATABASE_URL=postgres://gaming:gaming@localhost:5432/gaming",
        "S3_ENDPOINT=http://localhost:9000",
        "VITE_WS_URL=ws://localhost:3004",
      ].join("\n"),
    );
    const issues = findEnvExampleIssues(root);
    assert.ok(issues.some((issue) => issue.includes("DATABASE_URL does not match")));
    assert.ok(issues.some((issue) => issue.includes("missing S3_KEY")));
    assert.ok(issues.some((issue) => issue.includes("missing SERVICE_TOKEN")));
    assert.ok(issues.some((issue) => issue.includes("obsolete VITE_WS_URL")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the committed .env.example is consistent with the committed setup", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  assert.deepEqual(findEnvExampleIssues(root), []);
});

test("service env templates match their image port and env schema", () => {
  const root = mkdtempSync(path.join(tmpdir(), "gp-service-env-check-"));
  try {
    assert.deepEqual(findServiceEnvExampleIssues(root), []);
    const dir = path.join(root, "services", "chat");
    mkdirSync(dir, { recursive: true });
    mkdirSync(path.join(dir, "src"));
    writeFileSync(path.join(dir, "Dockerfile"), "ENV PORT=3016\n");
    writeFileSync(path.join(dir, "src", "env.ts"), "DATABASE_URL: z.string().url(),\n");
    writeFileSync(path.join(dir, ".env.example"), "PORT=3002\n");
    const issues = findServiceEnvExampleIssues(root);
    assert.ok(issues.some((issue) => issue.includes("PORT 3002 does not match Dockerfile PORT 3016")));
    assert.ok(issues.some((issue) => issue.includes("missing DATABASE_URL")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the committed service env templates are smoke-testable", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  assert.deepEqual(findServiceEnvExampleIssues(root), []);
});

test("Win2x Process calls use the symfony/process v8 array constructor", () => {
  const root = mkdtempSync(path.join(tmpdir(), "gp-win2x-process-"));
  try {
    const dir = path.join(root, "apps", "win2x", "app", "Http", "Controllers");
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "AdminController.php");
    writeFileSync(file, "<?php new Process(['pm2', 'start', 'app.js']);");
    assert.ok(!findDeployArtifactIssues(root).some((issue) => issue.includes("Process() requires")));
    writeFileSync(file, "<?php new Process('pm2 start app.js');");
    assert.ok(findDeployArtifactIssues(root).some((issue) => issue.includes("Process() requires")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("referral claim and batch share the cross-pod Redis credit lock", () => {
  const root = mkdtempSync(path.join(tmpdir(), "gp-referral-lock-"));
  try {
    const dir = path.join(root, "services", "referral", "src");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "credit-lock.ts"), [
      "export class RedisCreditLock implements CreditLock {}",
      "const key = `referral:credit-lock:${referrerId}`;",
      'redis.call("get", KEYS[1]) == ARGV[1]',
      "export function defaultCreditLock() {}",
    ].join("\n"));
    writeFileSync(path.join(dir, "app.ts"), [
      "const creditLock = deps.creditLock ?? defaultCreditLock();",
      "await creditLock.withReferrerLock(userId, async () => wallet.credit());",
    ].join("\n"));
    writeFileSync(path.join(dir, "batch.ts"), [
      "await creditLock.withReferrerLock(referrerId, async () =>",
      "  repo.listUncreditedForReferrer(referrerId, 500));",
    ].join("\n"));
    writeFileSync(path.join(dir, "index.ts"), [
      "const creditLock = new RedisCreditLock(redis);",
      "await runBatchCredit(repo, wallet, creditLock);",
    ].join("\n"));
    const good = findDeployArtifactIssues(root);
    assert.ok(!good.some((issue) => issue.includes("services/referral/src/")));

    writeFileSync(path.join(dir, "app.ts"), "const wallet = deps.wallet;\nreturn wallet.credit();");
    writeFileSync(path.join(dir, "batch.ts"), "await wallet.credit();");
    const bad = findDeployArtifactIssues(root);
    assert.ok(bad.some((issue) => issue.includes("app.ts does not contain creditLock.withReferrerLock(userId")));
    assert.ok(bad.some((issue) => issue.includes("batch.ts does not contain creditLock.withReferrerLock(referrerId")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the demo Host guard owns upgrade events instead of prepending a listener", () => {
  const root = mkdtempSync(path.join(tmpdir(), "gp-upgrade-guard-"));
  try {
    const dir = path.join(root, "apps", "web");
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "vite.config.ts");
    writeFileSync(file, "installDemoHostUpgradeGuard(httpServer);\nserver.emit = function (event, ...args) { return originalEmit.call(this, event, ...args); };");
    assert.ok(!findDeployArtifactIssues(root).some((issue) => issue.includes("prepended upgrade listener")));

    writeFileSync(file, 'httpServer.prependListener("upgrade", (req, socket) => guard(req, socket));');
    assert.ok(findDeployArtifactIssues(root).some((issue) => issue.includes("prepended upgrade listener")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("production deploy artifacts exist and are wired to real commands", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  assert.deepEqual(findDeployArtifactIssues(root), []);

  const empty = mkdtempSync(path.join(tmpdir(), "gp-artifacts-check-"));
  try {
    const issues = findDeployArtifactIssues(empty);
    assert.ok(issues.length >= 4);
    assert.ok(issues.every((issue) => issue.includes("is missing")));
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

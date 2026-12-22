#!/usr/bin/env node
/**
 * Fail early when a documented deployment command points at a missing file.
 *
 * Both `pnpm seed` and `pnpm ota:publish` were advertised in the runbook while
 * their scripts did not exist. Lint, tests and builds all stayed green because
 * nothing parsed package.json scripts as paths. `.env.example` also drifted
 * away from both the local Postgres credentials and the OTA publisher's variable
 * names, so copying it produced a stack that could not migrate or publish.
 * This check is deliberately static and needs no services or credentials.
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
      // apps/aviator-crash-platform is a self-contained npm project with its
      // own deployment (scripts/serve-local.sh builds dist before starting);
      // its scripts are not platform deployment commands.
      if (full === path.join(root, "apps", "aviator-crash-platform")) continue;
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

/** Read KEY=VALUE lines from an env example without executing or expanding them. */
function readEnvExample(file) {
  const values = new Map();
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (match) values.set(match[1], match[2].trim());
  }
  return values;
}

export function findEnvExampleIssues(root = ROOT) {
  const issues = [];
  const envFile = path.join(root, ".env.example");
  const composeFile = path.join(root, "infra/docker-compose.yml");
  if (!existsSync(envFile) || !existsSync(composeFile)) {
    return [`.env.example and infra/docker-compose.yml must both exist`];
  }

  const env = readEnvExample(envFile);
  const compose = readFileSync(composeFile, "utf8");
  const composeValue = (key) => new RegExp(`^\\s*${key}:\\s*(\\S+)\\s*$`, "m").exec(compose)?.[1];
  const [user, password, database] = ["POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB"].map(composeValue);
  let databaseUrl;
  try {
    databaseUrl = new URL(env.get("DATABASE_URL") ?? "");
  } catch {
    issues.push(".env.example DATABASE_URL is not a valid URL");
  }
  if (databaseUrl && (user || password || database)) {
    if (databaseUrl.username !== user || databaseUrl.password !== password || databaseUrl.pathname !== `/${database}`) {
      issues.push(".env.example DATABASE_URL does not match infra/docker-compose.yml Postgres credentials");
    }
  }

  // The credential-gated publisher reads S3_* locally; the hosted workflow maps
  // its OTA_S3_* secrets/vars onto those names. Both are documented in the
  // example so local readiness checks and CI use the same contract.
  const requiredForOta = [
    "S3_ENDPOINT",
    "S3_BUCKET",
    "S3_KEY",
    "S3_SECRET",
    "S3_PREFIX",
    "CDN_BASE_URL",
    "SERVICE_TOKEN",
  ];
  for (const key of requiredForOta) {
    if (!env.has(key)) issues.push(`.env.example is missing ${key} (used by pnpm ota:publish)`);
  }
  for (const key of ["VITE_WS_URL"]) {
    if (env.has(key)) issues.push(`.env.example still has obsolete ${key}`);
  }
  for (const key of ["VITE_REALTIME_URL", "VITE_REALTIME_PATH"]) {
    if (!env.has(key)) issues.push(`.env.example is missing ${key} (used by apps/web)`);
  }
  for (const key of ["POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB"]) {
    if (!env.has(key)) issues.push(`.env.example is missing ${key} (used by the production compose file)`);
  }
  return issues;
}

/**
 * Service-level env examples are passed straight to `docker run --env-file` by
 * scripts/image-smoke-check.sh. A stale PORT makes the probe the Dockerfile
 * healthcheck cannot reach, and a missing DATABASE_URL makes env parsing fail
 * before the service boots. Compare each template with its own schema and image.
 */
export function findServiceEnvExampleIssues(root = ROOT) {
  const issues = [];
  const dir = path.join(root, "services");
  if (!existsSync(dir)) return issues;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const svc = entry.name;
    const example = path.join(dir, svc, ".env.example");
    if (!existsSync(example)) continue;
    const text = readFileSync(example, "utf8");
    const dockerfile = path.join(dir, svc, "Dockerfile");
    if (existsSync(dockerfile)) {
      const imagePort = readFileSync(dockerfile, "utf8").match(/^ENV PORT=(\d+)/m);
      const examplePort = text.match(/^PORT=(\d+)/m);
      if (imagePort && examplePort && imagePort[1] !== examplePort[1]) {
        issues.push(`${svc}/.env.example PORT ${examplePort[1]} does not match Dockerfile PORT ${imagePort[1]}`);
      }
    }
    const schema = path.join(dir, svc, "src", "env.ts");
    if (existsSync(schema) && /^\s*DATABASE_URL:\s*z\./m.test(readFileSync(schema, "utf8")) && !/^DATABASE_URL=/m.test(text)) {
      issues.push(`${svc}/.env.example is missing DATABASE_URL required by its env schema`);
    }
  }
  return issues;
}

/** Keep the documented deployment surface present and wired to real commands. */
export function findDeployArtifactIssues(root = ROOT) {
  const issues = [];
  const required = {
    "infra/docker-compose.prod.yml": ["127.0.0.1:8080:8080", "IMAGE_TAG"],
    ".github/workflows/deploy.yml": ["pnpm migrate", "needs: [prepare, build]", "docker-compose.prod.yml", "Rollback on failed smoke test", "apps/admin/Dockerfile", "steps.pull-start.outputs.started == 'true'", "actions/workflows/ci.yml/runs?head_sha=", 'select(.event == "push" and .head_branch == "main")'],
    ".github/workflows/ota.yml": [
      "pnpm ota:publish",
      "SERVICE_TOKEN: ${{ secrets.SERVICE_TOKEN }}",
      "VITE_API_URL: ${{ vars.RELEASE_API_URL }}",
      'if [ "$GITHUB_REF_TYPE" != "tag" ]',
      'OTA tag must be strict semver',
      'node -p "require(\'./apps/web/package.json\').version"',
      '[[ "${S3_ENDPOINT:-}" != https://* ]]',
      '[[ "${CDN_BASE_URL:-}" != https://* ]]',
      'OTA_MANDATORY: "false"',
    ],
    ".github/workflows/android.yml": ["verify --verbose", "ANDROID_KEYSTORE_BASE64", "cap add android", "2000000000 + BUILD_NUMBER"],
    ".github/workflows/imported-extensions.yml": ["WIN2X_APP_KEY: base64:config-check-only", '--env-file "$tmp_env"'],
    "scripts/dockerfile-check.sh": ['copy_target="services/api-gateway"', 'LEGACY_SERVICES=(chat codenames game-engine gin-rummy leaderboard pictionary)'],
    ".github/workflows/release.yml": ["prerelease: ${{ contains(github.ref_name, '-') }}"],
    "scripts/k8s-generate.sh": ["infra/k8s", "gp-runtime"],
    "scripts/k8s-render.sh": ["__ADMIN_CIDRS__", "K8S_REDIS_HOST"],
    "scripts/k8s-check.sh": ["k8s-generate.sh", "readinessProbe", "git worktree add --detach -q"],
    ".github/workflows/deploy-k8s.yml": ["k8s-render.sh", "KUBE_CONFIG", "Roll back on failed rollout", "kubectl apply -n gp", "steps.apply.outputs.started", "kubectl rollout status", "needs: [prepare, build]", "apps/admin/Dockerfile", "actions/workflows/ci.yml/runs?head_sha=", 'select(.event == "push" and .head_branch == "main")', "image_tag must be a 40-char commit SHA", '"$tag" != "$GITHUB_SHA"', "DATABASE_URL", "group: deploy-${{ github.repository }}"],
    ".github/workflows/deploy.yml": ['INPUT_IMAGE_TAG:-', '"$tag" != "$GITHUB_SHA"', "docker/build-push-action@v7"],
    ".github/workflows/ci.yml": ["git grep -lIE", "gitleaks"],
    "scripts/predeploy/secret-scan.sh": ["git rev-parse --verify -q HEAD", "git grep -q --no-color -E -e", "could not be scanned"],
    "docs/specs/09_DEPLOYMENT.md": ["kubectl apply -n gp", "kubectl create secret generic gp-runtime -n gp", "VITE_API_URL", "Load balancer → api-gateway (proxies /ws to realtime)", "APK_DOWNLOAD_URL", "scripts/integration-test.sh"],
    "docs/BRANCH-PROTECTION.md": ["eight job names", '"dependencies"', "It is **not** a", "full-history scan"],
    "docs/RELEASE.md": ["does **not** run on `v*` tag pushes", "A failed image build therefore cannot mutate the production DB.", "Only the service-side half is implemented"],
    "docs/RUNBOOK.md": ["client-side bundle application and auto-rollback are"],
    "docs/specs/06_FRONTEND.md": ["not shipped behaviour", "pnpm --filter @gp/web build"],
    "docs/OPENCODE_MASTER_APK_PROMPT.md": ["pnpm --filter @gp/web build"],
    "docs/specs/07_ANDROID_APK.md": ["Activating a bundle today does not change installed APKs"],
    "docs/DECISIONS.md": ["`android.yml` workflow"],
    "README.md": ["Player access tokens are short-lived", "The limiter fails closed", "pnpm migrate walks every service", "runs gitleaks on commits in", "pnpm --filter @gp/web dev"],
    "vercel.json": ["pnpm --filter @gp/web build"],
    "apps/admin/Dockerfile": ["pnpm --filter @gp/admin build"],
    "apps/admin/nginx.conf": ["proxy_pass http://api-gateway:8080"],
    "infra/k8s/secret-keys.txt": [
      "JWT_ACCESS_SECRET", "SEED_ADMIN_TOTP_SECRET", "OPERATOR_API_KEY", "OPERATOR_WEBHOOK_SECRET",
      "OPERATOR_LAUNCH_BASE_URL",
    ],
    ".env.example": ["SEED_ADMIN_TOTP_SECRET"],
    "services/admin-risk/src/seed.ts": ["SEED_ADMIN_TOTP_SECRET is required", "fromBase32"],
    "services/admin-risk/src/index.ts": ["seedSuperAdmin(repo, env, app.log)"],
    "docs/ENV.md": ["SEED_ADMIN_TOTP_SECRET"],
    "infra/k8s/kustomization.yaml": ["deployments.yaml"],
    "services/promotions/src/index.ts": ["credit-bonus"],
    "services/promotions/src/repo.ts": ["FOR UPDATE", "releaseClaim"],
    "services/payment/src/app.ts": ["resolveIdempotencyKey"],
    "services/rewards/migrations/002_processed_bet_events.cjs": ["processed_bet_events"],
    "services/rewards/src/repo.ts": ["processed_bet_events"],
    "services/vip/migrations/004_processed_bet_events.cjs": ["processed_bet_events"],
    "services/vip/src/consumer.ts": ["accrueSettledBet"],
    "services/admin-risk/src/app.ts": ["return pub(reply, bundles)", "this.token, bundle, this.fetchImpl"],
    "services/game/src/app.ts": ["ensureLedgerRound(gameRow.id", "bet-rollback:${deterministicUuid(body.idempotencyKey)}"],
    "services/tournaments/src/app.ts": ["releaseEntry(t.id, reserved.entryId)"],
    "services/tournaments/src/repo.ts": ["releaseEntry"],
    "services/wallet/migrations/006_currency_coin.cjs": ["FOR dup IN"],
    "services/payment/src/app.ts": ["referenceId: paymentId", "referenceType: \"payment\""],
    "services/payment/src/index.ts": ["referenceId: string"],
    "services/auth/src/repo.ts": ["DELETE FROM sessions", "DELETE FROM password_resets"],
    "services/auth/migrations/003_anonymisable_username.cjs": ["notNull: false"],
    "services/api-gateway/src/app.ts": ["\"/docs\",", "consolidatedOpenApi()"],
    "services/api-gateway/Dockerfile": ["COPY services ./services"],
    "services/api-gateway/package.json": ["\"yaml\": \"2.9.1\""],
    // Win2x ships `max_dep` in data.sql and exposes it in admin settings. The
    // deposit endpoint must enforce it; a settings-only cap is not a control.
    "apps/win2x/app/Http/Controllers/PagesController.php": ["settings->max_dep"],
    "apps/win2x/app/Http/Controllers/AdminController.php": ["new Process(['pm2'"],
    // A claim and the batch timer select uncredited commissions before calling
    // the wallet. An in-process queue cannot serialise two pods during a
    // rolling deploy, so production must use the shared Redis lock with a
    // compare-and-delete release and both callers must re-read under it.
    "services/referral/src/credit-lock.ts": [
      "export class RedisCreditLock implements CreditLock",
      "referral:credit-lock:",
      'redis.call("get", KEYS[1]) == ARGV[1]',
      "export function defaultCreditLock()",
    ],
    "services/referral/src/app.ts": [
      "deps.creditLock ?? defaultCreditLock()",
      "creditLock.withReferrerLock(userId",
    ],
    "services/referral/src/batch.ts": [
      "creditLock.withReferrerLock(referrerId",
      "repo.listUncreditedForReferrer(referrerId",
    ],
    "services/referral/src/index.ts": [
      "new RedisCreditLock(redis)",
      "runBatchCredit(repo, wallet, creditLock)",
    ],
    // prependListener only closes the client socket: every other upgrade
    // listener still runs. Vite also adds its /ws proxy listener after these
    // hooks, so the guard has to intercept emit for all current/future listeners.
    "apps/web/vite.config.ts": ["installDemoHostUpgradeGuard(httpServer", "server.emit = function"],
    // Optional operator/OTP credentials must remain runtime-supplied. The
    // generator's generic string fallback produces a 32-L value that satisfies
    // min(16), and Kubernetes must be able to inject the values pods need.
    "scripts/compose-generate.sh": ["LOCAL_OPTIONAL_SECRET_KEYS", "OPERATOR_API_KEY", "OPERATOR_WEBHOOK_SECRET"],
    "infra/docker-compose.stack.yml": [
      'OTP_DELIVERY_TOKEN: "${OTP_DELIVERY_TOKEN:-}"',
      'OPERATOR_API_KEY: "${OPERATOR_API_KEY:-}"',
      'OPERATOR_WEBHOOK_SECRET: "${OPERATOR_WEBHOOK_SECRET:-}"',
      'OPERATOR_LAUNCH_BASE_URL: "${OPERATOR_LAUNCH_BASE_URL:-}"',
    ],
    "infra/docker-compose.prod.yml": [
      "OPERATOR_API_KEY: ${OPERATOR_API_KEY:-}",
      "OPERATOR_WEBHOOK_SECRET: ${OPERATOR_WEBHOOK_SECRET:-}",
      "OPERATOR_LAUNCH_BASE_URL: ${OPERATOR_LAUNCH_BASE_URL:?required}",
    ],
    "infra/k8s/deployments.yaml": [
      "key: OPERATOR_API_KEY", "key: OPERATOR_WEBHOOK_SECRET", "key: OPERATOR_LAUNCH_BASE_URL",
    ],
  };
  for (const [file, needles] of Object.entries(required)) {
    const full = path.join(root, file);
    if (!existsSync(full)) {
      issues.push(`${file} is missing`);
      continue;
    }
    const content = readFileSync(full, "utf8");
    for (const needle of needles) {
      if (!content.includes(needle)) issues.push(`${file} does not contain ${needle}`);
    }
  }
  // symfony/process v8 is pinned in apps/win2x/composer.lock and its constructor
  // takes an array. A string command throws TypeError at runtime, so admin
  // actions return 500 while PHP lint and every JS check stay green.
  const win2xControllers = path.join(root, "apps/win2x/app/Http/Controllers");
  if (existsSync(win2xControllers)) {
    for (const entry of readdirSync(win2xControllers, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".php")) continue;
      const full = path.join(win2xControllers, entry.name);
      if (/new\s+Process\(\s*['"]/.test(readFileSync(full, "utf8"))) {
        issues.push(`apps/win2x/app/Http/Controllers/${entry.name}: Process() requires an array command (symfony/process v8)`);
      }
    }
  }
  const webConfig = path.join(root, "apps/web/vite.config.ts");
  if (existsSync(webConfig) && /prependListener\(\s*["']upgrade["']/.test(readFileSync(webConfig, "utf8"))) {
    issues.push("apps/web/vite.config.ts: a prepended upgrade listener cannot stop Vite's /ws proxy from forwarding a rejected Host");
  }
  // `deployment --all` makes one broken unrelated workload fail this deploy and
  // (via the rollback step) undo every Deployment in the namespace.
  const k8sDeploy = path.join(root, ".github/workflows/deploy-k8s.yml");
  if (existsSync(k8sDeploy) && /kubectl wait[^\n]*deployment --all/.test(readFileSync(k8sDeploy, "utf8"))) {
    issues.push("deploy-k8s.yml waits on every Deployment in gp instead of the applied set");
  }
  // The @gg services are built from services/<name>/Dockerfile by deploy.yml;
  // great-gatsby/ holds the older standalone copies. Checking only the latter
  // let a broken deployed Dockerfile pass this gate.
  const ggServices = ["chat", "codenames", "game-engine", "gin-rummy", "leaderboard", "pictionary"];
  const ggStandalone = ["api-gateway", "auth", "realtime"];
  for (const base of ["services", "great-gatsby/services"]) {
    // api-gateway/auth/realtime are built as @gp services in services/ and as
    // standalone @gg services only under great-gatsby/.
    const names = base === "services" ? ggServices : [...ggServices, ...ggStandalone];
    for (const svc of names) {
      const rel = `${base}/${svc}/Dockerfile`;
      const dockerfile = path.join(root, rel);
      if (!existsSync(dockerfile)) {
        issues.push(`${rel} is missing`);
        continue;
      }
      const content = readFileSync(dockerfile, "utf8");
      if (!content.includes(`pnpm --filter @gg/${svc} build`)) {
        issues.push(`${rel} does not build @gg/${svc}`);
      }
      if (!content.includes(`services/${svc}/tsconfig.build.json`)) {
        issues.push(`${rel} does not copy tsconfig.build.json used by the build script`);
      }
      if (!content.includes(`COPY services/${svc}/src`)) {
        issues.push(`${rel} does not copy ${svc}'s own source`);
      }
      if (!new RegExp(`CMD \\["node"(?:, "--import", "tsx")?, "(?:services/${svc}/)?dist/index\\.js"\\]`).test(content)) {
        issues.push(`${rel} must start its compiled dist/index.js`);
      }
    }
  }
  const realtimeDockerfile = path.join(root, "great-gatsby/services/realtime/Dockerfile");
  if (existsSync(realtimeDockerfile)) {
    const content = readFileSync(realtimeDockerfile, "utf8");
    if (!content.includes("pnpm --filter @gg/realtime build") || /^\s*RUN\s+npm\s+ci/m.test(content)) {
      issues.push("great-gatsby/services/realtime/Dockerfile cannot build: the workspace uses pnpm and has no npm lockfile");
    }
  }
  return issues;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const issues = [...findMissingScripts(), ...findEnvExampleIssues(), ...findServiceEnvExampleIssues(), ...findDeployArtifactIssues()];
  if (issues.length) {
    for (const item of issues) console.error(`deploy-readiness issue: ${item}`);
    process.exitCode = 1;
  } else {
    console.log("deploy-readiness: scripts, env, compose and workflows are consistent");
  }
}

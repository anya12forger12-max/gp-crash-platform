#!/usr/bin/env node
/**
 * Validate GP environment variables by mode (local, test, staging, production).
 *
 * Design rules:
 *   - values are NEVER printed, not even partially, and not even in error text;
 *     output is variable name + status + a generic reason only
 *   - staging/production reject placeholders, development-shaped values, shared
 *     secrets, wildcard CORS and non-HTTPS public URLs
 *   - zero dependencies and no imports beyond node:*, so this can run in CI
 *     before pnpm install
 *
 * Usage:
 *   node scripts/validate-env.mjs [mode] [env-file]
 *   bash scripts/validate-env.sh production .env.production
 *
 * [mode] defaults to NODE_ENV (then "local"). [env-file] defaults to .env for
 * local/test and .env.<mode> otherwise. If an explicit file is given it wins
 * over process.env; otherwise process.env wins over the default file.
 */
import { readFileSync } from 'node:fs';

const MODES = ['local', 'test', 'staging', 'production'];
const EXPECTED_NODE_ENV = {
  local: 'development',
  test: 'test',
  staging: 'staging',
  production: 'production',
};

const COMMON_REQUIRED = [
  'NODE_ENV',
  'DOMAIN',
  'DATABASE_URL',
  'REDIS_URL',
  'POSTGRES_PASSWORD',
  'SERVICE_TOKEN',
  'JWT_ACCESS_SECRET',
  'JWT_REFRESH_SECRET',
  'ADMIN_JWT_SECRET',
  'CORS_ORIGIN',
];

const DEPLOY_REQUIRED = [
  ...COMMON_REQUIRED,
  'APP_URL',
  'API_URL',
  'WS_URL',
  'ADMIN_URL',
  'LANDING_URL',
  'TRUSTED_PROXY_IPS',
  'WALLET_SERVICE_TOKEN',
  'OTP_HASH_KEY',
  'OTA_SERVICE_TOKEN',
  'SEED_ADMIN_EMAIL',
  'SEED_ADMIN_PASSWORD',
  'CRYPTO_PROVIDER_API_KEY',
  'CRYPTO_PROVIDER_BASE_URL',
  'CRYPTO_WEBHOOK_SECRET',
  'FIAT_PROVIDER_API_KEY',
  'FIAT_PROVIDER_BASE_URL',
  'FIAT_WEBHOOK_SECRET',
  'CRYPTO_CONFIRMATIONS',
  'PAYOUT_API_URL',
  'PAYOUT_API_TOKEN',
  'S3_ENDPOINT',
  'S3_BUCKET',
  'S3_KEY',
  'S3_SECRET',
  'CDN_BASE_URL',
  'APK_DOWNLOAD_URL',
  'OTA_MIN_NATIVE_VERSION',
  'VITE_APP_VERSION',
  'VITE_API_URL',
  'VITE_REALTIME_URL',
  'VITE_REALTIME_PATH',
  'GP_IMAGE_TAG',
  'GP_RELEASE_ID',
];

const PRODUCTION_EXTRA_REQUIRED = [
  'BACKUP_ENCRYPTION_PASSPHRASE',
  'BACKUP_S3_BUCKET',
  'GRAFANA_ADMIN_PASSWORD',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASSWORD',
  'ALERT_EMAIL',
  'ALERT_WEBHOOK_URL',
];

const REQUIRED = {
  local: COMMON_REQUIRED,
  test: COMMON_REQUIRED,
  staging: DEPLOY_REQUIRED,
  production: [...DEPLOY_REQUIRED, ...PRODUCTION_EXTRA_REQUIRED],
};

// Optional keys we still format-check when present. Everything else in the
// ambient process environment is ignored so output stays GP-specific.
const OPTIONAL_VALIDATED_KEYS = [
  'SUPPORT_URL',
  'NGINX_CERTS_DIR',
  'GP_DB_ADMIN_URL',
  'GP_IMAGE_REGISTRY',
  'GP_DEPLOY_TIMESTAMP',
  'REDIS_PASSWORD',
  'WITHDRAW_REVIEW_THRESHOLD',
  'OTA_INTERNAL_URL',
  'OTA_MANDATORY',
  'OTA_UPLOAD_COMMAND',
  'APP_ID',
  'APP_NAME',
  'PROMETHEUS_RETENTION',
];

// Keys whose values are credentials. They get extra scrutiny in staging and
// production: a copy of a local example must never unlock a deployed system.
const SECRET_KEYS = [
  'POSTGRES_PASSWORD',
  'SERVICE_TOKEN',
  'WALLET_SERVICE_TOKEN',
  'JWT_ACCESS_SECRET',
  'JWT_REFRESH_SECRET',
  'ADMIN_JWT_SECRET',
  'OTP_HASH_KEY',
  'OTA_SERVICE_TOKEN',
  'SEED_ADMIN_PASSWORD',
  'CRYPTO_PROVIDER_API_KEY',
  'CRYPTO_WEBHOOK_SECRET',
  'FIAT_PROVIDER_API_KEY',
  'FIAT_WEBHOOK_SECRET',
  'PAYOUT_API_TOKEN',
  'S3_KEY',
  'S3_SECRET',
  'BACKUP_ENCRYPTION_PASSPHRASE',
  'GRAFANA_ADMIN_PASSWORD',
  'SMTP_PASSWORD',
];

// Literal development values from .env.example and generated local stacks.
// Comparison is value-only; the values themselves are never printed.
const KNOWN_DEV_SECRETS = new Set([
  'gaming',
  'gp_dev_password',
  'dev-postgres-password-change-me',
  'dev-internal-service-token-change-me',
  'dev-wallet-service-token-change-me',
  'dev-access-secret-change-me',
  'dev-refresh-secret-change-me',
  'dev-admin-secret-change-me',
  'dev-otp-hmac-key-change-me',
  'local-otp-hmac-key-0123456789abcdef',
  'replace-with-provider-crypto-hmac-secret',
  'replace-with-provider-fiat-hmac-secret',
  'replace-with-payout-adapter-token',
  'replace-with-ota-service-token',
  'minioadmin',
  'changemeadmin123!',
]);

const PLACEHOLDER =
  /(REPLACE[\s_-]*WITH|REPLACE_ME|CHANGE[\s_-]*ME|PLACEHOLDER|TODO|FIXME|<[^>]+>|X{4,}|Y{4,}|\byour[\s_-]*(domain|host|key|secret|password|token|value)\b)/i;
const DEV_SHAPED = /^(dev|local|test|staging)[\s_-]/i;
const EXAMPLE_HOST = /(^|\.)(example\.(com|org|net)|localhost|test|invalid|internal)$/i;

const PUBLIC_HTTPS_KEYS = [
  'APP_URL',
  'API_URL',
  'ADMIN_URL',
  'LANDING_URL',
  'CDN_BASE_URL',
  'S3_ENDPOINT',
  'CRYPTO_PROVIDER_BASE_URL',
  'FIAT_PROVIDER_BASE_URL',
  'PAYOUT_API_URL',
  'ALERT_WEBHOOK_URL',
  'VITE_API_URL',
];
const WS_KEYS = ['WS_URL', 'VITE_REALTIME_URL'];

function parseDotEnv(text) {
  const out = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const withoutExport = line.startsWith('export ') ? line.slice(7) : line;
    const eq = withoutExport.indexOf('=');
    if (eq < 1) continue;
    const key = withoutExport.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = withoutExport.slice(eq + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
      if (
        withoutExport
          .slice(eq + 1)
          .trim()
          .startsWith('"')
      ) {
        value = value.replace(/\\n/g, '\n').replace(/\\"/g, '"');
      }
    }
    out[key] = value;
  }
  return out;
}

function isUrlLike(key) {
  if (key === 'CORS_ORIGIN') return false;
  // S3_ENDPOINT is an object-storage URL even though its name has no _URL.
  return (
    key === 'DATABASE_URL' ||
    key === 'GP_DB_ADMIN_URL' ||
    key === 'REDIS_URL' ||
    key === 'S3_ENDPOINT' ||
    key.endsWith('_URL')
  );
}

function allowedProtocols(key) {
  if (key === 'DATABASE_URL' || key === 'GP_DB_ADMIN_URL') return ['postgres:', 'postgresql:'];
  if (key === 'REDIS_URL') return ['redis:', 'rediss:'];
  if (WS_KEYS.includes(key)) return ['ws:', 'wss:', 'http:', 'https:'];
  return ['http:', 'https:'];
}

function safeUrl(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function ipLike(host) {
  return /^\[?[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+\]?$/.test(host) || host.includes(':');
}

function main() {
  const args = process.argv.slice(2);
  const modeArg = args[0] && MODES.includes(args[0].toLowerCase()) ? args[0].toLowerCase() : null;
  const mode =
    modeArg ||
    (MODES.includes((process.env.NODE_ENV || '').toLowerCase())
      ? process.env.NODE_ENV.toLowerCase()
      : 'local');
  const explicitFile =
    args.find((a) => !MODES.includes(a.toLowerCase()) && !a.startsWith('--')) || null;
  const defaultFile = mode === 'local' || mode === 'test' ? '.env' : `.env.${mode}`;

  let fileVars = {};
  let fileNote = 'process environment only';
  const fileToRead = explicitFile || defaultFile;
  try {
    fileVars = parseDotEnv(readFileSync(fileToRead, 'utf8'));
    fileNote = explicitFile ? `explicit file: ${explicitFile}` : `default file: ${defaultFile}`;
  } catch (err) {
    if (explicitFile || err?.code !== 'ENOENT') {
      console.log(`GP env validation [${mode}]`);
      console.log(`FAIL ENV_FILE - cannot read ${fileToRead}`);
      console.log('Validation FAILED: 1 error. No values were printed.');
      process.exit(1);
    }
  }

  const env = explicitFile ? { ...process.env, ...fileVars } : { ...fileVars, ...process.env };
  const strict = mode === 'staging' || mode === 'production';
  const results = [];
  const seenSecretOwners = new Map();

  const fail = (name, reason) => results.push({ name, ok: false, reason });
  const pass = (name) => results.push({ name, ok: true });

  const selected = REQUIRED[mode];
  const relevantKeys = new Set([...selected, ...OPTIONAL_VALIDATED_KEYS, ...Object.keys(fileVars)]);
  for (const key of relevantKeys) {
    const raw = env[key];
    const value = typeof raw === 'string' ? raw : '';
    const required = selected.includes(key);

    if (required && value.length === 0) {
      fail(key, 'missing or empty');
      continue;
    }
    if (!required && value.length === 0) {
      pass(key);
      continue;
    }

    const knownDevSecret =
      SECRET_KEYS.includes(key) &&
      (KNOWN_DEV_SECRETS.has(value.toLowerCase()) || DEV_SHAPED.test(value));
    // Secret keys get a more specific "development value" reason below.
    if (strict && !knownDevSecret && PLACEHOLDER.test(value)) {
      fail(key, 'placeholder value is not allowed in this mode');
      continue;
    }

    if (key === 'NODE_ENV') {
      if (value !== EXPECTED_NODE_ENV[mode]) {
        fail(key, 'must match the selected mode');
      } else {
        pass(key);
      }
      continue;
    }

    if (key === 'DOMAIN') {
      if (
        safeUrl(value) ||
        value.includes('/') ||
        value.includes('*') ||
        (strict && EXAMPLE_HOST.test(value))
      ) {
        fail(
          key,
          strict ? 'must be a real bare hostname for this environment' : 'must be a bare hostname'
        );
      } else {
        pass(key);
      }
      continue;
    }

    if (key === 'CORS_ORIGIN') {
      const origins = value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      const pieces = value.split(',').map((item) => item.trim());
      // Local/CI stacks legitimately use a wildcard origin; only deployed
      // environments require an explicit allowlist.
      if (!strict && origins.length === 1 && origins[0] === '*') {
        pass(key);
        continue;
      }
      let problem = null;
      if (origins.length === 0 || origins.length !== pieces.length) {
        problem = 'must be a comma-separated allowlist of explicit origins';
      } else if (strict && origins.some((o) => o.includes('*') || o === 'null')) {
        problem = 'wildcard and null origins are not allowed in this mode';
      } else {
        for (const origin of origins) {
          const parsed = safeUrl(origin);
          if (
            !parsed ||
            parsed.pathname !== '/' ||
            !['http:', 'https:'].includes(parsed.protocol)
          ) {
            problem = 'each entry must be an absolute http(s) origin';
            break;
          }
          if (
            strict &&
            (parsed.protocol !== 'https:' ||
              EXAMPLE_HOST.test(parsed.hostname) ||
              ipLike(parsed.hostname))
          ) {
            problem = 'each entry must be an explicit https hostname for this environment';
            break;
          }
        }
      }
      if (problem) fail(key, problem);
      else pass(key);
      continue;
    }

    if (isUrlLike(key)) {
      const parsed = safeUrl(value);
      if (!parsed || !allowedProtocols(key).includes(parsed.protocol)) {
        fail(key, 'must be an absolute URL with the expected scheme');
      } else if (strict && PUBLIC_HTTPS_KEYS.includes(key) && parsed.protocol !== 'https:') {
        fail(key, 'must use https in this mode');
      } else if (strict && WS_KEYS.includes(key) && !['wss:', 'https:'].includes(parsed.protocol)) {
        fail(key, 'must use wss:// or https:// in this mode');
      } else if (
        strict &&
        (WS_KEYS.includes(key) || PUBLIC_HTTPS_KEYS.includes(key)) &&
        (EXAMPLE_HOST.test(parsed.hostname) || ipLike(parsed.hostname))
      ) {
        fail(key, 'must use a real environment-specific hostname');
      } else {
        pass(key);
      }
      continue;
    }

    if (key === 'VITE_REALTIME_PATH') {
      if (!value.startsWith('/') || (strict && value !== '/ws')) {
        fail(key, strict ? 'must be /ws in this mode' : 'must start with /');
      } else {
        pass(key);
      }
      continue;
    }

    if (key === 'SMTP_PORT') {
      const port = Number(value);
      if (!Number.isInteger(port) || port < 1 || port > 65535)
        fail(key, 'must be a valid TCP port');
      else pass(key);
      continue;
    }

    if (key === 'OTA_MANDATORY') {
      if (!/^[01]$/.test(value)) fail(key, 'must be 0 or 1');
      else pass(key);
      continue;
    }

    if (key === 'GP_IMAGE_TAG' && mode === 'production' && value === 'latest') {
      fail(key, 'must be an immutable tag for production');
      continue;
    }

    if (SECRET_KEYS.includes(key) && strict) {
      const lower = value.toLowerCase();
      if (KNOWN_DEV_SECRETS.has(lower) || DEV_SHAPED.test(value) || PLACEHOLDER.test(value)) {
        fail(key, 'must not reuse a known development value');
      } else if (value.length < 32) {
        fail(key, 'must be at least 32 characters');
      } else if (/^(.)\1+$/.test(value)) {
        fail(key, 'must not be a repeated-character value');
      } else {
        const owner = seenSecretOwners.get(value);
        if (owner) fail(key, 'must differ from another secret (name omitted)');
        else {
          seenSecretOwners.set(value, key);
          pass(key);
        }
      }
      continue;
    }

    pass(key);
  }

  console.log(`GP env validation [${mode}] (${fileNote})`);
  const failed = results.filter((r) => !r.ok);
  for (const result of results) {
    if (result.ok) console.log(`OK   ${result.name}`);
    else console.log(`FAIL ${result.name} - ${result.reason}`);
  }
  if (failed.length > 0) {
    console.log(`Validation FAILED: ${failed.length} error(s). No values were printed.`);
    process.exit(1);
  }
  console.log(`Validation passed: ${results.length} variable(s) checked. No values were printed.`);
}

main();

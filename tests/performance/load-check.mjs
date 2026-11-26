#!/usr/bin/env node
/**
 * Tiny HTTP load probe for local and staging only.
 *
 * Uses Node's built-in fetch; no dependencies are installed. Defaults are
 * deliberately conservative (2 RPS for 10 seconds against /health). Do not
 * point this at production: uncontrolled load is forbidden. The guard below
 * refuses non-local targets unless ALLOW_PROD_LOAD=1 is set with approval.
 */
import process from 'node:process';

const HELP = `Usage: node tests/performance/load-check.mjs

Environment:
  BASE_URL            Target origin (default http://127.0.0.1:8080)
  TARGET_PATH         Path to probe (default /health)
  RPS                 Requests per second (default 2)
  DURATION_SECONDS    Test duration (default 10)
  REQUEST_TIMEOUT_MS  Per-request timeout (default 3000)
  MAX_ERROR_RATE      Fail the check above this rate (default 0.05)
  ALLOW_PROD_LOAD=1   Required for non-local hosts; needs written approval
`;

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write(HELP);
  process.exit(0);
}

const BASE_URL = process.env.BASE_URL ?? 'http://127.0.0.1:8080';
const TARGET_PATH = process.env.TARGET_PATH ?? '/health';
const RPS = Number(process.env.RPS ?? '2');
const DURATION_SECONDS = Number(process.env.DURATION_SECONDS ?? '10');
const REQUEST_TIMEOUT_MS = Number(process.env.REQUEST_TIMEOUT_MS ?? '3000');
const MAX_ERROR_RATE = Number(process.env.MAX_ERROR_RATE ?? '0.05');
const allowProd = process.env.ALLOW_PROD_LOAD === '1';

function parseOrigin(raw) {
  const parsed = new URL(raw);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('BASE_URL must be an http(s) URL');
  }
  return parsed;
}

function isLocalHost(hostname) {
  const host = hostname.toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.localhost') ||
    host.endsWith('.test') ||
    host.endsWith('.local')
  );
}

function checkConfig() {
  if (![RPS, DURATION_SECONDS, REQUEST_TIMEOUT_MS, MAX_ERROR_RATE].every(Number.isFinite)) {
    throw new Error('RPS, DURATION_SECONDS, REQUEST_TIMEOUT_MS and MAX_ERROR_RATE must be numbers');
  }
  if (RPS <= 0 || DURATION_SECONDS <= 0 || REQUEST_TIMEOUT_MS <= 0) {
    throw new Error('RPS, DURATION_SECONDS and REQUEST_TIMEOUT_MS must be positive');
  }
  if (MAX_ERROR_RATE < 0 || MAX_ERROR_RATE > 1) {
    throw new Error('MAX_ERROR_RATE must be between 0 and 1');
  }

  const origin = parseOrigin(BASE_URL);
  const local = isLocalHost(origin.hostname);
  if (!local && !allowProd) {
    // eslint-disable-next-line no-console
    console.error(
      `Refusing to load-test non-local host "${origin.host}". ` +
        'Use a local/staging target, or set ALLOW_PROD_LOAD=1 only with written approval.'
    );
    process.exit(2);
  }
  if (!local && allowProd) {
    // eslint-disable-next-line no-console
    console.warn(
      `WARNING: load test explicitly allowed against "${origin.host}". Keep RPS low and stop on alert.`
    );
  }
  return origin;
}

function percentile(sorted, fraction) {
  if (sorted.length === 0) return 0;
  const index = Math.max(0, Math.ceil(fraction * sorted.length) - 1);
  return sorted[index];
}

async function main() {
  const origin = checkConfig();
  const base = `${origin.origin}${origin.pathname.replace(/\/$/, '')}/`;
  const target = new URL(TARGET_PATH.replace(/^\//, ''), base).toString();
  const totalPlanned = Math.floor(RPS * DURATION_SECONDS);
  const intervalMs = 1000 / RPS;
  const endAt = performance.now() + DURATION_SECONDS * 1000;

  const latencies = [];
  const statusCounts = new Map();
  const inFlight = new Set();
  let failed = 0;

  const fire = () => {
    const startedAt = performance.now();
    const request = fetch(target, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
      .then(async (response) => {
        await response.arrayBuffer();
        statusCounts.set(response.status, (statusCounts.get(response.status) ?? 0) + 1);
        if (!response.ok) failed += 1;
      })
      .catch(() => {
        failed += 1;
      })
      .finally(() => {
        latencies.push(performance.now() - startedAt);
        inFlight.delete(request);
      });
    inFlight.add(request);
  };

  // eslint-disable-next-line no-console
  console.log(
    `Probing ${target} at ${RPS} RPS for ${DURATION_SECONDS}s (max ${totalPlanned} requests)`
  );

  while (performance.now() < endAt) {
    fire();
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  await Promise.allSettled([...inFlight]);

  latencies.sort((a, b) => a - b);
  const total = latencies.length;
  const errorRate = total === 0 ? 1 : failed / total;
  const summary = {
    target,
    requests: total,
    durationSeconds: DURATION_SECONDS,
    rps: RPS,
    p50Ms: Number(percentile(latencies, 0.5).toFixed(1)),
    p95Ms: Number(percentile(latencies, 0.95).toFixed(1)),
    p99Ms: Number(percentile(latencies, 0.99).toFixed(1)),
    errorRate: Number(errorRate.toFixed(4)),
    statusCounts: Object.fromEntries([...statusCounts.entries()].sort((a, b) => a[0] - b[0])),
  };

  // eslint-disable-next-line no-console
  console.log(JSON.stringify(summary, null, 2));

  if (errorRate > MAX_ERROR_RATE) {
    // eslint-disable-next-line no-console
    console.error(`Error rate ${summary.errorRate} exceeds MAX_ERROR_RATE ${MAX_ERROR_RATE}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

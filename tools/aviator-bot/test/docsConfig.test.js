'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const ROOT = join(__dirname, '..');
const read = (name) => readFileSync(join(ROOT, name), 'utf8');

test('game settings and payout selectors are environment-overridable', () => {
  const output = execFileSync(process.execPath, [
    '-e',
    "const c = require('./util/config'); console.log(JSON.stringify(c.GAME)); console.log(c.SELECTORS.GAME.CASHOUT_PAYOUT);"
  ], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      BOT_GAME_POLLING_INTERVAL_MS: '250',
      BOT_GAME_HISTORY_SIZE: '5',
      BOT_MULTIPLIER_THRESHOLD: '1.75',
      BOT_CASHOUT_PAYOUT_SELECTOR: '.confirmed-payout'
    }
  });

  const [game, payout] = output.trim().split('\n');
  assert.deepEqual(JSON.parse(game), {
    POLLING_INTERVAL: 250,
    MULTIPLIER_THRESHOLD: 1.75,
    HISTORY_SIZE: 5
  });
  assert.equal(payout, '.confirmed-payout');
});

test('database credentials are read from the documented environment variables', () => {
  const output = execFileSync(process.execPath, [
    '-e', "const c = require('./util/config'); console.log(JSON.stringify(c.DATABASE));"
  ], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      DATABASE_HOST: 'db.internal',
      DATABASE_USER: 'bot',
      DATABASE_PASSWORD: 'secret',
      DATABASE_NAME: 'telemetry'
    }
  });

  assert.deepEqual(JSON.parse(output), {
    host: 'db.internal',
    user: 'bot',
    password: 'secret',
    database: 'telemetry'
  });
});

test('invalid numeric environment values fail fast', () => {
  assert.throws(() => execFileSync(process.execPath, [
    '-e', "require('./util/config')"
  ], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      BOT_GAME_POLLING_INTERVAL_MS: '-1'
    }
  }), error => /must be a positive integer/.test(String(error.stderr)));
});

test('BOT_MULTIPLIER_THRESHOLD feeds the preset average threshold', () => {
  const output = execFileSync(process.execPath, [
    '-e',
    "const c = require('./util/config'); console.log(c.BETTING_STRATEGIES.MODERATE.averageMultiplierThreshold)"
  ], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      BOT_MULTIPLIER_THRESHOLD: '1.75',
      BOT_AVERAGE_MULTIPLIER_THRESHOLD: ''
    }
  });

  assert.equal(output.trim(), '1.75');
});

test('OpenAPI document describes CLI-only behavior', () => {
  const spec = read('openapi.yaml');
  assert.match(spec, /^paths:\s*\{\}\s*$/m);
  assert.match(spec, /x-cli:/);
  assert.doesNotMatch(spec, /\/strategy:/);
  assert.doesNotMatch(spec, /\/control\/start:/);
});

test('.env.example documents strategy and cash-out confirmation settings', () => {
  const env = read('.env.example');
  for (const name of [
    'BOT_STRATEGY',
    'BOT_GAME_POLLING_INTERVAL_MS',
    'BOT_CASHOUT_PAYOUT_SELECTOR',
    'BOT_CASHOUT_STAKE_SELECTOR',
    'BOT_MAX_CONSECUTIVE_LOSSES',
    'BOT_MAX_TRADES'
  ]) {
    assert.match(env, new RegExp(`^${name}=`, 'm'), `${name} missing`);
  }
});

test('package scripts, entry point and Node engine are aligned', () => {
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.engines.node, '>=22');
  assert.equal(pkg.scripts.test, 'node --test');
  assert.equal(pkg.scripts.lint, 'node scripts/lint.js');
  assert.equal(lock.packages[''].engines.node, '>=22');
});

test('Docker and workflows use Node 22 and lint the bot', () => {
  assert.match(read('Dockerfile'), /^FROM node:22-slim$/m);

  const workflowsDir = join(ROOT, '..', '..', '.github', 'workflows');
  for (const name of ['android.yml', 'ci.yml', 'deploy.yml', 'deploy-k8s.yml', 'imported-extensions.yml', 'ota.yml']) {
    const workflow = readFileSync(join(workflowsDir, name), 'utf8');
    assert.doesNotMatch(workflow, /node-version:\s*20\b/, `${name} still uses Node 20`);
  }

  const imported = readFileSync(join(workflowsDir, 'imported-extensions.yml'), 'utf8');
  assert.match(imported, /- run: npm test\s*\n\s*- run: npm run lint/);
});

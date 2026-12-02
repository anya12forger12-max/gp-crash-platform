#!/usr/bin/env node
/**
 * Offline seed-to-round replay verifier.
 *
 * Given a published commitment (SHA-256 of the server seed) and a later seed
 * reveal, it recomputes the crash point and reports both halves of the proof:
 *   - the hash that could have been visible before betting closed;
 *   - the seed tuple that could only be checked after the crash reveal.
 *
 * No wallet, no network, no services. Optional committedAt/crashedAt/
 * revealedAt fields are evidence captured by a caller; an offline script cannot
 * independently prove when a value was published.
 */
import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { crashCentsToDisplay, resolveFairness } from './fairness-local.mjs';

const HELP = `Usage:
  node tests/performance/replay-verifier.mjs --fixture path/to/fixture.json
  node tests/performance/replay-verifier.mjs --seed SERVER_SEED --hash COMMITMENT \\
    --client-seed CLIENT_SEED --nonce N --crash-point X.XX [--house-edge E]

A fixture may be a single object or an array. Accepted keys:
  serverSeed|seed, hash|serverSeedHash|server_hash|commitment,
  clientSeed|client_seed, nonce, crashPoint|crash_point, houseEdge|house_edge,
  roundId|round_id, committedAt|committed_at, crashedAt|crashed_at,
  revealedAt|revealed_at.

No network calls and no wallet operations are performed.
`;

function parseArgs(argv) {
  const allowed = new Set([
    '--fixture', '--seed', '--hash', '--client-seed', '--nonce',
    '--crash-point', '--house-edge', '--mode',
  ]);
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!allowed.has(flag)) throw new Error(`Unknown option ${JSON.stringify(flag)}; use --help`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`Option ${flag} needs a value`);
    }
    out[flag] = value;
    i += 1;
  }
  return out;
}

function firstDefined(source, keys) {
  for (const key of keys) {
    if (source[key] !== undefined && source[key] !== null) return source[key];
  }
  return undefined;
}

function normalize(input) {
  return {
    roundId: firstDefined(input, ['roundId', 'round_id']) ?? null,
    serverSeed: firstDefined(input, ['serverSeed', 'seed']),
    providedHash: firstDefined(input, ['providedHash', 'hash', 'serverSeedHash', 'server_seed_hash', 'server_hash', 'commitment']),
    clientSeed: firstDefined(input, ['clientSeed', 'client_seed']),
    nonce: firstDefined(input, ['nonce']),
    providedCrashPoint: firstDefined(input, ['providedCrashPoint', 'crashPoint', 'crash_point']),
    houseEdge: firstDefined(input, ['houseEdge', 'house_edge']) ?? '0.01',
    committedAt: firstDefined(input, ['committedAt', 'committed_at']) ?? null,
    crashedAt: firstDefined(input, ['crashedAt', 'crashed_at']) ?? null,
    revealedAt: firstDefined(input, ['revealedAt', 'revealed_at']) ?? null,
  };
}

function crashPointToCents(raw) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(raw));
  if (!match) throw new Error(`crashPoint must have at most two decimals, got ${JSON.stringify(raw)}`);
  return BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
}

function timeOrder(round) {
  const { committedAt, crashedAt, revealedAt } = round;
  if (!committedAt || !revealedAt) {
    return {
      checked: false,
      valid: null,
      note: 'Supply committedAt/revealedAt in the fixture to check captured ordering.',
    };
  }
  const committed = Date.parse(committedAt);
  const revealed = Date.parse(revealedAt);
  if (!Number.isFinite(committed) || !Number.isFinite(revealed)) {
    return { checked: true, valid: false, note: 'committedAt/revealedAt must be ISO timestamps.' };
  }
  const crashTime = crashedAt ? Date.parse(crashedAt) : null;
  const crashValid = crashTime === null || Number.isFinite(crashTime);
  // A commitment captured after the crash would let a client claim a hash was
  // visible before betting closed even though the outcome was already known.
  // Require the full ordering when crashedAt was supplied.
  const valid =
    committed <= revealed &&
    crashValid &&
    (crashTime === null || (committed <= crashTime && crashTime <= revealed));
  return {
    checked: true,
    valid,
    committedAt,
    crashedAt,
    revealedAt,
    note: crashTime === null
      ? 'Commitment must not be later than reveal; crashedAt was not supplied.'
      : 'Commitment <= crash <= reveal in the captured evidence.',
  };
}

async function verifyOne(fairness, raw) {
  const round = normalize(raw);
  for (const [key, value] of [
    ['serverSeed', round.serverSeed], ['hash', round.providedHash],
    ['clientSeed', round.clientSeed], ['nonce', round.nonce],
    ['crashPoint', round.providedCrashPoint],
  ]) {
    if (value === undefined || value === '') throw new Error(`Missing required field: ${key}`);
  }
  if (!Number.isSafeInteger(Number(round.nonce)) || Number(round.nonce) < 0) {
    throw new Error(`nonce must be a non-negative integer, got ${JSON.stringify(round.nonce)}`);
  }

  const recomputedHash = fairness.sha256Hex(String(round.serverSeed));
  const commitmentMatches = recomputedHash === String(round.providedHash);
  const computedCents = fairness.computeCrashCents(
    String(round.serverSeed),
    String(round.clientSeed),
    Number(round.nonce),
    String(round.houseEdge)
  );
  const providedCents = crashPointToCents(round.providedCrashPoint);
  const revealMatches = computedCents === providedCents;
  const order = timeOrder(round);
  const pass = commitmentMatches && revealMatches && order.valid !== false;

  return {
    roundId: round.roundId,
    pass,
    preCrashVisibility: {
      providedHash: String(round.providedHash),
      recomputedHash,
      matches: commitmentMatches,
      note: 'A hash equal to SHA-256(serverSeed) could be published before the seed was known.',
    },
    postCrashReveal: {
      serverSeed: String(round.serverSeed),
      clientSeed: String(round.clientSeed),
      nonce: Number(round.nonce),
      houseEdge: String(round.houseEdge),
      providedCrashPoint: crashCentsToDisplay(providedCents),
      recomputedCrashPoint: crashCentsToDisplay(computedCents),
      matches: revealMatches,
      note: 'Recomputation is only possible after the plaintext seed tuple is revealed.',
    },
    capturedTimeOrder: order,
  };
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(HELP);
    return;
  }
  const args = parseArgs(argv);
  if (args['--fixture'] && Object.keys(args).length > 1) {
    throw new Error('Use either --fixture or CLI fields, not both');
  }

  let inputs;
  if (args['--fixture']) {
    const text = await readFile(args['--fixture'], 'utf8');
    const parsed = JSON.parse(text);
    inputs = Array.isArray(parsed) ? parsed : [parsed];
  } else {
    inputs = [{
      serverSeed: args['--seed'],
      providedHash: args['--hash'],
      clientSeed: args['--client-seed'],
      nonce: args['--nonce'],
      providedCrashPoint: args['--crash-point'],
      houseEdge: args['--house-edge'] ?? '0.01',
    }];
  }

  const fairness = await resolveFairness(args['--mode'] ?? process.env.FAIRNESS_MODE ?? 'auto');
  const rounds = [];
  for (const input of inputs) rounds.push(await verifyOne(fairness, input));
  const pass = rounds.every((round) => round.pass);
  process.stdout.write(`${JSON.stringify({
    deterministic: true,
    network: false,
    wallet: false,
    formulaSource: fairness.formulaSource,
    fixture: args['--fixture'] ?? null,
    rounds,
    pass,
  }, null, 2)}\n`);
  if (!pass) process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});

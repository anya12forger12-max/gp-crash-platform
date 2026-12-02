#!/usr/bin/env node
/**
 * Deterministic million-round RTP simulation for the crash game.
 *
 * Offline only: no HTTP, no Redis, no Postgres, no wallet, no real bets.
 * Fixed seed derivation makes the run byte-for-byte reproducible. The default
 * 1,000,000-round run is the acceptance run; smaller --rounds values are smoke
 * checks and are labelled as such in the JSON report.
 */
import { createHash } from 'node:crypto';
import process from 'node:process';
import { crossCheckLocalAgainstSource, resolveFairness } from './fairness-local.mjs';

const HELP = `Usage: node tests/performance/rtp-simulation.mjs [--options]

Options:
  --rounds N          Total simulated rounds (default 1000000; smaller = smoke only)
  --target M          Fixed cash-out target multiplier (default 2.00)
  --house-edge E      Configured house edge (default from shared-types, else 0.01)
  --mode MODE         auto | source | local (default auto; env FAIRNESS_MODE)
  --help              Show this help

Environment aliases: ROUNDS, TARGET_MULTIPLIER, HOUSE_EDGE, FAIRNESS_MODE.
Evidence: redirect stdout to a file; the report contains no timestamps so the
same options produce the same output. No network calls are made.
`;

const ACCEPTANCE_ROUNDS = 1_000_000;
const STAGES = [10_000, 100_000, ACCEPTANCE_ROUNDS];
// Unit-safe tolerances on |observedRTP - theoreticalRTP| for this deterministic
// seed stream. They are intentionally wider than sampling noise at each stage,
// but tight enough to catch a formula or house-edge regression.
const TOLERANCE = { 10_000: 0.03, 100_000: 0.015, 1_000_000: 0.006 };
const SMOKE_TOLERANCE = 0.03;

function parseArgs(argv) {
  const allowed = new Set(['--rounds', '--target', '--house-edge', '--mode']);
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

function targetToCents(raw) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(raw));
  if (!match) throw new Error(`Target must have at most two decimals, got ${JSON.stringify(raw)}`);
  return BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
}

function round6(value) {
  return Number(value.toFixed(6));
}

function stagesFor(total) {
  const unique = [...new Set([...STAGES.filter((n) => n <= total), total])].sort((a, b) => a - b);
  return unique;
}

function toleranceFor(stage) {
  return stage === ACCEPTANCE_ROUNDS ? TOLERANCE[ACCEPTANCE_ROUNDS] : TOLERANCE[stage] ?? SMOKE_TOLERANCE;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(HELP);
    return;
  }
  const args = parseArgs(argv);
  const mode = args['--mode'] ?? process.env.FAIRNESS_MODE ?? 'auto';
  const fairness = await resolveFairness(mode);
  const houseEdge = args['--house-edge'] ?? process.env.HOUSE_EDGE ?? fairness.houseEdgeDefault;
  const targetCents = targetToCents(args['--target'] ?? process.env.TARGET_MULTIPLIER ?? '2.00');
  const totalRounds = Number(args['--rounds'] ?? process.env.ROUNDS ?? ACCEPTANCE_ROUNDS);

  if (!Number.isSafeInteger(totalRounds) || totalRounds < 1 || totalRounds > ACCEPTANCE_ROUNDS) {
    throw new Error(`--rounds must be an integer between 1 and ${ACCEPTANCE_ROUNDS}`);
  }
  if (targetCents < 100n) throw new Error('Target multiplier must be at least 1.00');

  const crossCheck = crossCheckLocalAgainstSource(fairness, houseEdge);
  // A null cross-check means the local reimplementation was used without the
  // production fairness module. That is useful evidence, but it must never be
  // reported as a matched formula or as a passing acceptance gate.
  const crossCheckPassed = crossCheck?.matched === true;
  const theoreticalRtp = 1 - Number(houseEdge);
  const stages = stagesFor(totalRounds);
  const stageIndex = new Map(stages.map((stage, index) => [stage, index]));
  const records = [];
  let wins = 0n;

  // One deterministic server seed per round, matching the "fresh seed per round"
  // contract. The client seed and nonce are fixed inputs to keep the stream
  // reproducible; this is not a player bet and credits nothing.
  for (let round = 1; round <= totalRounds; round += 1) {
    const serverSeed = createHash('sha256').update(`gp-rtp-sim/v1:${round}`).digest('hex');
    const crashCents = fairness.computeCrashCents(serverSeed, 'rtp-sim-client', round, houseEdge);
    if (crashCents >= targetCents) wins += 1n;

    if (stageIndex.has(round)) {
      const observedRtp = Number(wins * targetCents) / Number(BigInt(round) * 100n);
      const deviation = theoreticalRtp - observedRtp;
      const absDeviation = Math.abs(deviation);
      const tolerance = toleranceFor(round);
      const previous = records[records.length - 1];
      records.push({
        rounds: round,
        wins: Number(wins),
        observedRtp: round6(observedRtp),
        theoreticalRtp: round6(theoreticalRtp),
        houseEdgeDeviation: round6(deviation),
        absDeviation: round6(absDeviation),
        deltaFromPriorRtp: previous ? round6(observedRtp - previous.observedRtp) : null,
        tolerance,
        withinTolerance: absDeviation <= tolerance,
      });
    }
  }

  const first = records[0];
  const last = records[records.length - 1];
  const pass = crossCheckPassed && records.every((record) => record.withinTolerance);
  const report = {
    deterministic: true,
    network: false,
    wallet: false,
    acceptanceRun: totalRounds === ACCEPTANCE_ROUNDS,
    rounds: totalRounds,
    targetMultiplier: (Number(targetCents) / 100).toFixed(2),
    houseEdge: String(houseEdge),
    formulaSource: fairness.formulaSource,
    formulaCrossCheck: crossCheck,
    formulaCrossCheckPassed: crossCheckPassed,
    stages: records,
    convergence: {
      deviations: records.map((r) => ({ rounds: r.rounds, absDeviation: r.absDeviation })),
      deviationShrunkFromFirstStage: records.length > 1 ? last.absDeviation < first.absDeviation : null,
      finalDeviation: last.absDeviation,
      note: 'Convergence is reported, not separately gated; each stage has its own tolerance.',
    },
    pass,
  };

  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!pass) process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});

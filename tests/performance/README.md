# Performance checks

**These scripts are evidence generators, not proof of production readiness.**
Nothing here deploys, moves money, opens a wallet, or contacts a remote service.
A passing run is one input to a release decision; the legal, provisioning and
operational gates in [DEPLOYMENT_REPORT.md](../../DEPLOYMENT_REPORT.md) and
[PROVISIONING.md](../../docs/PROVISIONING.md) still apply. The platform remains
**not deployed / NO-GO**.

## Scripts

| Script | Purpose | Network? |
|---|---|---|
| [`load-check.mjs`](load-check.mjs) | Conservative HTTP probe for a local/approved staging target | Yes, only to the explicit target |
| [`rtp-simulation.mjs`](rtp-simulation.mjs) | Deterministic 10k/100k/1M crash RTP convergence check | No |
| [`replay-verifier.mjs`](replay-verifier.mjs) | Seed commitment → reveal → crash-point replay check | No |
| [`fairness-local.mjs`](fairness-local.mjs) | Shared adapter: imports the real fairness source when possible, otherwise the documented local reimplementation | No |
| [`fixtures/replay.example.json`](fixtures/replay.example.json) | Synthetic fixture with a known hash and crash point (timestamps are illustrative, not real events) | No |

## Conservative HTTP probe

[`load-check.mjs`](load-check.mjs) uses Node's built-in `fetch` and has no
dependencies:

```bash
node tests/performance/load-check.mjs
BASE_URL=http://127.0.0.1:8080 RPS=2 DURATION_SECONDS=10 node tests/performance/load-check.mjs
node tests/performance/load-check.mjs --help
```

Defaults: `BASE_URL=http://127.0.0.1:8080`, `TARGET_PATH=/health`, `RPS=2`,
`DURATION_SECONDS=10`, `REQUEST_TIMEOUT_MS=3000`, `MAX_ERROR_RATE=0.05`.
It reports `p50Ms`, `p95Ms`, `p99Ms`, `errorRate` and status counts as JSON,
and exits non-zero if the error rate exceeds the threshold.

The guard refuses non-local hosts (anything other than loopback, `localhost`,
`.localhost`, `.test` or `.local`) unless `ALLOW_PROD_LOAD=1` is set. Setting
that flag is not approval by itself: uncontrolled or unannounced production
load is forbidden. Use a staging environment and coordinate with the on-call
owner before raising `RPS` or duration.

## Deterministic RTP simulation

The 1,000,000-round run is the acceptance run. It derives one server seed per
round from a fixed SHA-256 stream, applies a flat 1-unit stake with a fixed
2.00x cash-out target, and reports observed RTP
(`wins × 2.00 / rounds`), signed house-edge deviation
(`(1 − houseEdge) − observedRTP`), and convergence at 10k/100k/1M rounds.

```bash
node tests/performance/rtp-simulation.mjs
node tests/performance/rtp-simulation.mjs --mode source > /tmp/rtp-source.json
# Evidence only: exits 1 because there is no production-formula cross-check.
FAIRNESS_MODE=local node tests/performance/rtp-simulation.mjs > /tmp/rtp-local.json
node tests/performance/rtp-simulation.mjs --rounds 100000 --target 2.00 --house-edge 0.01
node tests/performance/rtp-simulation.mjs --help
```

Options: `--rounds N` (default 1000000; smaller values are labelled smoke
checks), `--target M` (default 2.00), `--house-edge E` (default from
`packages/shared-types/src/fairness.ts`, else 0.01), `--mode auto|source|local`
(default `auto`). Environment aliases: `ROUNDS`, `TARGET_MULTIPLIER`,
`HOUSE_EDGE`, `FAIRNESS_MODE`.

Tolerances on absolute deviation are **0.03 at 10k, 0.015 at 100k and 0.006
at 1M rounds**. Any stage above its tolerance, a local-vs-source vector
mismatch, or a run with no source cross-check sets exit code 1. Convergence is
reported (`deviationShrunkFromFirstStage`) but is not separately gated. The
report has no timestamps, so identical options produce identical output.
`--rounds` below 1M uses the 0.03 tolerance and is not an acceptance run.

**Formula provenance.** In `auto`/`source` mode the script imports
`packages/shared-types/src/fairness.ts` directly (Node 22.18+ type stripping; a
resolver shim maps its `./money.js` import to `./money.ts`) or a compiled
`dist/fairness.js` if present. It cross-checks four fixed vectors against the
local implementation. On Node 20 or if the source cannot be imported, `auto`
falls back to the local BigInt reimplementation and prints that caveat in
`formulaSource`; `source` mode fails rather than silently falling back. A
local-only run reports `formulaCrossCheckPassed: false` and `pass: false`: it is
evidence, not an acceptance result. The local reimplementation uses integer
cents and BigInt bit math for the HMAC →
first-52-bits → floor-to-2dp formula; it is evidence-only, not the production
module. Money is never represented as a binary float in the calculation; the
`number` conversions in the report are for display only.

## Seed-to-round replay verifier

[`replay-verifier.mjs`](replay-verifier.mjs) recomputes
`SHA-256(serverSeed)` to check the pre-bet commitment, then recomputes the
crash point from the revealed `serverSeed`, `clientSeed` and `nonce`. It exits
non-zero on a hash mismatch, a crash-point mismatch or invalid captured time
ordering. When all three timestamps are supplied, the captured ordering must be
`committedAt <= crashedAt <= revealedAt`; a commitment captured after the crash
is rejected.

```bash
node tests/performance/replay-verifier.mjs --fixture tests/performance/fixtures/replay.example.json
node tests/performance/replay-verifier.mjs \
  --seed demo-server-seed-001 \
  --hash da98199e59418c60be63be88096e53cf965b5e99d6486c0283f76f590350cf19 \
  --client-seed demo-client-seed --nonce 1 --crash-point 2.43
node tests/performance/replay-verifier.mjs --help
```

A fixture can be one object or an array. Required fields: seed (`serverSeed` or
`seed`), hash (`hash`, `serverSeedHash` or `commitment`), `clientSeed`, `nonce`,
`crashPoint`; `houseEdge` defaults to 0.01. Optional `roundId`, `committedAt`,
`crashedAt` and `revealedAt` are checked for `commitment ≤ crash ≤ reveal` when
supplied. A matching hash demonstrates that a commitment *could* have been
published before the seed was known; temporal ordering is only as trustworthy
as the evidence that captured those timestamps. An offline script cannot prove
publication time by itself.

## Browser metrics: LCP, INP, CLS

The HTTP probe does not measure perceived page speed. Collect Core Web Vitals
from a browser, locally or on staging:

- Use Chrome DevTools Performance panel or Lighthouse against the built app.
- In Playwright/Chromium, inject a `PerformanceObserver` before navigation and
  capture `largest-contentful-paint`, `event` (INP) and `layout-shift` entries:
  LCP is the last largest-contentful-paint entry, INP is the worst interaction
  duration, CLS is the sum of non-hard-recent layout shifts.
- Record the URL, viewport, build/release id and whether the API was stubbed;
  never compare stubbed and live results as if they were equivalent.

Suggested starting budgets for the demo client (revisit with real devices):
LCP under 2.5 s, INP under 200 ms, CLS under 0.1 at the mobile viewport.

Browser measurement is observation, not load generation. Do not use a browser
trace session to flood a production host either.

## Failure and drill evidence

Read-only runbooks for failover/compliance exercises are in
[docs/assurance/](../../docs/assurance/README.md). They are checklists and
evidence templates; no drill was executed by the assurance agent, and none
authorises a deployment. Attach generated JSON output, commands and sign-offs
there only after a separately approved exercise.

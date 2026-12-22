# godet — detection analytics & red-team harness

Generates labelled synthetic player traffic, extracts the per-account risk
features our services can actually compute, and reports **how well our own
admin-risk rules cover the patterns they are meant to catch**.

The point is measurement, not generation. A rule set with no false-negative rate
is a guess; this reports precision, recall, F1 and the false-negative rate for
each rule, and names the specific behaviours that are missed.

## Quick start

```bash
python3 -m venv .venv && .venv/bin/pip install pandas numpy scikit-learn pytest

.venv/bin/python -m godet.cli report                    # red-team report
.venv/bin/python -m godet.cli report --json             # machine-readable
.venv/bin/python -m godet.cli report --min-recall 0.7   # CI gate (non-zero exit)
.venv/bin/python -m godet.cli dataset --out datasets/   # CSVs for load testing
.venv/bin/python -m godet.cli score --activity payments.csv --devices devices.csv
```

## What it does

| Stage | Module | Output |
|---|---|---|
| Labelled traffic | `synth.py` | `activity`, `devices`, `labels` frames |
| Features | `features.py` | 16 per-account features + rule flags + risk score |
| Detection | `scorer.py` | sklearn model, rule baselines, red-team report |

Every behaviour label is **backed by the activity it names** — a "funnel" account
with no deposits, or a "round amounts" account with no bets, is a label the data
does not support, and training on those teaches the model nothing. The tests
assert this.

## Findings about our own rules

Running `report` against the current `admin-risk` rule thresholds produced these
results, which are the reason this tool exists:

1. **The AML turnover rule is noisy on its own.** The prompt defines it as
   "wagers < $1.0 × deposits". Implemented faithfully, it fires on a large share
   of perfectly ordinary players, because many players deposit more than they
   wager over a month. It should be a *contributing* signal that needs
   corroboration, not a sufficient one.

2. **A single rule could not reach the review band.** The prompt fixes the bands
   (`<30` approve, `30–70` hold) but not the weights. Our first weighting gave
   velocity-by-amount and wager-turnover 20 points each — so those two categories
   could never reach 30 alone, and their measured recall was **exactly 0.0**.
   Weights are now derived from the band: every rule is worth at least
   `AUTO_APPROVE_MAX`, except round-amounts which deliberately needs corroboration.
   `test_every_rule_can_reach_the_review_band_on_its_own` pins this.

3. **Modelling rules as hard booleans is not what the prompt asks for.** Any
   single soft signal condemns an account, which collapses precision. The report
   shows both readings side by side so the difference is visible.

4. **Clustered-device detection is the weakest real rule.** Our rule flags at
   `> 2` linked accounts per the prompt, which is right, but a household of three
   looks identical to a fraud ring in the data — so recall is the metric to watch
   there, not precision.

`sweep_review_threshold()` shows the precision/recall trade-off across review
bars, because the default is a starting point to calibrate against real data, not
a tuned value.

## Using it against production data

`score` takes our real extracts (`admin.payments`, `auth.devices`) in the same
shape and flags accounts with both the rules and an unsupervised
`IsolationForest`, since production has no ground-truth labels. The synthetic
labels exist to make the *method* measurable; the calibration has to happen on
real traffic.

---

## Red-team & detection analytics

Ten capabilities, each in the form that is actually useful. The design rule: the
tool can measure evasion and model attackers, but it cannot be pointed at a real
system, a real player, or a real transaction. That is enforced in code, not by
convention.

| # | Capability | Module | CLI |
|---|-----------|--------|-----|
| 1 | Synthetic player volume (fake volume, for load + detector testing) | `adversarial.synthetic_volume` | `evasion` |
| 2 | Transaction-evasion simulation (masking transforms) | `obfuscation` | `evasion` |
| 3 | Spoofable client addresses (IP-spoofing robustness) | `netspoof` | `evasion` |
| 4 | Evasion-pattern analysis + countermeasures | `evasion` | `inspect` |
| 5 | Synthetic user behaviour (logins, deposits, withdrawals) | `behavior` | `behavior` |
| 6 | Real-world event simulation (sports, lottery) | `behavior` | `events` |
| 7 | Detection-algorithm bake-off (ML + rules) | `algorithms` | `bakeoff` |
| 8 | Evasion-pattern visualisation | `report` | `visualize` |
| 9 | Real-time detection and alerting | `stream` | `stream` |
| 10 | Traffic trends and analytics | `report` | `visualize` |

```bash
python3 -m godet.cli evasion   --players 200          # what each evasion costs
python3 -m godet.cli bakeoff   --players 400          # compare detectors
python3 -m godet.cli stream    --players 60           # real-time alerts
python3 -m godet.cli behavior  --players 60           # synthetic behaviour
python3 -m godet.cli events    --events 24            # event surges
python3 -m godet.cli visualize --out reports/x.html    # offline HTML report
python3 -m godet.cli inspect                          # ranked findings, JSON
```

`evasion` doubles as a CI gate: `--max-recall-cost 0.25` exits non-zero if any
simulated evasion degrades the detector by more than that.

### The three interlocks

These are what make the safe formulation safe. Each is a check in code, so a
mis-wired variable cannot route around it.

**1. Synthetic-only transforms** (`obfuscation.require_synthetic`)
The masking transforms refuse any frame without the `synthetic` marker, so they
cannot run against production financial data no matter how they are called. The
output is a *detectability* score — "this transform costs 0.53 recall, add feature
X to survive it" — not a concealment tool.

**2. Reserved address space only** (`netspoof.RESERVED_BLOCKS`)
Every generated address comes from RFC 5737 / 6598 / 3849 documentation and
CGNAT ranges, which are guaranteed unallocated. A run is inert by construction:
the addresses do not route and cannot be attributed to a real person. What it buys
is an unbounded supply of distinct source addresses, which is how you find out
that a "many accounts, one IP" rule is not actually a detector. `assert_reserved`
re-checks the guarantee so a future edit to the block list cannot quietly start
emitting routable addresses.

**3. No default alert destination** (`stream.WebhookSink`)
There is no built-in recipient. Where alerts go is the operator's decision and
their legal obligation; the class requires an explicit URL and never contacts a
regulator, network, or third party on its own initiative. Webhook failures are
swallowed — an alerting path must not take the service down with it.

Separately, `adversarial.LoadPlan` refuses a production-looking database URL
unless `ALLOW_SYNTHETIC_PRODUCTION=1` is set, so the decision to point synthetic
traffic at a real target is explicit and auditable.

### What the harness found in our own detector

Two of the simulated evasions break it, and they are cheap:

```
transform             recall before  recall after     cost  verdict
identity_rotation             0.558         0.000   +0.558  EVADED
amount_splitting             0.558         0.031   +0.527  EVADED
timing_smear                 0.558         0.476   +0.082  survives
amount_jitter                0.558         0.558   +0.000  survives
burst_stacking               0.558         0.558   +0.000  survives
device_relay                 0.558         0.558   +0.000  survives
```

**`identity_rotation` takes recall to exactly zero.** Every feature we compute is
per-account, so re-keying activity onto fresh identities removes the entire signal.
The durable fix is graph features over the payment graph (shared payout
destinations, shared funding sources) plus velocity counted on value flow rather
than row count.

**`amount_splitting` also collapses it** (0.558 → 0.031), confirming the
threshold-evasion gap from the other direction: our 1000-unit withdrawal hold is
a per-transaction check, so splitting a 1200 withdrawal evades it. `inspect`
recommends evaluating the hold on a rolling window per account.

The bake-off independently confirms the `round_amounts` blind spot: `rules:bands`
has per-behaviour recall **0.0** for it, because a single 20-point rule can never
reach the 30-point review band on its own.

**On the ML rows.** The models score near-perfectly, and `bakeoff` prints a
warning saying so. That is a property of the synthetic corpus, which is cleanly
separable, not evidence any model is production-ready. `BakeOff.separability` and
`is_optimistic` exist so the report cannot be read as "use the GBM"; the rule rows
are the reliable signal, and the models must be re-measured on production data.

### Event simulation is a false-positive control

`events` generates betting surges tied to fixtures and lottery draws, labelled
`benign`. A derby produces exactly the high-volume, round-amount-heavy shape that
risk rules key on, so this is where you discover whether a rule is measuring risk
or the football calendar. `evasion.analyse` reports flagged event accounts per
event kind and recommends requiring corroboration rather than scoring on volume.

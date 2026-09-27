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

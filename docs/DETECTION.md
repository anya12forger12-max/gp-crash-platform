# Detection Harness

## Entry point

The documented detection harness entry point is:

```bash
python3 -m godet.cli evasion --players 200 --max-recall-cost 0.25
```

Run from `tools/detection/` or with `PYTHONPATH=tools/detection`.

## Stable metrics

`godet.cli evasion` emits stable metric names:

- `evasion_recall_cost_max` - worst recall degradation across all tested transforms.
- `evasion_transforms_tested` - number of evasion transforms measured.
- `evasion_transforms_evaded` - transforms with recall below survival threshold.
- `evasion_recall_cost.<transform>` - recall cost for a specific transform.
- `evasion_recall_after.<transform>` - recall after a specific transform.

Metrics are printed as `key=value` in text mode and included in `metrics` in `--json` mode.

## Threshold / CI gate

The command exits non-zero when worst recall cost exceeds the configured gate.

Threshold configuration:

- CLI: `--max-recall-cost <float>` (default `0.0`, disabled when `0`)
- Env: `GODET_MAX_RECALL_COST` or `DETECTION_MAX_RECALL_COST` overrides CLI value

Example:

```bash
GODET_MAX_RECALL_COST=0.60 python3 -m godet.cli evasion --players 200
```

## Current gate choice

The detection gate workflow uses `GODET_MAX_RECALL_COST=0.60`. This is an initial operational gate aligned with the existing CI evasion run; it catches regressions worse than the currently measured identity/amount-splitting gaps but does not treat those known gaps as pass criteria. Tighten toward `0.25` after detector hardening; record the decision in `docs/DECISIONS.md`.

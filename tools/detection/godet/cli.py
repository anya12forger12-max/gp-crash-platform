"""CLI for the detection toolkit.

    python3 -m godet.cli report            # red-team report on synthetic traffic
    python3 -m godet.cli dataset --out d/  # write CSVs for inspection / load tests
    python3 -m godet.cli report --from-postgres postgresql://...   # score real data
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import pandas as pd

from .features import build_features, rule_flags
from .scorer import isolation_forest_scores, render_report, run_red_team
from .synth import GeneratorConfig, generate


def cmd_report(args: argparse.Namespace) -> int:
    config = GeneratorConfig(n_players=args.players, days=args.days, seed=args.seed)
    data = generate(config)
    result = run_red_team(data["activity"], data["devices"], seed=args.seed)
    if args.json:
        print(
            json.dumps(
                {
                    "rules": result["rules"].as_dict(),
                    "model": result["model"].as_dict(),
                    "recall_gap_vs_rules": result["recall_gap_vs_rules"],
                },
                indent=2,
            )
        )
    else:
        print(render_report(result))

    # exit non-zero when a detector we rely on falls below the bar we set, so
    # this is usable as a CI gate rather than a report nobody reads
    if result["rules"].recall < args.min_recall:
        print(
            f"\nFAIL: admin-risk rules recall {result['rules'].recall:.2f} "
            f"< required {args.min_recall:.2f}",
            file=sys.stderr,
        )
        return 1
    return 0


def cmd_dataset(args: argparse.Namespace) -> int:
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    data = generate(GeneratorConfig(n_players=args.players, days=args.days, seed=args.seed))
    data["activity"].to_csv(out / "activity.csv", index=False)
    data["devices"].to_csv(out / "devices.csv", index=False)
    data["labels"].to_csv(out / "labels.csv", index=False)
    features = build_features(data["activity"], data["devices"])
    features.to_csv(out / "features.csv", index=False)
    rule_flags(features).to_csv(out / "rule_flags.csv", index=False)
    print(f"wrote {len(features)} accounts to {out}/")
    return 0


def cmd_score_csv(args: argparse.Namespace) -> int:
    """Score a production-shaped extract (payments/devices CSVs) without labels."""
    activity = pd.read_csv(args.activity)
    devices = pd.read_csv(args.devices)
    features = build_features(activity, devices)
    flags = rule_flags(features)
    features = features.merge(flags, on="user_id", how="left")
    # unsupervised model: there are no labels in production
    features["anomalous"] = isolation_forest_scores(features, seed=args.seed)
    features.to_csv(args.out, index=False)
    flagged = int(features["rule_flagged"].sum())
    print(f"scored {len(features)} accounts -> {args.out}")
    print(f"  admin-risk rules flagged: {flagged} ({flagged / max(1, len(features)):.2%})")
    print(f"  anomaly model flagged:     {int(features['anomalous'].sum())}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="godet", description="GP platform detection analytics")
    parser.add_argument("--seed", type=int, default=42)
    sub = parser.add_subparsers(dest="command", required=True)

    report = sub.add_parser("report", help="red-team report on synthetic traffic")
    report.add_argument("--players", type=int, default=400)
    report.add_argument("--days", type=int, default=30)
    report.add_argument("--json", action="store_true")
    report.add_argument("--min-recall", type=float, default=0.0, help="CI gate threshold")
    report.set_defaults(func=cmd_report)

    dataset = sub.add_parser("dataset", help="write the generated CSVs")
    dataset.add_argument("--out", default="datasets/synthetic")
    dataset.add_argument("--players", type=int, default=400)
    dataset.add_argument("--days", type=int, default=30)
    dataset.set_defaults(func=cmd_dataset)

    score = sub.add_parser("score", help="score a production-shaped extract (no labels)")
    score.add_argument("--activity", required=True)
    score.add_argument("--devices", required=True)
    score.add_argument("--out", default="scored.csv")
    score.set_defaults(func=cmd_score_csv)

    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())

"""CLI for the detection toolkit.

    python3 -m godet.cli report            # red-team report on synthetic traffic
    python3 -m godet.cli dataset --out d/  # write CSVs for inspection / load tests
    python3 -m godet.cli report --from-postgres postgresql://...   # score real data

Red-team / detection-analytics commands:

    python3 -m godet.cli evasion      # measure how much each evasion costs recall
    python3 -m godet.cli bakeoff      # compare detection algorithms head to head
    python3 -m godet.cli stream       # real-time scoring + alerts
    python3 -m godet.cli behavior     # synthetic login/deposit/withdraw behaviour
    python3 -m godet.cli events       # real-world event surges (false-positive control)
    python3 -m godet.cli visualize    # self-contained offline HTML report
    python3 -m godet.cli inspect      # ranked findings + countermeasures (JSON)
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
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


# ---------------------------------------------------------------------------
# Red-team / detection analytics
# ---------------------------------------------------------------------------


def _synthetic_frame(data: dict) -> pd.DataFrame:
    """Tag an activity frame as synthetic, which is what the transforms require.

    Takes the already-generated `data` rather than generating its own: the labels
    are keyed by user_id, so the frame measured against must be the same frame
    the labels were built from or every lookup misses and recall reads 0.0.
    """
    from .obfuscation import SYNTHETIC_VALUE

    df = data["activity"].copy()
    df["synthetic"] = SYNTHETIC_VALUE
    return df


def _rule_scorer(labels: dict[str, int] | None = None):
    """Score a frame of activity rows with our own risk bands.

    `build_features` aggregates to one row per *account*, so the per-account score
    has to be broadcast back onto the activity rows to stay aligned with the
    frame the transforms are measured against.
    """

    def score(frame: pd.DataFrame) -> "np.ndarray":
        from .features import build_features, risk_scores
        from .obfuscation import SYNTHETIC_VALUE

        # Use the frame's own device_id when present. Fabricating one device per
        # row here would silently make the device_relay transform a no-op and
        # report fake resistance.
        if "device_id" in frame.columns:
            devices = frame[["user_id", "device_id"]].drop_duplicates(subset=["device_id"])
        else:
            devices = (
                frame[["user_id"]]
                .drop_duplicates()
                .assign(device_id=lambda d: d["user_id"].map(lambda u: f"dev-{u}"))
            )
        try:
            feats = build_features(frame, devices)
        except Exception:
            # a transform that breaks the feature builder is itself a finding
            return np.zeros(len(frame), dtype=int)
        if feats.empty:
            return np.zeros(len(frame), dtype=int)

        per_user = ((risk_scores(feats)["risk_score"] >= 30) & (risk_scores(feats)["risk_score"] <= 70)).astype(int)
        mapping = dict(zip(feats["user_id"], per_user))
        return frame["user_id"].map(mapping).fillna(0).astype(int).to_numpy()

    return score


def cmd_evasion(args: argparse.Namespace) -> int:
    """Measure detectability under each evasion transform."""
    import os

    from .obfuscation import measure_detectability

    data = generate(GeneratorConfig(n_players=args.players, days=args.days, seed=args.seed))
    labels = dict(zip(data["labels"]["user_id"], data["labels"]["behaviour"]))
    labelled = {u: (0 if b == "benign" else 1) for u, b in labels.items()}
    frame = _synthetic_frame(data)

    results = measure_detectability(frame, _rule_scorer(labelled), labelled)
    worst = max((r.recall_cost for r in results), default=0.0)
    metrics = {
        "evasion_recall_cost_max": round(worst, 6),
        "evasion_transforms_tested": len(results),
        "evasion_transforms_evaded": sum(1 for r in results if not r.survives),
    }
    for r in results:
        metrics[f"evasion_recall_cost.{r.transform}"] = round(r.recall_cost, 6)
        metrics[f"evasion_recall_after.{r.transform}"] = round(r.evaded_recall, 6)

    gate_raw = os.environ.get("GODET_MAX_RECALL_COST", os.environ.get("DETECTION_MAX_RECALL_COST", ""))
    gate = args.max_recall_cost
    if gate_raw.strip():
        try:
            gate = float(gate_raw)
        except ValueError:
            print(f"FAIL: invalid recall-cost threshold {gate_raw!r}", file=sys.stderr)
            return 2

    if args.json:
        payload = {
            "results": [r.__dict__ | {"recall_cost": r.recall_cost, "survives": r.survives} for r in results],
            "metrics": metrics,
            "threshold": {"max_recall_cost": gate},
        }
        print(json.dumps(payload, indent=2))
    else:
        print(f"{'transform':<20}{'recall before':>15}{'recall after':>14}{'cost':>9}  verdict")
        for r in sorted(results, key=lambda r: r.recall_cost, reverse=True):
            print(f"{r.transform:<20}{r.baseline_recall:>15.3f}{r.evaded_recall:>14.3f}{r.recall_cost:>+9.3f}  {'survives' if r.survives else 'EVADED'}")
        print("\nmetrics:")
        for k in sorted(metrics):
            print(f"  {k}={metrics[k]}")

    if gate and gate > 0 and worst > gate:
        print(f"\nFAIL: worst recall cost {worst:.3f} exceeds gate {gate:.3f}", file=sys.stderr)
        return 1
    return 0


def cmd_bakeoff(args: argparse.Namespace) -> int:
    """Compare detection algorithms on identical rows."""
    from .algorithms import bake_off

    data = generate(GeneratorConfig(n_players=args.players, days=args.days, seed=args.seed))
    result = bake_off(data["activity"], data["devices"], data["labels"], seed=args.seed)

    if args.json:
        print(json.dumps({
            "train": result.train_size, "test": result.test_size,
            "separability": result.separability, "optimistic": result.is_optimistic,
            "evaluations": [e.as_dict() for e in result.evaluations],
            "blind_spots": result.any_behaviour_missed_entirely(),
        }, indent=2))
        return 0

    print(f"{'detector':<18}{'prec':>7}{'recall':>8}{'F1':>7}{'missed':>8}{'false alarms':>14}")
    for ev in sorted(result.evaluations, key=lambda e: -e.f1):
        print(f"{ev.name:<18}{ev.precision:>7.3f}{ev.recall:>8.3f}{ev.f1:>7.3f}{ev.false_negative:>8}{ev.false_positive:>14}")
    blind = result.any_behaviour_missed_entirely()
    if blind:
        print("\nblind spots (per-behaviour recall 0.0):")
        for b, names in sorted(blind.items()):
            print(f"  {b}: missed by {', '.join(names)}")
    if result.is_optimistic:
        print(
            f"\nWARNING: corpus separability {result.separability:.3f} — the classes are trivially "
            "separable, so the\n          model scores above are optimistic. Treat the RULE rows as the "
            "reliable signal and\n          re-measure the models on production data before trusting them."
        )
    return 0


def cmd_stream(args: argparse.Namespace) -> int:
    """Real-time scoring over a feed, with dedupe."""
    from .behavior import BehaviourConfig, generate_payment_behaviour
    from .stream import AlertSink, StreamingDetector, dedupe_alerts

    detector = StreamingDetector()
    activity = generate_payment_behaviour(BehaviourConfig(n_players=args.players, days=args.days, seed=args.seed))
    events = activity.to_dict("records")
    raw = detector.observe_many(events)
    alerts = dedupe_alerts(raw)
    sink = AlertSink()
    for a in alerts:
        sink.emit(a)

    if args.json:
        print(json.dumps({
            "raw": len(raw), "deduped": len(alerts),
            "by_severity": sink.by_severity(), "top_rules": sink.top_rules(),
            "alerts": [a.to_json() for a in alerts[:20]],
        }, indent=2))
    else:
        print(f"events {len(events):,}  raw alerts {len(raw)}  deduped {len(alerts)}  ({len(alerts)/max(1,len(raw)):.0%} kept)")
        print(f"severity: {sink.by_severity()}")
        for rule, n in sink.top_rules():
            print(f"  {rule:<24}{n}")
    return 0


def cmd_behavior(args: argparse.Namespace) -> int:
    """Synthetic login and payment behaviour."""
    from .behavior import BehaviourConfig, generate_login_behaviour, generate_payment_behaviour

    cfg = BehaviourConfig(n_players=args.players, days=args.days, seed=args.seed)
    logins = generate_login_behaviour(cfg)
    payments = generate_payment_behaviour(cfg)
    Path(args.out).mkdir(parents=True, exist_ok=True)
    logins.to_csv(f"{args.out}/synthetic_logins.csv", index=False)
    payments.to_csv(f"{args.out}/synthetic_payments.csv", index=False)
    print(f"logins   {len(logins):>8,} rows  {args.out}/synthetic_logins.csv")
    print(f"payments {len(payments):>8,} rows  {args.out}/synthetic_payments.csv")
    print(f"login behaviours: {logins['behaviour'].value_counts().to_dict()}")
    return 0


def cmd_events(args: argparse.Namespace) -> int:
    """Real-world event surges, as a false-positive control."""
    from .behavior import EventConfig, simulate_events

    sim = simulate_events(EventConfig(n_events=args.events, days=args.days, seed=args.seed))
    print(f"events simulated: {len(sim.events)}  kinds: {sim.events_by_kind()}")
    print(f"activity rows:    {len(sim.activity):,}")
    Path(args.out).mkdir(parents=True, exist_ok=True)
    sim.activity.to_csv(f"{args.out}/event_activity.csv", index=False)
    print(f"written: {args.out}/event_activity.csv")
    return 0


def cmd_visualize(args: argparse.Namespace) -> int:
    """Self-contained offline HTML report."""
    from .algorithms import bake_off
    from .evasion import analyse
    from .obfuscation import measure_detectability
    from .report import render_report
    from .stream import AlertSink, StreamingDetector, dedupe_alerts
    from .behavior import BehaviourConfig, generate_payment_behaviour

    data = generate(GeneratorConfig(n_players=args.players, days=args.days, seed=args.seed))
    labels = {u: (0 if b == "benign" else 1) for u, b in zip(data["labels"]["user_id"], data["labels"]["behaviour"])}
    detectability = measure_detectability(_synthetic_frame(data), _rule_scorer(labels), labels)
    bake = bake_off(data["activity"], data["devices"], data["labels"], seed=args.seed)

    detector = StreamingDetector()
    raw = detector.observe_many(generate_payment_behaviour(BehaviourConfig(n_players=40, days=14, seed=args.seed)).to_dict("records"))
    sink = AlertSink()
    for a in dedupe_alerts(raw):
        sink.emit(a)

    analysis = analyse(detectability=detectability, bake=bake, sink=sink)
    html_out = render_report(
        title=f"Godet report — {data['activity']['user_id'].nunique():,} synthetic players",
        kpis=[("players", str(data["labels"].shape[0])), ("days", str(args.days)),
              ("evasions that worked", str(analysis.summary.get("evasions_that_worked", 0))),
              ("detectors", str(len(bake.evaluations)))],
        trends=data["activity"], detectability=detectability, bake=bake, sink=sink,
        extra_json=analysis.as_json(),
    )
    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out).write_text(html_out, encoding="utf-8")
    print(f"wrote {args.out}  ({len(html_out):,} bytes, no external requests)")
    return 0


def cmd_inspect(args: argparse.Namespace) -> int:
    """Ranked findings and countermeasures."""
    from .algorithms import bake_off
    from .evasion import analyse
    from .obfuscation import measure_detectability

    data = generate(GeneratorConfig(n_players=args.players, days=args.days, seed=args.seed))
    labels = {u: (0 if b == "benign" else 1) for u, b in zip(data["labels"]["user_id"], data["labels"]["behaviour"])}
    detectability = measure_detectability(_synthetic_frame(data), _rule_scorer(labels), labels)
    bake = bake_off(data["activity"], data["devices"], data["labels"], seed=args.seed)
    analysis = analyse(detectability=detectability, bake=bake)
    print(json.dumps(analysis.as_json(), indent=2))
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

    ev = sub.add_parser("evasion", help="measure detectability under each evasion transform")
    ev.add_argument("--players", type=int, default=200)
    ev.add_argument("--days", type=int, default=21)
    ev.add_argument("--seed", type=int, default=42)
    ev.add_argument("--json", action="store_true")
    ev.add_argument("--max-recall-cost", type=float, default=0.0, help="CI gate: fail if any transform costs more than this")
    ev.set_defaults(func=cmd_evasion)

    bo = sub.add_parser("bakeoff", help="compare detection algorithms head to head")
    bo.add_argument("--players", type=int, default=400)
    bo.add_argument("--days", type=int, default=30)
    bo.add_argument("--seed", type=int, default=42)
    bo.add_argument("--json", action="store_true")
    bo.set_defaults(func=cmd_bakeoff)

    st = sub.add_parser("stream", help="real-time scoring and alerts")
    st.add_argument("--players", type=int, default=60)
    st.add_argument("--days", type=int, default=21)
    st.add_argument("--seed", type=int, default=42)
    st.add_argument("--json", action="store_true")
    st.set_defaults(func=cmd_stream)

    bh = sub.add_parser("behavior", help="synthetic login / deposit / withdraw behaviour")
    bh.add_argument("--players", type=int, default=60)
    bh.add_argument("--days", type=int, default=21)
    bh.add_argument("--seed", type=int, default=42)
    bh.add_argument("--out", default="datasets/synthetic")
    bh.set_defaults(func=cmd_behavior)

    evs = sub.add_parser("events", help="real-world event surges (false-positive control)")
    evs.add_argument("--events", type=int, default=24)
    evs.add_argument("--days", type=int, default=21)
    evs.add_argument("--seed", type=int, default=42)
    evs.add_argument("--out", default="datasets/synthetic")
    evs.set_defaults(func=cmd_events)

    vz = sub.add_parser("visualize", help="self-contained offline HTML report")
    vz.add_argument("--players", type=int, default=400)
    vz.add_argument("--days", type=int, default=30)
    vz.add_argument("--seed", type=int, default=42)
    vz.add_argument("--out", default="reports/godet.html")
    vz.set_defaults(func=cmd_visualize)

    ins = sub.add_parser("inspect", help="ranked findings + countermeasures (JSON)")
    ins.add_argument("--players", type=int, default=400)
    ins.add_argument("--days", type=int, default=30)
    ins.add_argument("--seed", type=int, default=42)
    ins.set_defaults(func=cmd_inspect)

    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())

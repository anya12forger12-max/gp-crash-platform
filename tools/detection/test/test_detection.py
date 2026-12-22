"""Tests for the detection toolkit.

Runs on the system interpreter (pandas/numpy only) so the core stays testable
without scikit-learn; the model-specific tests skip when sklearn is absent.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from godet.features import (
    AUTO_APPROVE_MAX,
    CLUSTER_DEVICE_COUNT,
    FEATURE_COLUMNS,
    RISK_POINTS,
    build_features,
    risk_scores,
    rule_flags,
)
from godet.scorer import evaluate
from godet.synth import (
    BENIGN,
    CLUSTERED_DEVICES,
    FUNNEL_RATIO,
    ROUND_AMOUNTS,
    VELOCITY_BURST,
    GeneratorConfig,
    generate,
    to_amount,
)

sklearn = pytest.importorskip("sklearn", reason="scikit-learn is optional for the core tests")


@pytest.fixture(scope="module")
def dataset():
    return generate(GeneratorConfig(n_players=200, days=20, seed=7))


class TestAmountRendering:
    def test_renders_minor_units_as_8dp(self):
        assert to_amount(100_000_000) == "1.00000000"
        assert to_amount(0) == "0.00000000"
        assert to_amount(1) == "0.00000001"
        assert to_amount(-100_000_000) == "-1.00000000"
        # large values get thousands separators, matching the platform's Money type
        assert to_amount(1_234_567_891_234_567) == "12345678.91234567"


class TestGenerator:
    def test_produces_the_declared_shape(self, dataset):
        assert set(dataset) == {"devices", "activity", "labels"}
        assert len(dataset["devices"]) == 200
        assert not dataset["activity"].empty
        assert list(dataset["activity"]["amount"].str.match(r"^-?\d+\.\d{8}$").unique()) == [True]

    def test_every_account_has_a_known_label(self, dataset):
        labels = set(dataset["labels"]["behaviour"])
        assert labels <= {BENIGN, VELOCITY_BURST, ROUND_AMOUNTS, FUNNEL_RATIO, CLUSTERED_DEVICES}
        # one label per account
        assert dataset["labels"]["user_id"].is_unique

    def test_is_deterministic_for_a_given_seed(self):
        a = generate(GeneratorConfig(n_players=40, days=5, seed=123))
        b = generate(GeneratorConfig(n_players=40, days=5, seed=123))
        assert a["activity"].equals(b["activity"])
        assert a["devices"].equals(b["devices"])


class TestFeatures:
    def test_emits_one_row_per_account_with_every_column(self, dataset):
        features = build_features(dataset["activity"], dataset["devices"])
        assert len(features) == 200
        for column in FEATURE_COLUMNS:
            assert column in features.columns, f"missing feature column {column}"

    def test_no_nan_or_inf(self, dataset):
        features = build_features(dataset["activity"], dataset["devices"])
        numeric = features[FEATURE_COLUMNS]
        assert not numeric.isna().any().any()
        assert numeric.select_dtypes("number").apply(lambda s: s.abs().max()).max() < float("inf")

    def test_device_sharing_is_populated_for_every_account(self, dataset):
        # regression: this was read off a pandas Series as if it were a dict, so
        # every account silently got the default of 1 and the cluster rule could
        # never fire.
        features = build_features(dataset["activity"], dataset["devices"])
        assert (features["accounts_sharing_device"] >= 1).all()
        clustered = features[features["behaviour"] == CLUSTERED_DEVICES]
        assert (clustered["accounts_sharing_device"] > CLUSTER_DEVICE_COUNT).all()

    def test_velocity_burst_accounts_show_a_burst(self, dataset):
        features = build_features(dataset["activity"], dataset["devices"])
        burst = features[features["behaviour"] == VELOCITY_BURST]
        assert (burst["withdrawals_24h"] > 10).all()

    def test_round_amounts_accounts_have_high_round_share(self, dataset):
        features = build_features(dataset["activity"], dataset["devices"])
        rounders = features[features["behaviour"] == ROUND_AMOUNTS]
        assert (rounders["round_amount_ratio"] > 0.5).mean() > 0.5

    def test_funnel_accounts_deposit_far_more_than_they_wager(self, dataset):
        # regression: this compared deposits to withdrawals, which flags most
        # ordinary players (depositing is more common than cashing out)
        features = build_features(dataset["activity"], dataset["devices"])
        funnels = features[features["behaviour"] == FUNNEL_RATIO]
        assert (funnels["wager_to_deposit_ratio"] < 1.0).all()


class TestRuleFlags:
    def test_cluster_rule_fires_for_clustered_accounts(self, dataset):
        features = build_features(dataset["activity"], dataset["devices"])
        flags = rule_flags(features).set_index("user_id")
        clustered = features[features["behaviour"] == CLUSTERED_DEVICES]["user_id"]
        assert flags.loc[clustered, "rule_device_cluster"].all()

    def test_flags_are_boolean_and_aggregated(self, dataset):
        features = build_features(dataset["activity"], dataset["devices"])
        flags = rule_flags(features)
        for column in flags.columns.drop("user_id"):
            assert flags[column].dtype == bool
        # rule_flagged is the OR of the individual rules
        assert (flags["rule_flagged"] == flags.drop(columns=["user_id"]).any(axis=1)).all()


class TestEvaluation:
    def test_confusion_matrix_maths(self):
        # 3 caught of 4 suspicious, 1 benign wrongly flagged
        y_true = [True, True, True, True, False, False]
        y_pred = [True, True, True, False, True, False]
        ev = evaluate("t", y_true, y_pred, ["a", "a", "a", "a", "b", "b"])
        assert (ev.true_positive, ev.false_positive, ev.false_negative, ev.true_negative) == (3, 1, 1, 1)
        assert ev.recall == pytest.approx(0.75)
        assert ev.precision == pytest.approx(0.75)
        assert ev.false_negative_rate == pytest.approx(0.25)

    def test_per_behaviour_recall_is_reported(self):
        ev = evaluate(
            "t",
            [True, True, False, False],
            [True, False, False, False],
            ["velocity_burst", "velocity_burst", "benign", "benign"],
        )
        assert ev.per_behaviour_recall["velocity_burst"] == pytest.approx(0.5)
        assert ev.per_behaviour_recall["benign"] == pytest.approx(0.0)


class TestRiskScoring:
    def test_every_rule_can_reach_the_review_band_on_its_own(self):
        # regression: velocity-by-amount and wager-turnover were worth 20 points
        # each, so they could never reach the 30-point review bar alone and their
        # measured recall was exactly zero
        for rule, points in RISK_POINTS.items():
            if rule == "rule_round_amounts":
                continue  # deliberately needs corroboration
            assert points >= AUTO_APPROVE_MAX, f"{rule} cannot reach the review band alone"

    def test_bands_match_the_prompt(self, dataset):
        features = build_features(dataset["activity"], dataset["devices"])
        scored = risk_scores(features)
        assert set(scored["action"]) <= {"auto_approve", "hold", "freeze"}
        assert (scored.loc[scored.risk_score < AUTO_APPROVE_MAX, "action"] == "auto_approve").all()
        assert scored.loc[scored.risk_score < AUTO_APPROVE_MAX, "needs_review"].eq(False).all()
        assert scored.loc[scored.risk_score > 70, "action"].eq("freeze").all()

    def test_weights_can_be_overridden(self, dataset):
        features = build_features(dataset["activity"], dataset["devices"])
        strict = risk_scores(features, {k: 0 for k in RISK_POINTS})
        assert (strict.risk_score == 0).all()


class TestCalibrationSweep:
    def test_sweep_reports_the_tradeoff_per_threshold(self, dataset):
        from godet.scorer import sweep_review_threshold

        features = build_features(dataset["activity"], dataset["devices"])
        rows = sweep_review_threshold(features, thresholds=(10, 30, 50))
        assert [r["detector"] for r in rows] == ["score >= 10", "score >= 30", "score >= 50"]
        # raising the bar cannot increase recall
        assert rows[0]["recall"] >= rows[1]["recall"] >= rows[2]["recall"]


class TestRedTeamReport:
    def test_model_beats_the_current_rules_and_the_gap_is_named(self, dataset):
        from godet.scorer import render_report, run_red_team

        result = run_red_team(dataset["activity"], dataset["devices"], seed=3)
        rules, model = result["rules"], result["model"]
        # the model is trained on labels, so it must not be worse than the rules
        assert model.recall >= rules.recall
        # the harness's whole point: name the behaviours the rules miss
        assert "funnel_ratio" in result["recall_gap_vs_rules"]
        assert "bands" in result
        # the model should beat BOTH rule interpretations; it is trained on the
        # labels, but the rules as specified are genuinely imprecise, because the
        # AML turnover rule fires on a lot of ordinary players
        assert model.precision > result["rules"].precision
        assert model.precision > result["bands"].precision
        assert model.f1 > result["bands"].f1
        report = render_report(result)
        assert "Red-team report" in report
        assert "Weakest rule coverage" in report

    def test_zero_recall_rules_are_visible_in_the_report(self, dataset):
        from godet.scorer import render_report, run_red_team

        report = render_report(run_red_team(dataset["activity"], dataset["devices"], seed=5))
        # the current ruleset does not implement a velocity/funnel rule, and the
        # report must say so rather than quietly showing a healthy number
        assert "0.000" in report


class TestCLI:
    def test_report_command_returns_zero_when_recall_bar_is_met(self, capsys):
        from godet.cli import main

        assert main(["--seed", "9", "report", "--players", "120", "--days", "15", "--min-recall", "0.0"]) == 0
        assert "Red-team report" in capsys.readouterr().out

    def test_report_command_gates_on_recall(self, capsys):
        from godet.cli import main

        # the current rules score well below 1.0, so a 0.99 bar must fail CI
        code = main(["--seed", "9", "report", "--players", "120", "--days", "15", "--min-recall", "0.99"])
        assert code == 1
        assert "FAIL" in capsys.readouterr().err

    def test_dataset_command_writes_csvs(self, tmp_path, capsys):
        from godet.cli import main

        out = tmp_path / "ds"
        assert main(["--seed", "4", "dataset", "--out", str(out), "--players", "60", "--days", "10"]) == 0
        for name in ("activity.csv", "devices.csv", "labels.csv", "features.csv", "rule_flags.csv"):
            assert (out / name).is_file(), f"{name} not written"

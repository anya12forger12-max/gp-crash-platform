"""Anomaly detector + the red-team evaluation harness.

The harness exists to answer one question honestly: **of the accounts that a
detector should catch, how many does it actually catch, and what does it cost in
false alarms?** A rule set with no false-negative rate is a guess.

`evaluate()` compares two detectors — our current admin-risk rules and a
scikit-learn model — on the same labelled traffic and reports precision, recall,
F1, false-negative rate, and the per-behaviour breakdown, so a rule we believed
was covering a pattern can be shown to miss it.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Iterable

import numpy as np
import pandas as pd
from sklearn.ensemble import IsolationForest
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from .features import FEATURE_COLUMNS, build_features, risk_scores, rule_flags


@dataclass
class Evaluation:
    name: str
    true_positive: int
    false_positive: int
    true_negative: int
    false_negative: int
    per_behaviour_recall: dict[str, float] = field(default_factory=dict)

    @property
    def total(self) -> int:
        return self.true_positive + self.false_positive + self.true_negative + self.false_negative

    @property
    def precision(self) -> float:
        denom = self.true_positive + self.false_positive
        return self.true_positive / denom if denom else 0.0

    @property
    def recall(self) -> float:
        denom = self.true_positive + self.false_negative
        return self.true_positive / denom if denom else 0.0

    @property
    def false_negative_rate(self) -> float:
        return 1.0 - self.recall

    @property
    def f1(self) -> float:
        p, r = self.precision, self.recall
        return (2 * p * r / (p + r)) if (p + r) else 0.0

    def as_dict(self) -> dict:
        return {
            "detector": self.name,
            "accounts": self.total,
            "precision": round(self.precision, 4),
            "recall": round(self.recall, 4),
            "f1": round(self.f1, 4),
            "false_negative_rate": round(self.false_negative_rate, 4),
            "true_positive": self.true_positive,
            "false_positive": self.false_positive,
            "true_negative": self.true_negative,
            "false_negative": self.false_negative,
            "per_behaviour_recall": {k: round(v, 4) for k, v in sorted(self.per_behaviour_recall.items())},
        }


def evaluate(name: str, y_true: np.ndarray, y_pred: np.ndarray, behaviour: pd.Series) -> Evaluation:
    """Confusion matrix + per-behaviour recall for one detector."""
    y_true = np.asarray(y_true, dtype=bool)
    y_pred = np.asarray(y_pred, dtype=bool)
    tp = int(np.sum(y_true & y_pred))
    fp = int(np.sum(~y_true & y_pred))
    tn = int(np.sum(~y_true & ~y_pred))
    fn = int(np.sum(y_true & ~y_pred))

    per: dict[str, float] = {}
    labels = pd.Series(behaviour).reset_index(drop=True)
    for label, group in labels.groupby(labels):
        mask = (labels == label).to_numpy()
        per[str(label)] = float(np.mean(y_pred[mask])) if mask.any() else 0.0

    return Evaluation(name, tp, fp, tn, fn, per)


def train_detector(features: pd.DataFrame, seed: int = 42) -> Pipeline:
    """Train a supervised model on the labelled traffic.

    A pipeline (scaler + logistic regression) rather than a single estimator so
    the scaling is fitted inside the cross-validation boundary and cannot leak
    from the test split.
    """
    X = features[FEATURE_COLUMNS].to_numpy(dtype=float)
    y = (features["behaviour"] != "benign").to_numpy(dtype=int)

    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=0.3, random_state=seed, stratify=y
    )
    model = Pipeline(
        [
            ("scale", StandardScaler()),
            ("clf", LogisticRegression(max_iter=2000, class_weight="balanced", random_state=seed)),
        ]
    )
    model.fit(X_train, y_train)
    model.score(X_test, y_test)
    return model


def score_with_model(model: Pipeline, features: pd.DataFrame, threshold: float = 0.5) -> np.ndarray:
    proba = model.predict_proba(features[FEATURE_COLUMNS].to_numpy(dtype=float))[:, 1]
    return proba >= threshold


def score_with_rules(features: pd.DataFrame) -> np.ndarray:
    """The naive reading of the rules: any single trigger condemns the account."""
    return rule_flags(features)["rule_flagged"].to_numpy(dtype=bool)


def score_with_bands(features: pd.DataFrame, points: dict[str, int] | None = None) -> np.ndarray:
    """The prompt's actual model: weighted score, flagged once it leaves auto-approve."""
    return risk_scores(features, points)["needs_review"].to_numpy(dtype=bool)


def sweep_review_threshold(
    features: pd.DataFrame, thresholds: Iterable[int] = (10, 20, 30, 40, 50)
) -> list[dict]:
    """Precision/recall of the scored rules across review thresholds.

    Makes the trade-off explicit instead of implying the default band is tuned.
    """
    y_true = (features["behaviour"] != "benign").to_numpy()
    scores = risk_scores(features)["risk_score"].to_numpy(dtype=int)
    out = []
    for threshold in thresholds:
        ev = evaluate(
            f"score >= {threshold}",
            y_true,
            scores >= threshold,
            features["behaviour"],
        )
        row = ev.as_dict()
        row.pop("per_behaviour_recall", None)
        out.append(row)
    return out


def run_red_team(
    activity: pd.DataFrame,
    devices: pd.DataFrame,
    seed: int = 42,
    threshold: float = 0.5,
) -> dict:
    """Full evaluation: features -> both detectors -> comparison report."""
    features = build_features(activity, devices)
    y_true = (features["behaviour"] != "benign").to_numpy()

    model = train_detector(features, seed=seed)
    model_pred = score_with_model(model, features, threshold)
    rules_pred = score_with_rules(features)

    bands_pred = score_with_bands(features)
    rules_eval = evaluate("rules as hard booleans", y_true, rules_pred, features["behaviour"])
    bands_eval = evaluate("rules as scored bands (prompt D)", y_true, bands_pred, features["behaviour"])
    model_eval = evaluate("sklearn logistic model", y_true, model_pred, features["behaviour"])

    # which behaviours does the rule set miss entirely?
    gaps = {
        label: round(model_eval.per_behaviour_recall.get(label, 0.0) - rules_eval.per_behaviour_recall.get(label, 0.0), 4)
        for label in sorted(set(features["behaviour"]) - {"benign"})
    }

    return {
        "features": features,
        "rules": rules_eval,
        "bands": bands_eval,
        "scores": risk_scores(features),
        "model": model_eval,
        "model_object": model,
        # positive = the model finds accounts the rules miss
        "recall_gap_vs_rules": gaps,
        "rows": features,
    }


def render_report(result: dict) -> str:
    """Human-readable report; also handy in CI output."""
    rules: Evaluation = result["rules"]
    model: Evaluation = result["model"]
    lines = [
        "Red-team report — detection coverage on labelled traffic",
        "(per-behaviour table compares the SCORED rules against the model)",
        "=" * 60,
        f"{'detector':<30}{'precision':>11}{'recall':>9}{'F1':>8}{'FN rate':>10}",
        "-" * 60,
    ]
    bands: Evaluation = result["bands"]
    for ev in (rules, bands, model):
        lines.append(
            f"{ev.name:<30}{ev.precision:>11.3f}{ev.recall:>9.3f}{ev.f1:>8.3f}{ev.false_negative_rate:>10.3f}"
        )
    lines += ["", "Per-behaviour recall (1.0 = every such account caught):", "-" * 60]
    labels = sorted(set(result["features"]["behaviour"]))
    lines.append(f"{'behaviour':<24}{'rules':>10}{'model':>10}{'gap':>10}")
    for label in labels:
        r = bands.per_behaviour_recall.get(label, 0.0)
        m = model.per_behaviour_recall.get(label, 0.0)
        lines.append(f"{label:<24}{r:>10.3f}{m:>10.3f}{m - r:>+10.3f}")
    worst = min(
        ((label, bands.per_behaviour_recall.get(label, 0.0)) for label in labels if label != "benign"),
        key=lambda kv: kv[1],
        default=("n/a", 0.0),
    )
    lines += ["", f"Weakest rule coverage: {worst[0]} at {worst[1]:.1%} recall"]
    return "\n".join(lines)


def isolation_forest_scores(features: pd.DataFrame, seed: int = 42) -> np.ndarray:
    """Unsupervised anomaly score, for when labels are not available.

    Returns a boolean vector where True means "looks anomalous". Useful against a
    production extract, where you have no ground-truth labels.
    """
    X = features[FEATURE_COLUMNS].to_numpy(dtype=float)
    scaler = StandardScaler().fit(X)
    model = IsolationForest(n_estimators=200, contamination=0.08, random_state=seed)
    model.fit(scaler.transform(X))
    return model.predict(scaler.transform(X)) == -1

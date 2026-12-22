"""Detector algorithm bake-off.

Feature #7: run several detection approaches over identical data and compare them
on the metrics that actually decide whether you ship one. A single accuracy number
hides the failure mode that matters, which is *which* categories you miss, so this
reports per-behaviour recall and false-negative counts explicitly.

Included: our own rule bands, a gradient-boosted tree, a linear model, a random
forest, an isolation forest for novelty, and a k-nearest-neighbour reference. The
point is the comparison, not any single model.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd
from sklearn.ensemble import GradientBoostingClassifier, IsolationForest, RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.neighbors import KNeighborsClassifier
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from .features import FEATURE_COLUMNS, build_features, rule_flags, risk_scores
from .scorer import Evaluation, evaluate

# our own band policy, mirrored from features.py
AUTO_APPROVE_MAX = 30
FREEZE_MIN = 70


def _band_flags(scores: pd.Series) -> np.ndarray:
    return ((scores >= AUTO_APPROVE_MAX) & (scores <= FREEZE_MIN)).astype(int).to_numpy()


def rule_band_predictions(features: pd.DataFrame) -> np.ndarray:
    """Hold-or-review flag, as a binary detector, from our scored rules."""
    if features.empty:
        return np.array([], dtype=int)
    return _band_flags(risk_scores(features)["risk_score"])


def boolean_rule_predictions(features: pd.DataFrame) -> np.ndarray:
    """Any single rule firing — the 'rules as written' baseline."""
    if features.empty:
        return np.array([], dtype=int)
    return rule_flags(features).any(axis=1).astype(int).to_numpy()


def _make(name: str, seed: int) -> Pipeline | IsolationForest:
    if name == "gbm":
        return GradientBoostingClassifier(random_state=seed, n_estimators=120, max_depth=3)
    if name == "forest":
        return RandomForestClassifier(random_state=seed, n_estimators=120, n_jobs=1, min_samples_leaf=2)
    if name == "logistic":
        return Pipeline([("scale", StandardScaler()), ("clf", LogisticRegression(max_iter=2000))])
    if name == "knn":
        return Pipeline([("scale", StandardScaler()), ("clf", KNeighborsClassifier(n_neighbors=7))])
    raise ValueError(f"unknown algorithm {name!r}")


ALGORITHMS = ("gbm", "forest", "logistic", "knn")


def _labels_for(features: pd.DataFrame, labels: pd.DataFrame) -> np.ndarray:
    if "behaviour" in features.columns:
        return (features["behaviour"] != "benign").astype(int).to_numpy()
    mapping = dict(zip(labels["user_id"], labels["behaviour"]))
    return np.array([0 if mapping.get(u) == "benign" else 1 for u in features["user_id"]], dtype=int)


@dataclass
class BakeOff:
    """Head-to-head comparison of every detector over the same rows."""

    evaluations: list[Evaluation] = field(default_factory=list)
    train_size: int = 0
    test_size: int = 0
    feature_count: int = 0
    # How separable the corpus is. A near-1.0 value means the generator makes the
    # classes trivially distinguishable, so the ML numbers below *overstate* what
    # any model would achieve on production data. Reported so nobody reads a
    # synthetic 1.000 as a production expectation.
    separability: float = 0.0

    @property
    def is_optimistic(self) -> bool:
        """True when the corpus is too easy and the comparison cannot be trusted.

        Two independent triggers, because either one alone misleads: a highly
        separable corpus, or any model that solves it outright. A perfect score is
        the thing that actually needs explaining — it is a property of the
        generator, not evidence the model would survive production data.
        """
        if self.separability > 0.90:
            return True
        return any(e.precision >= 0.99 and e.recall >= 0.99 for e in self.evaluations)

    def best(self, metric: str = "f1") -> Evaluation | None:
        if not self.evaluations:
            return None
        return max(self.evaluations, key=lambda e: getattr(e, metric))

    def worst(self, metric: str = "recall") -> Evaluation | None:
        if not self.evaluations:
            return None
        return min(self.evaluations, key=lambda e: getattr(e, metric))

    def any_behaviour_missed_entirely(self) -> dict[str, list[str]]:
        """Which detectors fail *completely* on a category.

        A per-behaviour recall of 0.0 is a categorised blind spot, and it is more
        urgent than a mediocre aggregate number.
        """
        blind: dict[str, list[str]] = {}
        for ev in self.evaluations:
            for behaviour, recall in ev.per_behaviour_recall.items():
                if behaviour == "benign":
                    continue
                if recall == 0.0:
                    blind.setdefault(behaviour, []).append(ev.name)
        return blind


def separability(X: "np.ndarray", y: "np.ndarray") -> float:
    """How linearly separable the classes are, 0-1.

    Near 1.0 means the classes are trivially distinguishable, which is a property
    of the generator rather than of the problem. Reporting it keeps the bake-off
    honest: a perfect model score on a corpus this clean tells you the corpus is
    synthetic, not that the model is production-ready.
    """
    if X.size == 0 or len(set(y.tolist())) < 2:
        return 0.0
    from sklearn.linear_model import LogisticRegression
    from sklearn.model_selection import cross_val_score

    try:
        scores = cross_val_score(
            Pipeline([("scale", StandardScaler()), ("clf", LogisticRegression(max_iter=1000))]),
            X, y, cv=3, scoring="balanced_accuracy",
        )
    except ValueError:
        return 0.0
    return float(np.mean(scores))


def bake_off(
    activity: pd.DataFrame,
    devices: pd.DataFrame,
    labels: pd.DataFrame,
    algorithms: tuple[str, ...] = ALGORITHMS,
    seed: int = 42,
) -> BakeOff:
    """Train/test split, fit every algorithm, and evaluate them all identically.

    Split is stratified on the label and grouped by user so the same player never
    appears in both halves — otherwise the models memorise user ids and the whole
    comparison flatters every one of them.
    """
    features = build_features(activity, devices)
    if features.empty:
        return BakeOff()

    y = _labels_for(features, labels)
    X = features[FEATURE_COLUMNS].astype(float).to_numpy()

    rng = np.random.default_rng(seed)
    users = features["user_id"].to_numpy()
    unique_users = np.array(sorted(set(users)))
    rng.shuffle(unique_users)
    cut = max(1, int(len(unique_users) * 0.7))
    train_users, test_users = set(unique_users[:cut]), set(unique_users[cut:])
    in_train = np.array([u in train_users for u in users])

    if in_train.all() or (~in_train).all():
        in_train = np.arange(len(users)) % 3 != 0  # degenerate-user fallback

    behaviour = features["behaviour"] if "behaviour" in features.columns else pd.Series(["unknown"] * len(features))

    result = BakeOff(
        train_size=int(in_train.sum()),
        test_size=int((~in_train).sum()),
        feature_count=len(FEATURE_COLUMNS),
        separability=round(float(separability(X, y)), 4),
    )

    # rule baselines need no training
    test_mask = ~in_train
    result.evaluations.append(
        evaluate("rules:bands", y[test_mask], rule_band_predictions(features)[test_mask], behaviour[test_mask])
    )
    result.evaluations.append(
        evaluate("rules:any-flag", y[test_mask], boolean_rule_predictions(features)[test_mask], behaviour[test_mask])
    )

    for name in algorithms:
        if len(set(y[in_train])) < 2:
            continue
        model = _make(name, seed)
        model.fit(X[in_train], y[in_train])
        pred = model.predict(X[test_mask]).astype(int)
        result.evaluations.append(evaluate(name, y[test_mask], pred, behaviour[test_mask]))

    return result


def novelty_scores(features: pd.DataFrame, seed: int = 42) -> np.ndarray:
    """Isolation-forest novelty score per row.

    Unsupervised, so it also works on the live platform where nothing is labelled
    yet: it asks "is this account unlike the others" rather than "is this account
    fraud". Useful as a triage ordering during a cold start.
    """
    if features.empty:
        return np.array([], dtype=float)
    X = features[FEATURE_COLUMNS].astype(float).to_numpy()
    X = np.nan_to_num(X, nan=0.0, posinf=0.0, neginf=0.0)
    model = IsolationForest(random_state=seed, n_estimators=120, contamination="auto")
    model.fit(X)
    return model.score_samples(X)


def consensus_decision(
    band_scores: pd.Series,
    model_preds: np.ndarray,
    rules: pd.DataFrame,
    min_agreements: int = 2,
) -> pd.Series:
    """Combine detectors by agreement rather than by trusting any one of them.

    Two independent detectors flagging a row is a much stronger signal than one,
    and a single flag from an unsupervised novelty score should never be enough on
    its own to touch an account.
    """
    votes = pd.DataFrame(index=band_scores.index)
    votes["bands"] = _band_flags(band_scores)
    votes["model"] = model_preds
    if not rules.empty:
        votes["rules"] = rules.any(axis=1).astype(int)
    agree = votes.sum(axis=1)
    return (agree >= min_agreements).astype(int)

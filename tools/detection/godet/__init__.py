"""godet — detection analytics and red-team harness for the GP platform.

Generates labelled synthetic player traffic, extracts per-account risk features
that mirror what our services persist, trains a detector, and reports how well
our own admin-risk rules cover the patterns they are meant to catch.
"""

from .synth import GeneratorConfig, generate
from .features import FEATURE_COLUMNS, build_features, rule_flags
from .adversarial import (
    ClientIdentity,
    LoadPlan,
    ReplayAttempt,
    assert_not_synthetic,
    check_target_safety,
    detect_structuring,
    is_synthetic_user,
    replay_attempts,
    synthetic_user_id,
    synthetic_volume,
)
from .scorer import (
    Evaluation,
    evaluate,
    isolation_forest_scores,
    render_report,
    run_red_team,
    score_with_model,
    score_with_rules,
    train_detector,
)

__all__ = [
    # adversarial / red-team (bounded: synthetic namespace, negative header
    # tests, and evasion *detection* — never masking of real transactions)
    "ClientIdentity",
    "LoadPlan",
    "ReplayAttempt",
    "assert_not_synthetic",
    "check_target_safety",
    "detect_structuring",
    "is_synthetic_user",
    "replay_attempts",
    "synthetic_user_id",
    "synthetic_volume",
    "GeneratorConfig",
    "generate",
    "FEATURE_COLUMNS",
    "build_features",
    "rule_flags",
    "Evaluation",
    "evaluate",
    "run_red_team",
    "render_report",
    "train_detector",
    "score_with_model",
    "score_with_rules",
    "isolation_forest_scores",
]

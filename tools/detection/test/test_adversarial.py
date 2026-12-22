"""Tests for the adversarial (red-team) surface.

These assert the *safety* properties as much as the detection logic, because the
whole point of the safe formulation is that synthetic traffic and evasion
attempts are contained by construction.
"""

from __future__ import annotations

import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from godet.adversarial import (
    SYNTHETIC_PREFIX,
    LoadPlan,
    assert_not_synthetic,
    check_target_safety,
    detect_structuring,
    is_synthetic_user,
    replay_attempts,
    synthetic_user_id,
    synthetic_volume,
)

BASE = datetime(2026, 9, 20, 10, 0, 0, tzinfo=timezone.utc)


def frame(rows: list[tuple[str, str, str, int]]) -> pd.DataFrame:
    return pd.DataFrame(
        [
            {"user_id": u, "flow": f, "amount": a, "occurred_at": (BASE + timedelta(minutes=m)).isoformat()}
            for u, f, a, m in rows
        ]
    )


class TestSyntheticNamespace:
    def test_synthetic_ids_are_namespaced_and_reproducible(self):
        a = synthetic_user_id(1, seed=7)
        b = synthetic_user_id(1, seed=7)
        assert a == b
        assert is_synthetic_user(a) is False  # uuid shape, so not prefixed
        assert synthetic_user_id(1, seed=7) != synthetic_user_id(2, seed=7)
        # a different seed yields a different identity space
        assert synthetic_user_id(1, seed=8) != a

    def test_money_paths_refuse_a_synthetic_identity(self):
        # the interlock, not a convention
        assert_not_synthetic("11111111-2222-3333-4444-555555555555")
        with pytest.raises(ValueError, match="synthetic accounts must never reach"):
            assert_not_synthetic(f"{SYNTHETIC_PREFIX}user-1", where="wallet credit")

    def test_synthetic_volume_is_labelled(self):
        df = synthetic_volume(n_accounts=5, bets_per_account=3, seed=1)
        assert len(df) == 15
        assert df["synthetic"].all()
        assert df["marker"].nunique() == 1
        assert all(float(a) >= 0 for a in df["amount"])
        # every amount is a canonical 8dp string
        assert all(isinstance(v, str) and v.count(".") == 1 and len(v.split(".")[1]) == 8 for v in df["amount"])


class TestTargetGuard:
    def test_refuses_a_production_looking_target(self):
        verdict = check_target_safety("postgres://u:p@db.prod.example.com/gp", allow_production=False)
        assert verdict.allowed is False
        assert "ALLOW_SYNTHETIC_PRODUCTION" in verdict.reason

    def test_allows_a_local_or_test_target(self):
        assert check_target_safety("postgres://u:p@localhost:5432/gp", allow_production=False).allowed
        assert check_target_safety("postgres://u:p@127.0.0.1:5432/gp_test", allow_production=False).allowed

    def test_escape_hatch_must_be_explicit(self):
        # production-looking but explicitly allowed
        assert check_target_safety("postgres://u:p@db.prod.example.com/gp", allow_production=True).allowed
        # and the plan surfaces the verdict
        plan = LoadPlan("postgres://u:p@db.prod.example.com/gp", n_accounts=1, allow_production=False)
        assert plan.approved is False

    def test_approved_plan_is_approved(self):
        plan = LoadPlan("postgres://u:p@localhost:5432/gp_test", n_accounts=1, allow_production=False)
        assert plan.approved is True


class TestReplayMatrix:
    def test_every_mutation_except_the_control_must_be_rejected(self):
        attempts = replay_attempts("203.0.113.9", "Mozilla/5.0")
        control = [a for a in attempts if a.expected == "accept"]
        rejects = [a for a in attempts if a.expected == "reject"]
        assert len(control) == 1
        assert len(rejects) >= 5
        # a header omission is a rejection, not a silent pass
        assert any("omitted" in a.description for a in rejects)

    def test_headers_carry_the_token(self):
        attempt = replay_attempts("203.0.113.9", "Mozilla/5.0")[0]
        headers = attempt.identity.headers("tok123")
        assert headers["authorization"] == "Bearer tok123"
        assert headers["user-agent"] == "Mozilla/5.0"
        assert "203.0.113.9" in headers["x-forwarded-for"]


class TestStructuringDetection:
    def test_flags_a_withdrawal_split_below_the_threshold(self):
        out = detect_structuring(frame([("u1", "withdrawal", "600", 0), ("u1", "withdrawal", "600", 30)]))
        assert list(out["pattern"]) == ["structuring"]
        assert "1200.00" in out.iloc[0]["evidence"]

    def test_flags_repeated_just_under_threshold_amounts(self):
        out = detect_structuring(frame([("u2", "withdrawal", "900", 0), ("u2", "withdrawal", "900", 60)]))
        assert "just_under_threshold" in set(out["pattern"])

    def test_flags_deposit_withdraw_cycling(self):
        out = detect_structuring(frame([("u3", "deposit", "5000", 0), ("u3", "withdrawal", "5000", 120)]))
        assert "deposit_withdraw_cycling" in set(out["pattern"])

    def test_leaves_ordinary_activity_alone(self):
        # a single honest withdrawal over the threshold, and casual small amounts
        out = detect_structuring(frame([("u4", "withdrawal", "2500", 0), ("u5", "withdrawal", "20", 0), ("u5", "deposit", "100", 30)]))
        assert out.empty

    def test_a_single_withdrawal_under_the_threshold_is_not_structuring(self):
        out = detect_structuring(frame([("u1", "withdrawal", "400", 0)]))
        assert out.empty

    def test_never_mutates_the_input(self):
        df = frame([("u1", "withdrawal", "600", 0), ("u1", "withdrawal", "600", 30)])
        before = df.copy()
        detect_structuring(df)
        pd.testing.assert_frame_equal(df, before)

    def test_empty_input_is_handled(self):
        out = detect_structuring(pd.DataFrame(columns=["user_id", "flow", "amount", "occurred_at"]))
        assert out.empty
        assert "pattern" in out.columns

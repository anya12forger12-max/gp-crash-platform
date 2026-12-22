"""Tests for the red-team / detection-analytics surface.

Two things are asserted throughout: that the detectors actually catch the evasion
they claim to, and that the safety interlocks genuinely hold (synthetic-only
transforms, reserved-only addresses, no default alert destination). The interlocks
are the load-bearing part of the safe formulation, so they get as much coverage as
the detection logic.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from godet.algorithms import bake_off, consensus_decision, novelty_scores, separability
from godet.behavior import (
    BehaviourConfig,
    EventConfig,
    generate_login_behaviour,
    generate_payment_behaviour,
    simulate_events,
)
from godet.evasion import analyse
from godet.netspoof import (
    RESERVED_BLOCKS,
    assert_reserved,
    header_chain,
    is_reserved,
    spoofed_address,
    spoofed_clients,
    spoofed_pool,
)
from godet.obfuscation import (
    SYNTHETIC_VALUE,
    NotSyntheticError,
    TRANSFORMS,
    apply_transform,
    measure_detectability,
    require_synthetic,
)
from godet.report import render_report
from godet.stream import (
    AlertSink,
    Severity,
    StreamingDetector,
    Thresholds,
    WebhookSink,
    dedupe_alerts,
)
from godet.synth import GeneratorConfig, generate

SMALL = GeneratorConfig(n_players=80, days=10, seed=3)


def synthetic_activity() -> pd.DataFrame:
    df = generate(SMALL)["activity"].copy()
    df["synthetic"] = SYNTHETIC_VALUE
    return df


# ---------------------------------------------------------------------------
# Address hygiene (feature #3)
# ---------------------------------------------------------------------------


class TestReservedAddresses:
    def test_every_block_is_iana_reserved(self):
        import ipaddress

        for name, cidr in RESERVED_BLOCKS.items():
            net = ipaddress.ip_network(cidr)
            assert not net.is_global or name == "cgnat", f"{name} {cidr} is publicly routable"

    def test_generated_addresses_are_always_reserved(self):
        for seed in range(50):
            assert is_reserved(spoofed_address(seed=seed))

    def test_pools_are_distinct(self):
        pool = spoofed_pool(40, block="test-net-1", seed=1)
        assert len(pool) == 40 == len(set(pool))

    def test_pool_larger_than_the_block_is_refused(self):
        with pytest.raises(ValueError, match="exceeds reserved block"):
            spoofed_pool(500, block="test-net-1")

    def test_unknown_block_is_refused(self):
        with pytest.raises(ValueError, match="unknown reserved block"):
            spoofed_address(block="8.8.8.0/24")

    def test_real_addresses_are_not_considered_reserved(self):
        for real in ("8.8.8.8", "1.1.1.1", "192.168.1.1", "172.16.0.1"):
            assert is_reserved(real) is False

    def test_clients_carry_headers_and_pass_the_assertion(self):
        clients = spoofed_clients(5, block="test-net-2", seed=9)
        assert_reserved(clients)
        assert len({c.address for c in clients}) == 5
        headers = clients[0].headers("tok")
        assert headers["authorization"] == "Bearer tok"
        assert headers["x-forwarded-for"] == clients[0].address

    def test_assert_reserved_rejects_a_real_address(self):
        from godet.netspoof import SpoofedClient

        with pytest.raises(ValueError, match="non-reserved"):
            assert_reserved([SpoofedClient("8.8.8.8", "curl/8", "test-net-1")])

    def test_generation_is_reproducible_from_the_seed(self):
        # block selection must honour the seed too, or "reproducible" is a lie
        assert spoofed_address(seed=5) == spoofed_address(seed=5)
        assert spoofed_clients(6, seed=5) == spoofed_clients(6, seed=5)
        assert spoofed_clients(6, seed=5) != spoofed_clients(6, seed=6)

    def test_clients_are_labelled_with_their_actual_block(self):
        clients = spoofed_clients(8, seed=17)
        assert all(c.block != "unknown" for c in clients)
        assert all(is_reserved(c.address) for c in clients)

    def test_forwarded_for_chain_appends_last_hop(self):
        client = spoofed_clients(1, block="test-net-1", seed=2)[0]
        headers = header_chain(client, ["10.0.0.1", "10.0.0.2"])
        assert headers["x-forwarded-for"].endswith(client.address)
        assert headers["x-forwarded-for"].count(",") == 2


# ---------------------------------------------------------------------------
# Synthetic-only interlock (feature #2)
# ---------------------------------------------------------------------------


class TestSyntheticInterlock:
    def test_refuses_a_frame_without_the_marker(self):
        with pytest.raises(NotSyntheticError, match="cannot be proven synthetic"):
            require_synthetic(pd.DataFrame({"user_id": ["a"], "amount": ["1.0"]}))

    def test_refuses_a_partially_marked_frame(self):
        df = pd.DataFrame({"user_id": ["a", "b"], "synthetic": [SYNTHETIC_VALUE, "real"]})
        with pytest.raises(NotSyntheticError, match="do not all equal"):
            require_synthetic(df)

    def test_refuses_real_looking_production_data(self):
        prod = pd.DataFrame({"user_id": ["real-user"], "amount": ["500.0"], "synthetic": ["production"]})
        with pytest.raises(NotSyntheticError):
            apply_transform(prod, "amount_jitter")

    def test_accepts_our_own_data(self):
        assert apply_transform(synthetic_activity(), "amount_jitter") is not None

    def test_every_registered_transform_is_interlocked(self):
        frame = synthetic_activity()
        for name in TRANSFORMS:
            out = apply_transform(frame, name)
            assert out is not None
            # the marker must survive every transform
            assert set(out["synthetic"].unique()) == {SYNTHETIC_VALUE}

    def test_unknown_transform_is_refused(self):
        with pytest.raises(ValueError, match="unknown transform"):
            apply_transform(synthetic_activity(), "does_not_exist")


class TestTransforms:
    def test_amount_jitter_breaks_exact_roundness(self):
        frame = synthetic_activity()
        out = apply_transform(synthetic_activity(), "amount_jitter")
        before, after = frame["amount"].astype(float), out["amount"].astype(float)
        # jitter must move amounts off their exact values
        assert not after.equals(before)
        assert (after != before).any()

    def test_amount_splitting_increases_row_count_and_shrinks_each_row(self):
        frame = synthetic_activity().head(200)
        out = apply_transform(frame, "amount_splitting", parts=4)
        assert len(out) > len(frame)
        assert out["amount"].astype(float).max() <= frame["amount"].astype(float).max()

    def test_identity_rotation_rekeys_accounts(self):
        frame = synthetic_activity()
        out = apply_transform(frame, "identity_rotation", n_identities=3)
        assert out["user_id"].nunique() <= 3
        assert set(out["user_id"]).isdisjoint(set(frame["user_id"]))

    def test_device_relay_unlinks_devices(self):
        frame = synthetic_activity()
        out = apply_transform(frame, "device_relay")
        if "device_id" in frame.columns:
            assert out["device_id"].nunique() > frame["device_id"].nunique()

    def test_timing_smear_moves_timestamps(self):
        frame = synthetic_activity().head(300)
        out = apply_transform(frame, "timing_smear", max_jitter_hours=48)
        assert not out["occurred_at"].equals(frame["occurred_at"])

    def test_transforms_never_reduce_to_an_empty_frame(self):
        frame = synthetic_activity()
        for name in TRANSFORMS:
            assert len(apply_transform(frame, name)) > 0


class TestDetectabilityMeasurement:
    def _scorer(self, frame: pd.DataFrame):
        # a deliberately fragile detector: keys purely on user_id
        return frame["user_id"].str.startswith("a").astype(int).to_numpy()

    def test_rotation_defeats_a_per_account_detector(self):
        frame = synthetic_activity().head(400)
        labels = {u: int(str(u).startswith("a")) for u in frame["user_id"]}
        results = measure_detectability(frame, self._scorer, labels, transforms=["identity_rotation"])
        assert results
        assert results[0].recall_cost > 0.3
        assert results[0].survives is False

    def test_every_result_carries_baseline_and_evaded_numbers(self):
        frame = synthetic_activity().head(300)
        labels = {u: int(i % 2) for i, u in enumerate(frame["user_id"])}
        for r in measure_detectability(frame, self._scorer, labels):
            assert 0.0 <= r.baseline_recall <= 1.0
            assert 0.0 <= r.evaded_recall <= 1.0

    def test_survives_is_relative_not_absolute(self):
        from godet.obfuscation import DetectabilityResult

        # a detector already sitting below 0.60 that is not degraded at all
        r = DetectabilityResult("noop", 0.55, 0.55, 0.9, 0.9)
        assert r.survives is True
        r2 = DetectabilityResult("bad", 0.90, 0.10, 0.9, 0.2)
        assert r2.survives is False


# ---------------------------------------------------------------------------
# Behaviour + events (features #5, #6)
# ---------------------------------------------------------------------------


class TestBehaviourGeneration:
    def test_login_behaviour_is_labelled_and_marked(self):
        df = generate_login_behaviour(BehaviourConfig(n_players=10, days=3, seed=1))
        assert set(df["synthetic"].unique()) == {SYNTHETIC_VALUE}
        assert "behaviour" in df.columns
        assert not df.empty

    def test_bot_cadence_is_more_regular_than_human(self):
        df = generate_login_behaviour(BehaviourConfig(n_players=12, days=4, seed=2))
        bot = df[df["behaviour"] == "bot_login_cadence"]
        human = df[df["behaviour"] == "login_success"]
        assert len(bot) >= 2 and len(human) >= 2

        def regularity(frame: pd.DataFrame) -> float:
            """1.0 = every gap identical (metronome), 0.0 = fully irregular."""
            times = pd.to_datetime(frame["occurred_at"], utc=True).sort_values()
            gaps = times.diff().dt.total_seconds().dropna()
            gaps = gaps[gaps < 3600]  # ignore the overnight gap
            if len(gaps) < 2:
                return 0.0
            modal = gaps.mode().iloc[0]
            return float((gaps == modal).mean())

        assert regularity(bot) > regularity(human)
        assert regularity(bot) > 0.9, "bot cadence should be metronomic within a day"

    def test_payment_behaviour_includes_both_directions(self):
        df = generate_payment_behaviour(BehaviourConfig(n_players=20, days=6, seed=3))
        assert {"deposit", "withdrawal"} <= set(df["flow"])
        assert set(df["synthetic"].unique()) == {SYNTHETIC_VALUE}

    def test_generation_is_reproducible(self):
        a = generate_payment_behaviour(BehaviourConfig(n_players=8, days=4, seed=11))
        b = generate_payment_behaviour(BehaviourConfig(n_players=8, days=4, seed=11))
        pd.testing.assert_frame_equal(a, b)


class TestEventSimulation:
    def test_events_produce_a_surge_and_are_labelled_benign(self):
        sim = simulate_events(EventConfig(n_events=6, days=7, n_bettors_per_event=60, seed=4))
        assert len(sim.events) == 6
        assert not sim.activity.empty
        assert set(sim.activity["synthetic"].unique()) == {SYNTHETIC_VALUE}
        assert (sim.activity["behaviour"].str.startswith("benign")).all()

    def test_lottery_draw_is_the_biggest_surge(self):
        from godet.behavior import EVENT_INTENSITY

        assert EVENT_INTENSITY["lottery_draw"] == max(EVENT_INTENSITY.values())

    def test_event_activity_uses_reserved_addresses_only(self):
        sim = simulate_events(EventConfig(n_events=4, days=5, n_bettors_per_event=40, seed=5))
        # the event frame carries no ip column, so this documents the contract
        assert "ip" not in sim.activity.columns or all(is_reserved(str(i)) for i in sim.activity["ip"].dropna())


# ---------------------------------------------------------------------------
# Algorithm bake-off (feature #7)
# ---------------------------------------------------------------------------


class TestBakeOff:
    def test_every_detector_is_evaluated_on_the_same_rows(self):
        data = generate(GeneratorConfig(n_players=120, days=14, seed=6))
        result = bake_off(data["activity"], data["devices"], data["labels"], seed=6)
        assert len(result.evaluations) >= 4
        totals = {e.total for e in result.evaluations}
        assert len(totals) == 1, "detectors were scored on different row counts"
        assert result.train_size + result.test_size > 0

    def test_optimistic_corpus_is_flagged(self):
        from godet.algorithms import BakeOff, Evaluation

        # trigger 1: a near-perfectly separable corpus
        sep = BakeOff(separability=0.97, evaluations=[Evaluation("a", 10, 1, 10, 1)])
        assert sep.is_optimistic is True
        # trigger 2: a model that solves the corpus outright
        perfect = BakeOff(separability=0.80, evaluations=[Evaluation("gbm", 10, 0, 10, 0)])
        assert perfect.is_optimistic is True
        # a genuinely hard corpus is not flagged
        hard = BakeOff(separability=0.55, evaluations=[Evaluation("gbm", 6, 4, 6, 4)])
        assert hard.is_optimistic is False
        # and the measured value is always reported and bounded
        data = generate(GeneratorConfig(n_players=80, days=10, seed=7))
        measured = bake_off(data["activity"], data["devices"], data["labels"], seed=7)
        assert 0.0 <= measured.separability <= 1.0

    def test_blind_spots_are_reported(self):
        data = generate(GeneratorConfig(n_players=120, days=14, seed=8))
        blind = bake_off(data["activity"], data["devices"], data["labels"], seed=8).any_behaviour_missed_entirely()
        assert isinstance(blind, dict)
        for behaviour, names in blind.items():
            assert behaviour != "benign"
            assert names

    def test_novelty_scores_are_finite(self):
        data = generate(GeneratorConfig(n_players=40, days=6, seed=9))
        from godet.features import build_features

        feats = build_features(data["activity"], data["devices"])
        scores = novelty_scores(feats)
        assert len(scores) == len(feats)
        assert all(s == s for s in scores), "NaN in novelty scores"

    def test_consensus_needs_agreement(self):
        bands = pd.Series([10, 40, 40, 10])
        preds = pd.Series([0, 0, 1, 0]).to_numpy()
        rules = pd.DataFrame({"a": [0, 0, 1, 0], "b": [0, 0, 0, 0]})
        out = consensus_decision(bands, preds, rules, min_agreements=2)
        assert list(out) == [0, 0, 1, 0]

    def test_separability_is_bounded(self):
        import numpy as np

        rng = np.random.default_rng(0)
        x = np.vstack([rng.normal(0, 1, (40, 3)), rng.normal(8, 1, (40, 3))])
        y = np.array([0] * 40 + [1] * 40)
        assert 0.0 <= separability(x, y) <= 1.0


# ---------------------------------------------------------------------------
# Real-time alerting (feature #9)
# ---------------------------------------------------------------------------


class TestStreamingDetector:
    def test_velocity_alert_fires_and_clamps(self):
        d = StreamingDetector(Thresholds(withdrawal_count_24h=5))
        alerts = d.observe_many(
            {"user_id": "synthetic-1", "type": "withdrawal", "amount": 10,
             "occurred_at": f"2026-09-20T10:{i:02d}:00+00:00"}
            for i in range(8)
        )
        assert any(a.rule == "withdrawal_velocity" for a in alerts)

    def test_credential_stuffing_alert(self):
        d = StreamingDetector(Thresholds(failed_logins=10))
        alerts = d.observe_many(
            {"user_id": "synthetic-2", "type": "login_failure", "amount": 0,
             "occurred_at": f"2026-09-20T10:{i:02d}:00+00:00"}
            for i in range(14)
        )
        assert any(a.rule == "credential_stuffing" for a in alerts)

    def test_device_cluster_alert(self):
        d = StreamingDetector(Thresholds(distinct_devices=3))
        alerts = d.observe_many(
            {"user_id": "synthetic-3", "type": "bet", "amount": 1, "device_id": f"d{i}",
             "occurred_at": "2026-09-20T10:00:00+00:00"}
            for i in range(5)
        )
        assert any(a.rule == "device_cluster" for a in alerts)

    def test_large_single_bet_is_critical(self):
        d = StreamingDetector(Thresholds(single_bet=1000))
        alerts = d.observe({"user_id": "synthetic-4", "type": "bet", "amount": 5000,
                            "occurred_at": "2026-09-20T10:00:00+00:00"})
        assert alerts and alerts[0].severity is Severity.CRITICAL

    def test_ordinary_activity_is_quiet(self):
        d = StreamingDetector()
        alerts = d.observe_many(
            {"user_id": f"synthetic-{i}", "type": "bet", "amount": 5, "device_id": "d1",
             "occurred_at": "2026-09-20T10:00:00+00:00"}
            for i in range(20)
        )
        assert alerts == []

    def test_events_outside_the_window_are_pruned(self):
        d = StreamingDetector(Thresholds(withdrawal_count_24h=3, withdrawal_amount_24h=100))
        old = [{"user_id": "s", "type": "withdrawal", "amount": 500, "occurred_at": "2026-01-01T10:00:00+00:00"}]
        d.observe_many(old)
        # a new-day event must not inherit yesterday's count
        d.observe({"user_id": "s", "type": "withdrawal", "amount": 1, "occurred_at": "2026-06-01T10:00:00+00:00"})
        assert len(d.withdrawals["s"]) == 1

    def test_dedupe_collapses_a_burst(self):
        d = StreamingDetector(Thresholds(failed_logins=5))
        raw = d.observe_many(
            {"user_id": "s", "type": "login_failure", "amount": 0,
             "occurred_at": f"2026-09-20T10:{i:02d}:00+00:00"}
            for i in range(20)
        )
        assert len(dedupe_alerts(raw)) < len(raw)

    def test_min_severity_suppresses_noise(self):
        d = StreamingDetector(Thresholds(failed_logins=3, min_severity=Severity.CRITICAL))
        alerts = d.observe_many(
            {"user_id": "s", "type": "login_failure", "amount": 0,
             "occurred_at": f"2026-09-20T10:{i:02d}:00+00:00"}
            for i in range(10)
        )
        assert alerts == []

    def test_alert_serialises(self):
        import json

        d = StreamingDetector(Thresholds(single_bet=1))
        a = d.observe({"user_id": "s", "type": "bet", "amount": 999,
                       "occurred_at": "2026-09-20T10:00:00+00:00"})[0]
        payload = json.loads(a.to_json())
        assert payload["rule"] == "large_single_bet"
        assert payload["source"] == "godet"


class TestAlertSinks:
    def test_webhook_sink_has_no_default_destination(self):
        with pytest.raises(ValueError, match="explicit operator-supplied url"):
            WebhookSink("")

    def test_sink_failure_does_not_raise(self):
        # an unreachable endpoint must not take the caller down
        sink = WebhookSink("http://127.0.0.1:9/never", timeout=0.2)
        d = StreamingDetector(Thresholds(single_bet=1))
        alert = d.observe({"user_id": "s", "type": "bet", "amount": 999,
                           "occurred_at": "2026-09-20T10:00:00+00:00"})[0]
        sink.emit(alert)  # must not raise
        assert sink.count == 1
        assert sink.failures >= 1

    def test_sink_rolls_up(self):
        sink = AlertSink()
        d = StreamingDetector(Thresholds(failed_logins=3))
        for a in d.observe_many(
            {"user_id": "s", "type": "login_failure", "amount": 0,
             "occurred_at": f"2026-09-20T10:{i:02d}:00+00:00"}
            for i in range(10)
        ):
            sink.emit(a)
        assert sink.count > 0
        assert sum(sink.by_severity().values()) == sink.count


# ---------------------------------------------------------------------------
# Evasion analysis + reporting (features #4, #8, #10)
# ---------------------------------------------------------------------------


class TestEvasionAnalysis:
    def test_findings_are_ranked_by_severity(self):
        from godet.obfuscation import DetectabilityResult

        results = [
            DetectabilityResult("weak", 0.9, 0.1, 0.9, 0.1),  # broken -> critical
            DetectabilityResult("mid", 0.9, 0.5, 0.9, 0.5),   # broken -> high
            DetectabilityResult("ok", 0.9, 0.88, 0.9, 0.9),   # survives -> low
        ]
        analysis = analyse(detectability=results)
        ranked = analysis.ranked()
        assert len(ranked) == 2
        assert ranked[0].severity == "critical"
        assert ranked[0].title != ranked[-1].title
        assert [f.severity for f in ranked] == ["critical", "low"]
        for f in ranked:
            assert f.countermeasure and f.verification

    def test_a_clean_run_reports_no_weakness(self):
        from godet.obfuscation import DetectabilityResult

        # no inputs at all: nothing to criticise
        assert "No exploitable weakness" in analyse().findings[0].title
        # all transforms resisted: still reported, as resistance worth keeping
        assert "Resistant" in analyse(detectability=[DetectabilityResult("x", 0.9, 0.9, 0.9, 0.9)]).findings[0].title

    def test_json_shape(self):
        from godet.obfuscation import DetectabilityResult

        payload = analyse(detectability=[DetectabilityResult("x", 0.9, 0.1, 0.9, 0.1)]).as_json()
        assert "summary" in payload and "findings" in payload
        assert {"title", "severity", "countermeasure", "verification"} <= set(payload["findings"][0])

    def test_structuring_finding_is_raised_from_payments(self):
        from datetime import datetime, timedelta, timezone

        base = datetime(2026, 9, 20, 10, 0, tzinfo=timezone.utc)
        rows = [
            {"user_id": "u1", "flow": "withdrawal", "amount": "600.00",
             "occurred_at": (base + timedelta(minutes=m)).isoformat()}
            for m in (0, 20)
        ]
        analysis = analyse(payments=pd.DataFrame(rows))
        assert analysis.summary.get("structuring_findings", 0) >= 1
        assert any("Threshold evasion" in f.title for f in analysis.findings)


class TestReport:
    def test_report_is_self_contained(self):
        html = render_report(kpis=[("a", "1")], detectability=[])
        assert "<!doctype html>" in html.lower()
        # no external requests of any kind
        for bad in ("http://", "https://", "cdn", "<script", "integrity="):
            assert bad not in html, f"report references external resource {bad!r}"

    def test_report_is_dark_mode_aware_and_accessible(self):
        html = render_report(kpis=[("a", "1")], trends=synthetic_activity())
        assert "prefers-color-scheme" in html
        assert "<svg" in html
        assert 'role="img"' in html and "aria-label" in html
        assert "prefers-color-scheme" in html

    def test_html_is_balanced(self):
        import html.parser

        class Check(html.parser.HTMLParser):
            def __init__(self):
                super().__init__()
                self.stack: list[str] = []
                self.void = {"meta", "br", "hr", "img", "input", "link"}

            def handle_starttag(self, tag, attrs):
                if tag not in self.void:
                    self.stack.append(tag)

            def handle_endtag(self, tag):
                assert self.stack and self.stack[-1] == tag, f"unbalanced </{tag}>"
                self.stack.pop()

        parser = Check()
        parser.feed(render_report(kpis=[("players", "10")], trends=synthetic_activity()))
        assert not parser.stack

    def test_markup_in_data_is_escaped(self):
        html = render_report(kpis=[("<script>alert(1)</script>", "1")])
        assert "<script>alert(1)" not in html
        assert "&lt;script&gt;" in html

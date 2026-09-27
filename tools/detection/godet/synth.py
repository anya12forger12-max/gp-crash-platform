"""Labelled synthetic player traffic.

Two jobs, both about *our own* platform:

1. Load/behaviour testing — drive auth, wallet and game endpoints with realistic
   shaped traffic so capacity and latency are measured on plausible data rather
   than a uniform random walk.
2. Detector evaluation — every account carries a ground-truth ``behaviour`` label,
   so `scorer.py` can measure precisely which suspicious patterns our risk engine
   catches and which it misses. Without labels you cannot compute a false-negative
   rate, and a detector that has never been scored is a guess.

The generator deliberately produces the *signal* we care about detecting —
velocity bursts, round amounts, funnel-shaped deposit/withdraw ratios — and
labels it, so the red-team harness has something true to measure against.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

import numpy as np
import pandas as pd

# Behaviour labels. "benign" is the overwhelming majority, as in reality.
BENIGN = "benign"
VELOCITY_BURST = "velocity_burst"
ROUND_AMOUNTS = "round_amounts"
FUNNEL_RATIO = "funnel_ratio"
CLUSTERED_DEVICES = "clustered_devices"

BEHAVIOURS = (BENIGN, VELOCITY_BURST, ROUND_AMOUNTS, FUNNEL_RATIO, CLUSTERED_DEVICES)

# USD-equivalent bands; money never touches a float in the real platform, so the
# generator works in integer minor units to keep the same discipline here.
MINOR_UNITS = 100_000_000  # 8dp, matching NUMERIC(20,8)


def to_amount(minor: int) -> str:
    """Render integer minor units as the canonical 8dp decimal string."""
    sign = "-" if minor < 0 else ""
    whole, frac = divmod(abs(minor), MINOR_UNITS)
    return f"{sign}{whole}.{frac:08d}"


@dataclass
class GeneratorConfig:
    n_players: int = 400
    days: int = 30
    seed: int = 20260927
    # share of accounts carrying each behaviour; the rest are benign
    mix: dict[str, float] = field(
        default_factory=lambda: {
            BENIGN: 0.88,
            VELOCITY_BURST: 0.04,
            ROUND_AMOUNTS: 0.03,
            FUNNEL_RATIO: 0.03,
            CLUSTERED_DEVICES: 0.02,
        }
    )
    # a small share of accounts reuse a device, which is what device clustering
    # keys on. Benign households share a device too, so the *count* matters.
    benign_shared_device_rate: float = 0.05
    cluster_size: int = 6


class TrafficGenerator:
    """Generates a labelled player-activity table.

    Columns mirror what our own services can observe: `payments` rows are what the
    payment service persists, and `devices` mirrors the auth service's device
    table, so the same features can be computed from production data.
    """

    def __init__(self, config: GeneratorConfig | None = None) -> None:
        self.cfg = config or GeneratorConfig()
        self.rng = np.random.default_rng(self.cfg.seed)

    # -- deterministic ids, so a re-run produces an identical dataset --
    def _user_id(self, index: int) -> str:
        digest = hashlib.sha256(f"user:{index}:{self.cfg.seed}".encode()).hexdigest()
        return f"{digest[0:8]}-{digest[8:12]}-{digest[12:16]}-{digest[16:20]}-{digest[20:32]}"

    def _device_id(self, user_index: int, cluster: int | None) -> str:
        if cluster is None:
            return f"dev-{self._user_id(user_index)[:12]}"
        return f"dev-cluster-{cluster:04d}"

    def assign_behaviours(self) -> dict[str, str]:
        n = self.cfg.n_players
        labels: dict[str, str] = {}
        cursor = 0
        for behaviour, share in self.cfg.mix.items():
            count = int(round(n * share)) if behaviour != BENIGN else 0
            for _ in range(count):
                if cursor >= n:
                    break
                labels[self._user_id(cursor)] = behaviour
                cursor += 1
        # everything not explicitly labelled is benign
        for i in range(n):
            labels.setdefault(self._user_id(i), BENIGN)
        return labels

    def build_devices(self, labels: dict[str, str]) -> pd.DataFrame:
        """One row per (user, device). Suspicious accounts sit in device clusters."""
        rows = []
        # assign cluster cohorts to the clustered accounts
        clustered = [u for u, b in labels.items() if b == CLUSTERED_DEVICES]
        cluster_of: dict[str, int] = {}
        for idx, user in enumerate(clustered):
            cluster_of[user] = idx // max(1, self.cfg.cluster_size)

        benign = [u for u, b in labels.items() if b == BENIGN]
        # a minority of benign accounts share a device (a household), which is
        # exactly the false-positive pressure a real detector has to survive
        shared = set(self.rng.choice(benign, size=int(len(benign) * self.cfg.benign_shared_device_rate), replace=False).tolist())
        household = 0

        for i in range(self.cfg.n_players):
            user = self._user_id(i)
            behaviour = labels[user]
            if behaviour == CLUSTERED_DEVICES:
                device = self._device_id(i, cluster_of.get(user, 0))
            elif user in shared:
                # group benign sharers into small households of 2-3
                device = f"dev-household-{household // 3:04d}"
                household += 1
            else:
                device = self._device_id(i, None)
            rows.append({"user_id": user, "device_id": device, "behaviour": behaviour})

        frame = pd.DataFrame(rows)
        return frame.sort_values(["behaviour", "user_id"]).reset_index(drop=True)

    def build_activity(self, labels: dict[str, str], devices: pd.DataFrame) -> pd.DataFrame:
        """Payment/bet-shaped activity rows over the configured window."""
        rows: list[dict] = []
        end = datetime.now(timezone.utc).replace(microsecond=0)
        start = end - timedelta(days=self.cfg.days)
        device_of = dict(zip(devices["user_id"], devices["device_id"]))

        for i in range(self.cfg.n_players):
            user = self._user_id(i)
            behaviour = labels[user]
            device = device_of[user]
            # a plausible activity level: most players are casual
            base_bets = int(self.rng.poisson(6 if behaviour == BENIGN else 30))
            base_bets = max(0, min(base_bets, 400))
            # a labelled behaviour must be observable in the data
            if behaviour in (ROUND_AMOUNTS, CLUSTERED_DEVICES):
                base_bets = max(3, base_bets)
            if behaviour == FUNNEL_RATIO:
                # the AML shape: money arrives and is barely gambled
                base_bets = min(base_bets, 2)

            if behaviour == VELOCITY_BURST:
                # a short window with an implausible number of withdrawals
                n_withdraw = int(self.rng.integers(12, 26))
                burst_start = end - timedelta(hours=int(self.rng.integers(2, 20)))
                for k in range(n_withdraw):
                    ts = burst_start + timedelta(seconds=int(k * self.rng.integers(30, 240)))
                    amount = int(self.rng.integers(50, 400) * MINOR_UNITS)
                    rows.append(
                        self._row(user, device, ts, "withdrawal", to_amount(amount), behaviour, "withdrawal")
                    )
                base_bets = max(base_bets, 10)

            for _ in range(base_bets):
                ts = start + timedelta(seconds=int(self.rng.integers(0, self.cfg.days * 86_400)))
                if behaviour == ROUND_AMOUNTS:
                    # deliberately round: 50/100/500/1000
                    amount = int(self.rng.choice([50, 100, 500, 1000]) * MINOR_UNITS)
                else:
                    amount = int(self.rng.lognormal(mean=3.4, sigma=1.1) * MINOR_UNITS)
                amount = max(MINOR_UNITS, amount)  # never below 1 coin
                rows.append(self._row(user, device, ts, "bet", to_amount(amount), behaviour, "bet"))
                # cash-out on some bets
                if self.rng.random() < 0.45:
                    mult = float(self.rng.gamma(1.6, 0.9))
                    payout = int(amount * min(mult, 50.0))
                    rows.append(
                        self._row(
                            user, device, ts + timedelta(seconds=int(self.rng.integers(3, 90))),
                            "payout", to_amount(payout), behaviour, "payout",
                        )
                    )

            # deposits: a funnel-shaped account deposits a lot and withdraws little.
            # Poisson can return 0, which would leave a "funnel" account with no
            # deposits at all — a label the data does not support.
            n_dep = int(self.rng.poisson(2))
            if behaviour == FUNNEL_RATIO:
                n_dep = max(2, n_dep)
            for _ in range(n_dep):
                ts = start + timedelta(seconds=int(self.rng.integers(0, self.cfg.days * 86_400)))
                if behaviour == FUNNEL_RATIO:
                    amount = int(self.rng.integers(5_000, 40_000) * MINOR_UNITS)
                else:
                    amount = int(self.rng.lognormal(mean=4.0, sigma=1.0) * MINOR_UNITS)
                rows.append(self._row(user, device, ts, "deposit", to_amount(amount), behaviour, "deposit"))

            if behaviour != FUNNEL_RATIO:
                # a couple of ordinary withdrawals for everyone else
                for _ in range(int(self.rng.poisson(0.6))):
                    ts = start + timedelta(seconds=int(self.rng.integers(0, self.cfg.days * 86_400)))
                    amount = int(self.rng.integers(20, 300) * MINOR_UNITS)
                    rows.append(self._row(user, device, ts, "withdrawal", to_amount(amount), behaviour, "withdrawal"))

        frame = pd.DataFrame(rows)
        return frame.sort_values("occurred_at").reset_index(drop=True)

    def _row(self, user: str, device: str, ts: datetime, kind: str, amount: str, behaviour: str, flow: str) -> dict:
        return {
            "user_id": user,
            "device_id": device,
            "occurred_at": ts.isoformat(),
            "kind": kind,
            "flow": flow,
            "amount": amount,
            "behaviour": behaviour,
        }

    def generate(self) -> dict[str, pd.DataFrame]:
        labels = self.assign_behaviours()
        devices = self.build_devices(labels)
        activity = self.build_activity(labels, devices)
        return {
            "devices": devices,
            "activity": activity,
            "labels": pd.DataFrame(
                [{"user_id": u, "behaviour": b} for u, b in sorted(labels.items(), key=lambda kv: kv[0])]
            ),
        }


def generate(config: GeneratorConfig | None = None) -> dict[str, pd.DataFrame]:
    return TrafficGenerator(config).generate()

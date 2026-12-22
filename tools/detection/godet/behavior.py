"""Synthetic player behaviour and real-world event simulation.

Two features from the brief, sharing one module because they compose:

* **#5 synthetic user behaviour** — login attempts and deposit/withdrawal
  sequences in the shapes real players produce: the bursty, irregular cadence of a
  human versus the metronome of a bot, credential-stuffing runs, deposit-then-play
  funnels, and cash-out patterns.
* **#6 real-world event simulation** — sports fixtures and lottery draws that
  drive betting volume. This one earns its keep as a *false-positive* control:
  a legitimate football match produces a huge, spiky, round-amount-heavy surge in
  betting. If your detector cannot tell that from fraud, it is unusable, because
  this surge happens every weekend.

Everything is synthetic and tagged; nothing here touches a live service.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from .netspoof import SpoofedClient, spoofed_clients

SYNTHETIC_COLUMN = "synthetic"
SYNTHETIC_VALUE = "godet-synthetic"


def _marked(rows: list[dict]) -> pd.DataFrame:
    df = pd.DataFrame(rows)
    df[SYNTHETIC_COLUMN] = SYNTHETIC_VALUE
    return df


# ---------------------------------------------------------------------------
# #5 Synthetic user behaviour
# ---------------------------------------------------------------------------

LOGIN_SUCCESS = "login_success"
LOGIN_FAILURE = "login_failure"
CREDENTIAL_STUFFING = "credential_stuffing"
BOT_LOGIN_CADENCE = "bot_login_cadence"
DEPOSIT = "deposit"
WITHDRAWAL = "withdrawal"
DEPOSIT_PLAY_CYCLE = "deposit_play_cycle"
INSTANT_CASH_OUT = "instant_cash_out"

BEHAVIOURS = (
    LOGIN_SUCCESS,
    LOGIN_FAILURE,
    CREDENTIAL_STUFFING,
    BOT_LOGIN_CADENCE,
    DEPOSIT,
    WITHDRAWAL,
    DEPOSIT_PLAY_CYCLE,
    INSTANT_CASH_OUT,
)


@dataclass
class BehaviourConfig:
    n_players: int = 60
    days: int = 21
    seed: int = 20260927
    share_evasive: float = 0.25
    # a real service would have a far higher baseline failure rate; 0.12 is
    # generous to the honest population
    benign_login_failure_rate: float = 0.12


def _player_id(index: int) -> str:
    return f"beh-{index:05d}"


def generate_login_behaviour(cfg: BehaviourConfig | None = None) -> pd.DataFrame:
    """Login attempts in human and machine cadences.

    Human cadence is bursty with long idle gaps and irregular intervals; bot
    cadence is a fixed-period metronome and 24/7. Those two signatures are what a
    session-based behavioural detector keys on, so the generator has to produce
    both cleanly or the feature is untestable.
    """
    cfg = cfg or BehaviourConfig()
    rng = np.random.default_rng(cfg.seed)
    rows: list[dict] = []
    start = pd.Timestamp("2026-09-01T00:00:00Z")

    for i in range(cfg.n_players):
        pid = _player_id(i)
        evasive = rng.random() < cfg.share_evasive
        clients = spoofed_clients(1, seed=cfg.seed + i)
        client = clients[0]
        device = f"dev-{i:05d}"
        n_days = int(rng.integers(1, cfg.days + 1))

        for d in range(n_days):
            if evasive and rng.random() < 0.3:
                behaviour = CREDENTIAL_STUFFING
                attempts = int(rng.integers(20, 200))
            elif evasive:
                behaviour = BOT_LOGIN_CADENCE
                attempts = int(rng.integers(6, 14))
            else:
                behaviour = LOGIN_SUCCESS
                attempts = int(rng.integers(1, 5))

            if evasive and behaviour == CREDENTIAL_STUFFING:
                # one burst of failures on one address, then a success
                base = start + pd.Timedelta(days=d, hours=int(rng.integers(0, 24)))
                for k in range(attempts):
                    rows.append(
                        {
                            "user_id": pid,
                            "device_id": device,
                            "ip": client.address,
                            "occurred_at": (base + pd.Timedelta(seconds=int(rng.integers(0, 90)))).strftime(
                                "%Y-%m-%dT%H:%M:%S%z"
                            ),
                            "result": "failure",
                            "behaviour": behaviour,
                        }
                    )
                rows.append(
                    {
                        "user_id": pid,
                        "device_id": device,
                        "ip": client.address,
                        "occurred_at": (base + pd.Timedelta(minutes=3)).strftime("%Y-%m-%dT%H:%M:%S%z"),
                        "result": "success",
                        "behaviour": behaviour,
                    }
                )
                continue

            if evasive and behaviour == BOT_LOGIN_CADENCE:
                base = start + pd.Timedelta(days=d)
                # exact period, all day, every day: the metronome
                for k in range(attempts * 4):
                    at = base + pd.Timedelta(minutes=5 * k)
                    rows.append(
                        {
                            "user_id": pid,
                            "device_id": device,
                            "ip": client.address,
                            "occurred_at": at.strftime("%Y-%m-%dT%H:%M:%S%z"),
                            "result": "success",
                            "behaviour": behaviour,
                        }
                    )
                continue

            # honest player: a few sessions, irregular, daytime
            for k in range(attempts):
                at = start + pd.Timedelta(
                    days=d, hours=int(rng.integers(7, 23)), minutes=int(rng.integers(0, 60))
                )
                failed = rng.random() < cfg.benign_login_failure_rate
                rows.append(
                    {
                        "user_id": pid,
                        "device_id": device,
                        "ip": client.address,
                        "occurred_at": at.strftime("%Y-%m-%dT%H:%M:%S%z"),
                        "result": "failure" if failed else "success",
                        "behaviour": LOGIN_FAILURE if failed else behaviour,
                    }
                )
    return _marked(rows)


def generate_payment_behaviour(cfg: BehaviourConfig | None = None) -> pd.DataFrame:
    """Deposit/withdrawal sequences in the shapes that matter.

    Honest players deposit, play over days, and cash out with a lag. The evasive
    shapes are: deposit and immediately cash most of it back (pass-through), a
    single instant large cash-out, and many small deposits that sum past a
    review threshold.
    """
    cfg = cfg or BehaviourConfig()
    rng = np.random.default_rng(cfg.seed + 1)
    rows: list[dict] = []
    start = pd.Timestamp("2026-09-01T00:00:00Z")

    def emit(pid: str, device: str, ip: str, flow: str, amount: float, day: int, behaviour: str) -> None:
        at = start + pd.Timedelta(days=day, hours=int(rng.integers(0, 24)), minutes=int(rng.integers(0, 60)))
        rows.append(
            {
                "user_id": pid,
                "device_id": device,
                "ip": ip,
                "flow": flow,
                "amount": f"{amount:.8f}",
                "occurred_at": at.strftime("%Y-%m-%dT%H:%M:%S%z"),
                "behaviour": behaviour,
            }
        )

    for i in range(cfg.n_players):
        pid = _player_id(i)
        device = f"dev-{i:05d}"
        ip = spoofed_clients(1, seed=cfg.seed + 1000 + i)[0].address
        roll = rng.random()
        day = 0

        if roll < cfg.share_evasive * 0.4:
            behaviour = INSTANT_CASH_OUT
            emit(pid, device, ip, "deposit", float(rng.integers(2000, 12000)), 0, behaviour)
            emit(pid, device, ip, "withdrawal", float(rng.integers(1800, 11500)), 0, behaviour)
        elif roll < cfg.share_evasive:
            behaviour = DEPOSIT_PLAY_CYCLE
            total = float(rng.integers(1000, 9000))
            emit(pid, device, ip, "deposit", total, 0, behaviour)
            for _ in range(int(rng.integers(6, 30))):
                emit(pid, device, ip, "deposit", float(rng.integers(10, 120)), int(rng.integers(1, 12)), behaviour)
            emit(pid, device, ip, "withdrawal", total * float(rng.uniform(0.85, 0.99)), int(rng.integers(3, 20)), behaviour)
        else:
            # honest: deposit, play, cash out with a lag, sometimes a small top-up
            emit(pid, device, ip, "deposit", float(rng.integers(20, 400)), 0, DEPOSIT)
            for _ in range(int(rng.integers(2, 10))):
                emit(pid, device, ip, "deposit", float(rng.integers(10, 150)), int(rng.integers(1, cfg.days + 1)), DEPOSIT)
            if rng.random() < 0.4:
                emit(pid, device, ip, "withdrawal", float(rng.integers(15, 300)), int(rng.integers(0, cfg.days + 1)), WITHDRAWAL)
    return _marked(rows)


# ---------------------------------------------------------------------------
# #6 Real-world event simulation (the false-positive control)
# ---------------------------------------------------------------------------

EVENT_KICKOFF = "kickoff"
EVENT_DERBY = "derby"
EVENT_FINAL = "final"
EVENT_LOTTERY_DRAW = "lottery_draw"
EVENT_DOUBLE_CHANCE = "double_chance"

EVENTS = (EVENT_KICKOFF, EVENT_DERBY, EVENT_FINAL, EVENT_LOTTERY_DRAW, EVENT_DOUBLE_CHANCE)

# Multiplier on baseline betting volume while an event is live. A derby or a
# lottery draw is a legitimate reason for a huge, round-amount-heavy surge.
EVENT_INTENSITY = {
    EVENT_KICKOFF: 4.0,
    EVENT_DERBY: 12.0,
    EVENT_FINAL: 9.0,
    EVENT_LOTTERY_DRAW: 20.0,
    EVENT_DOUBLE_CHANCE: 3.0,
}


@dataclass
class EventConfig:
    n_events: int = 24
    days: int = 21
    n_bettors_per_event: int = 400
    seed: int = 20260927
    start: str = "2026-09-05T00:00:00Z"


@dataclass
class SimulatedEvent:
    event_id: str
    kind: str
    starts_at: pd.Timestamp
    duration_hours: float
    intensity: float
    bettors: int


@dataclass
class EventSimulation:
    events: list[SimulatedEvent] = field(default_factory=list)
    activity: pd.DataFrame | None = None
    labels: pd.DataFrame | None = None

    def events_by_kind(self) -> dict[str, int]:
        counts: dict[str, int] = {}
        for e in self.events:
            counts[e.kind] = counts.get(e.kind, 0) + 1
        return counts


def simulate_events(cfg: EventConfig | None = None) -> EventSimulation:
    """Generate legitimate betting surges tied to real-world events.

    All rows are labelled `benign`. The purpose is a false-positive control: score
    the detector on this and any fraud flag is a false positive caused by the
    event, not by the player. A rule that fires on a lottery draw is measuring the
    calendar, not risk.
    """
    cfg = cfg or EventConfig()
    rng = np.random.default_rng(cfg.seed)
    start = pd.Timestamp(cfg.start)
    events: list[SimulatedEvent] = []
    rows: list[dict] = []

    # a quiet baseline so we can measure the surge against it
    for d in range(cfg.days):
        n_base = int(cfg.n_bettors_per_event * 0.4)
        for _ in range(n_base):
            at = start + pd.Timedelta(days=d, hours=int(rng.integers(0, 24)), minutes=int(rng.integers(0, 60)))
            amount = float(rng.integers(2, 60))
            rows.append(
                {
                    "user_id": f"pub-{rng.integers(0, 10_000):06d}",
                    "event_id": "",
                    "event_kind": "none",
                    "amount": f"{amount:.8f}",
                    "occurred_at": at.strftime("%Y-%m-%dT%H:%M:%S%z"),
                    "behaviour": "benign_event_control",
                }
            )

    for e in range(cfg.n_events):
        kind = EVENTS[int(rng.integers(0, len(EVENTS)))]
        intensity = EVENT_INTENSITY[kind]
        duration = 3.0 if kind != EVENT_LOTTERY_DRAW else 0.5
        day = int(rng.integers(0, cfg.days))
        begins = start + pd.Timedelta(days=day, hours=int(rng.integers(12, 22)))
        n_bettors = int(cfg.n_bettors_per_event * intensity * float(rng.uniform(0.7, 1.3)))
        event_id = f"ev-{e:04d}"
        events.append(SimulatedEvent(event_id, kind, begins, duration, intensity, n_bettors))

        for _ in range(n_bettors):
            # event bettors skew to round stakes, which is exactly the shape
            # our round-amount rule keys on
            if rng.random() < 0.7:
                amount = float(rng.choice([10, 20, 25, 50, 100, 200, 500]))
            else:
                amount = float(rng.integers(5, 300))
            at = begins + pd.Timedelta(minutes=float(rng.uniform(0, duration * 60)))
            rows.append(
                {
                    "user_id": f"pub-{rng.integers(0, 10_000):06d}",
                    "event_id": event_id,
                    "event_kind": kind,
                    "amount": f"{amount:.8f}",
                    "occurred_at": at.strftime("%Y-%m-%dT%H:%M:%S%z"),
                    "behaviour": "benign_event",
                }
            )

    activity = _marked(rows)
    labels = _marked([{"user_id": r["user_id"], "behaviour": "benign"} for r in rows])
    return EventSimulation(events=events, activity=activity, labels=labels)


def event_false_positive_risk(simulation: EventSimulation, flags: set[str]) -> dict[str, int]:
    """How many event-driven accounts would be flagged, by event kind.

    A non-zero count here is a documented false-positive source: the detector is
    reacting to a football match, so the rule needs corroboration.
    """
    if simulation.activity is None:
        return {}
    df = simulation.activity
    counts: dict[str, int] = {}
    for kind, group in df.groupby("event_kind"):
        if kind == "none":
            continue
        flagged = {u for u in group["user_id"].unique() if u in flags}
        if flagged:
            counts[kind] = len(flagged)
    return counts

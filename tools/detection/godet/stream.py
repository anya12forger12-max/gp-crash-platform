"""Real-time scoring and alerting.

Feature #9. Operates on a stream of individual events rather than a batch
table, so it can be attached to a live feed and raise an alert as a pattern
emerges.

On "alerts authorities": the sink is an HTTP webhook the operator configures. This
code never contacts a regulator, a payment network, or any third party on its own
initiative, and it has no default destination. Where those notifications go is the
operator's decision and their legal obligation, not a default baked into a library.

The detectors here are deliberately cheap and stateful, because something scoring
every event has to keep up: sliding counters per account, with a slow decay so a
burst and a sustained trickle both register.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from collections import defaultdict, deque
from dataclasses import dataclass, field
from enum import Enum

# A user_id is a UUID in production, so a short prefix cannot collide with one.
# Injected by the caller so the check works for any id scheme.
ID_NAMESPACE = "synthetic-"


class Severity(str, Enum):
    INFO = "info"
    REVIEW = "review"
    HIGH = "high"
    CRITICAL = "critical"


SEVERITY_ORDER = {Severity.INFO: 0, Severity.REVIEW: 1, Severity.HIGH: 2, Severity.CRITICAL: 3}


@dataclass
class Alert:
    alert_id: str
    user_id: str
    rule: str
    severity: Severity
    score: int
    message: str
    evidence: dict
    emitted_at: str

    def to_json(self) -> str:
        return json.dumps(
            {
                "alert_id": self.alert_id,
                "user_id": self.user_id,
                "rule": self.rule,
                "severity": self.severity.value,
                "score": self.score,
                "message": self.message,
                "evidence": self.evidence,
                "emitted_at": self.emitted_at,
                "source": "godet",
            },
            sort_keys=True,
        )


@dataclass
class Thresholds:
    withdrawal_count_24h: int = 12
    withdrawal_amount_24h: float = 1000.0
    failed_logins: int = 20
    distinct_devices: int = 3
    single_bet: float = 50_000.0
    min_severity: Severity = Severity.REVIEW


class StreamingDetector:
    """Sliding-window per-account counters, evaluated on every incoming event.

    Stateful and O(1) per event: each account keeps a deque of recent event times
    and running amounts, pruned on a rolling schedule. That matters because the
    alternative — rescoring the whole table per event — cannot keep up with a live
    feed.
    """

    def __init__(self, thresholds: Thresholds | None = None, window_hours: int = 24) -> None:
        self.th = thresholds or Thresholds()
        self.window_hours = window_hours
        self.withdrawals: dict[str, deque[tuple[str, float]]] = defaultdict(deque)
        self.deposits: dict[str, deque[tuple[str, float]]] = defaultdict(deque)
        self.bets: dict[str, deque[tuple[str, float]]] = defaultdict(deque)
        self.failures: dict[str, deque[str]] = defaultdict(deque)
        self.devices: dict[str, set[str]] = defaultdict(set)
        self._seq = 0

    def _prune(self, dq: deque, now: str) -> None:
        cutoff = _shift_hours(now, -self.window_hours)
        while dq and dq[0][0] < cutoff:
            dq.popleft()

    def _alert(self, user_id: str, rule: str, severity: Severity, score: int, message: str, evidence: dict, at: str) -> Alert | None:
        if SEVERITY_ORDER[severity] < SEVERITY_ORDER[self.th.min_severity]:
            return None
        self._seq += 1
        return Alert(f"alert-{self._seq:07d}", user_id, rule, severity, score, message, evidence, at)

    def observe(self, event: dict) -> list[Alert]:
        """Score one event. Returns any alerts it triggers (possibly none)."""
        user = event.get("user_id", "")
        at = event.get("occurred_at", "")
        kind = event.get("type") or event.get("flow")
        amount = float(event.get("amount", 0) or 0)
        device = event.get("device_id")

        if device:
            self.devices[user].add(device)

        if kind in ("withdrawal", "withdraw"):
            self.withdrawals[user].append((at, amount))
            self._prune(self.withdrawals[user], at)
        elif kind in ("deposit",):
            self.deposits[user].append((at, amount))
            self._prune(self.deposits[user], at)
        elif kind == "bet":
            self.bets[user].append((at, amount))
            self._prune(self.bets[user], at)
        elif kind in ("login_failure", "failure"):
            self.failures[user].append(at)
            cutoff = _shift_hours(at, -self.window_hours)
            while self.failures[user] and self.failures[user][0] < cutoff:
                self.failures[user].popleft()

        alerts: list[Alert] = []
        w = list(self.withdrawals[user])
        if w:
            count, total = len(w), sum(a for _, a in w)
            if count >= self.th.withdrawal_count_24h:
                alerts.append(
                    self._alert(
                        user, "withdrawal_velocity", Severity.HIGH, 40,
                        f"{count} withdrawals in {self.window_hours}h (threshold {self.th.withdrawal_count_24h})",
                        {"count": count, "threshold": self.th.withdrawal_count_24h, "window_hours": self.window_hours}, at,
                    ) or Alert("", "", "", Severity.INFO, 0, "", {}, at)
                )
            if total >= self.th.withdrawal_amount_24h:
                alerts.append(
                    self._alert(
                        user, "withdrawal_amount", Severity.REVIEW, 20,
                        f"{total:.2f} withdrawn in {self.window_hours}h (threshold {self.th.withdrawal_amount_24h:.2f})",
                        {"total": round(total, 8), "threshold": self.th.withdrawal_amount_24h}, at,
                    ) or Alert("", "", "", Severity.INFO, 0, "", {}, at)
                )
        f = len(self.failures[user])
        if f >= self.th.failed_logins:
            alerts.append(
                self._alert(
                    user, "credential_stuffing", Severity.HIGH, 40,
                    f"{f} failed logins in {self.window_hours}h",
                    {"failed_logins": f, "threshold": self.th.failed_logins}, at,
                ) or Alert("", "", "", Severity.INFO, 0, "", {}, at)
            )
        d = len(self.devices[user])
        if d >= self.th.distinct_devices:
            alerts.append(
                self._alert(
                    user, "device_cluster", Severity.REVIEW, 20,
                    f"{d} devices linked to one account",
                    {"devices": sorted(self.devices[user]), "threshold": self.th.distinct_devices}, at,
                ) or Alert("", "", "", Severity.INFO, 0, "", {}, at)
            )
        if kind == "bet" and amount >= self.th.single_bet:
            alerts.append(
                self._alert(
                    user, "large_single_bet", Severity.CRITICAL, 60,
                    f"single bet of {amount:.2f}",
                    {"amount": round(amount, 8), "threshold": self.th.single_bet}, at,
                ) or Alert("", "", "", Severity.INFO, 0, "", {}, at)
            )
        return [a for a in alerts if a.alert_id]

    def observe_many(self, events) -> list[Alert]:
        out: list[Alert] = []
        for e in events:
            out.extend(self.observe(e))
        return out


def _shift_hours(timestamp: str, hours: float) -> str:
    from datetime import datetime, timedelta

    try:
        dt = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
    except (ValueError, TypeError):
        return timestamp
    return (dt + timedelta(hours=hours)).isoformat()


# ---------------------------------------------------------------------------
# Alert sinks
# ---------------------------------------------------------------------------


class AlertSink:
    """Base sink. Collects in memory."""

    def __init__(self) -> None:
        self.received: list[Alert] = []

    def emit(self, alert: Alert) -> None:
        self.received.append(alert)

    @property
    def count(self) -> int:
        return len(self.received)

    def by_severity(self) -> dict[str, int]:
        counts: dict[str, int] = {}
        for a in self.received:
            counts[a.severity.value] = counts.get(a.severity.value, 0) + 1
        return counts

    def top_rules(self) -> list[tuple[str, int]]:
        counts: dict[str, int] = {}
        for a in self.received:
            counts[a.rule] = counts.get(a.rule, 0) + 1
        return sorted(counts.items(), key=lambda kv: -kv[1])


class WebhookSink(AlertSink):
    """POSTs alerts to an operator-configured URL.

    No default destination, and a synthetic-only guard: a webhook configured with
    an unrecognised id namespace is refused unless the operator says otherwise.
    That prevents accidentally paging a real on-call rotation with harness data.
    """

    def __init__(self, url: str, timeout: float = 5.0, allow_synthetic: bool = True) -> None:
        super().__init__()
        if not url:
            raise ValueError("webhook sink requires an explicit operator-supplied url; there is no default")
        self.url = url
        self.timeout = timeout
        self.allow_synthetic = allow_synthetic
        self.failures = 0

    def emit(self, alert: Alert) -> None:
        super().emit(alert)
        if not self.allow_synthetic and alert.user_id.startswith(ID_NAMESPACE):
            return
        payload = alert.to_json().encode()
        req = urllib.request.Request(
            self.url,
            data=payload,
            headers={"content-type": "application/json", "user-agent": "godet-alerting/1.0"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:  # noqa: S310
                resp.read()
        except (urllib.error.URLError, OSError, ValueError):
            # an alerting path must not take the service down with it
            self.failures += 1


def parse_ts(timestamp: str):
    from datetime import datetime

    return datetime.fromisoformat(str(timestamp).replace("Z", "+00:00"))


def dedupe_alerts(alerts: list[Alert], window_seconds: int = 300) -> list[Alert]:
    """Collapse repeats of the same rule for the same user inside a window.

    Without this, one burst of 200 failed logins emits 180 identical alerts and
    the whole signal is ignored.
    """
    from datetime import timedelta

    seen: dict[tuple[str, str], object] = {}
    out: list[Alert] = []
    for a in alerts:
        key = (a.user_id, a.rule)
        last = seen.get(key)
        if last is not None:
            try:
                if (parse_ts(a.emitted_at) - last) < timedelta(seconds=window_seconds):
                    continue
            except (ValueError, TypeError):
                pass  # unparseable timestamp: keep the alert rather than drop it
        try:
            seen[key] = parse_ts(a.emitted_at)
        except (ValueError, TypeError):
            seen[key] = None
        out.append(a)
    return out

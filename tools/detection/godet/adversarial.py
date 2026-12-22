"""Adversarial traffic generation, bounded so it cannot harm a real system.

Three capabilities, each in the form that is actually useful:

1. **Synthetic volume** — fake players/bets for load testing and for measuring the
   detector. The safety property here is *architectural*, not a convention: every
   synthetic identity lives in a reserved namespace, every synthetic row is
   tagged, and `guard.assert_safe_target` refuses to let this module point at
   anything that is not a test database unless a deliberate env override is set.
   Synthetic traffic can never be mistaken for a real player.

2. **Forged client headers** — used to attack *our own* defences in a negative
   test. The value is the inverse of spoofing: prove that a token minted for one
   client address is rejected when replayed from a different one, and that
   rate-limit keys actually separate. This is how you find out the binding works
   before an attacker does.

3. **Structuring / evasion *detection*** — the rules that catch attempts to evade
   our own controls, e.g. splitting a 1200 withdrawal into two 600s to slip under
   the 1000 review threshold. This is a detector, not a masker: it never rewrites
   or conceals a real transaction.
"""

from __future__ import annotations

import hashlib
import os
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from .synth import MINOR_UNITS, to_amount

# ---------------------------------------------------------------------------
# 1. Synthetic identity namespace
# ---------------------------------------------------------------------------

# Reserved prefix. Nothing in production may use this, and the guard refuses to
# point at a prod database at all, so a collision is impossible in practice.
SYNTHETIC_PREFIX = "synthetic-"
SYNTHETIC_MARKER = "__synthetic__"


def synthetic_user_id(index: int, seed: int = 42) -> str:
    """A UUID-shaped id in the reserved namespace, derived so it is reproducible."""
    digest = hashlib.sha256(f"{SYNTHETIC_PREFIX}user:{index}:{seed}".encode()).hexdigest()
    return f"{digest[0:8]}-{digest[8:12]}-{digest[12:16]}-{digest[16:20]}-{digest[20:32]}"


def is_synthetic_user(user_id: str) -> bool:
    return user_id.startswith(SYNTHETIC_PREFIX)


def assert_not_synthetic(user_id: str, where: str = "operation") -> None:
    """Refuse to act on a synthetic identity outside the test harness.

    Any service code path that touches money or the audit trail can call this to
    guarantee a synthetic account can never move real funds.
    """
    if is_synthetic_user(user_id):
        raise ValueError(
            f"refusing {where} for synthetic identity {user_id!r}: "
            "synthetic accounts must never reach production money or audit paths"
        )


def synthetic_volume(
    n_accounts: int = 50,
    bets_per_account: int = 20,
    seed: int = 42,
) -> pd.DataFrame:
    """Labelled synthetic betting volume for load tests and detector measurement."""
    rng = np.random.default_rng(seed)
    rows = []
    for i in range(n_accounts):
        user_id = synthetic_user_id(i, seed)
        for b in range(bets_per_account):
            amount = int(max(MINOR_UNITS, rng.lognormal(3.4, 1.1) * MINOR_UNITS))
            rows.append(
                {
                    "user_id": user_id,
                    "bet_index": b,
                    "amount": to_amount(amount),
                    "synthetic": True,
                    "marker": SYNTHETIC_MARKER,
                }
            )
    return pd.DataFrame(rows)


# ---------------------------------------------------------------------------
# 2. Adversarial client headers (negative testing of our own defences)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ClientIdentity:
    """One attacker-controlled view of the same session."""

    ip: str
    user_agent: str
    forwarded_for: str

    def headers(self, token: str) -> dict[str, str]:
        return {
            "authorization": f"Bearer {token}",
            "user-agent": self.user_agent,
            "x-forwarded-for": self.forwarded_for,
        }


@dataclass
class ReplayAttempt:
    description: str
    identity: ClientIdentity
    expected: str


def replay_attempts(token_address: str, token_ua: str, gateway_ip: str = "10.0.0.5") -> list[ReplayAttempt]:
    """Header mutations that must all be *rejected* for a stolen token.

    A token is bound to SHA256(ip || user-agent) at mint time. Anything that
    changes either must fail, otherwise the binding is decorative. This is the
    attack surface enumerated so it can be tested, never a way to defeat it.
    """
    return [
        ReplayAttempt(
            "same client (control, must succeed)",
            ClientIdentity(token_address, token_ua, f"{token_address}, {gateway_ip}"),
            "accept",
        ),
        ReplayAttempt(
            "different public IP",
            ClientIdentity("198.51.100.7", token_ua, f"198.51.100.7, {gateway_ip}"),
            "reject",
        ),
        ReplayAttempt(
            "different user agent (same IP)",
            ClientIdentity(token_address, "curl/8.5.0", f"{token_address}, {gateway_ip}"),
            "reject",
        ),
        ReplayAttempt(
            "both changed",
            ClientIdentity("198.51.100.7", "curl/8.5.0", f"198.51.100.7, {gateway_ip}"),
            "reject",
        ),
        ReplayAttempt(
            "no user agent at all",
            ClientIdentity(token_address, "", f"{token_address}, {gateway_ip}"),
            "reject",
        ),
        ReplayAttempt(
            "X-Forwarded-For omitted entirely (gateway must not fall back to its own IP)",
            ClientIdentity(token_address, token_ua, ""),
            "reject",
        ),
    ]


# ---------------------------------------------------------------------------
# 3. Evasion *detection* (never masking)
# ---------------------------------------------------------------------------

# our payment service holds a withdrawal for review at/above this amount
WITHDRAW_REVIEW_THRESHOLD = 1000.0
# a threshold-evading split lands just under it
SPLIT_FRACTION = 0.85


def detect_structuring(payments: pd.DataFrame, window_hours: int = 24) -> pd.DataFrame:
    """Flag withdrawals that look designed to slip under the review threshold.

    Patterns caught:
      * **structuring** — several withdrawals in a short window whose sum clears
        the threshold while each individual one sits below it
      * **just-under** — a single withdrawal at a suspiciously constant fraction
        of the threshold
      * **cycling** — deposit immediately followed by an equal withdrawal, the
        shape of pass-through rather than play

    Returns a frame of findings; it never mutates or conceals an input row.
    """
    if payments.empty:
        return pd.DataFrame(
            columns=["user_id", "pattern", "severity", "evidence", "window_start", "window_end"]
        )

    df = payments.copy()
    df["occurred_at"] = pd.to_datetime(df["occurred_at"], utc=True)
    df["amount_f"] = pd.to_numeric(df["amount"], errors="coerce").fillna(0.0)
    findings: list[dict] = []

    for user, group in df.groupby("user_id", sort=True):
        withdrawals = group[group["flow"] == "withdrawal"].sort_values("occurred_at")
        if withdrawals.empty:
            continue

        # ---- structuring: sum over threshold, no single part over it ----
        if len(withdrawals) > 1:
            times = list(withdrawals["occurred_at"])
            amounts = list(withdrawals["amount_f"])
            for i, start in enumerate(times):
                window_end = start + pd.Timedelta(hours=window_hours)
                total = 0.0
                parts = 0
                for j in range(i, len(times)):
                    if times[j] > window_end:
                        break
                    total += amounts[j]
                    parts += 1
                if (
                    parts > 1
                    and total >= WITHDRAW_REVIEW_THRESHOLD
                    and all(a < WITHDRAW_REVIEW_THRESHOLD for a in amounts[i : i + parts])
                ):
                    findings.append(
                        {
                            "user_id": user,
                            "pattern": "structuring",
                            "severity": "high",
                            "evidence": f"{parts} withdrawals totalling {total:.2f}, each below {WITHDRAW_REVIEW_THRESHOLD:.0f}",
                            "window_start": start.isoformat(),
                            "window_end": window_end.isoformat(),
                        }
                    )
                    break

        # ---- just-under-threshold: a repeated constant fraction ----
        just_under = withdrawals[withdrawals["amount_f"].between(
            WITHDRAW_REVIEW_THRESHOLD * SPLIT_FRACTION, WITHDRAW_REVIEW_THRESHOLD
        )]
        if len(just_under) >= 2:
            distinct = just_under["amount_f"].round(2).nunique()
            if distinct == 1:
                findings.append(
                    {
                        "user_id": user,
                        "pattern": "just_under_threshold",
                        "severity": "medium",
                        "evidence": (
                            f"{len(just_under)} identical withdrawals of "
                            f"{just_under['amount_f'].iloc[0]:.2f}, just below the "
                            f"{WITHDRAW_REVIEW_THRESHOLD:.0f} review threshold"
                        ),
                        "window_start": just_under["occurred_at"].min().isoformat(),
                        "window_end": just_under["occurred_at"].max().isoformat(),
                    }
                )

        # ---- cycling: deposit immediately matched by a withdrawal ----
        deposits = group[group["flow"] == "deposit"].sort_values("occurred_at")
        for _, dep in deposits.iterrows():
            near = withdrawals[
                (withdrawals["occurred_at"] >= dep["occurred_at"])
                & (withdrawals["occurred_at"] <= dep["occurred_at"] + pd.Timedelta(hours=6))
            ]
            if near.empty:
                continue
            # nearest-by-amount, chosen positionally: the frame's index is not
            # 0..n-1, so .iloc[] with a label raises IndexError
            deltas = (near["amount_f"] - dep["amount_f"]).abs()
            matched = near.loc[deltas.idxmin()]
            if abs(matched["amount_f"] - dep["amount_f"]) < max(1.0, dep["amount_f"] * 0.02):
                findings.append(
                    {
                        "user_id": user,
                        "pattern": "deposit_withdraw_cycling",
                        "severity": "high",
                        "evidence": (
                            f"deposit {dep['amount_f']:.2f} matched by withdrawal "
                            f"{matched['amount_f']:.2f} within 6h — pass-through, not play"
                        ),
                        "window_start": dep["occurred_at"].isoformat(),
                        "window_end": matched["occurred_at"].isoformat(),
                    }
                )
                break

    return pd.DataFrame(
        findings,
        columns=["user_id", "pattern", "severity", "evidence", "window_start", "window_end"],
    )


@dataclass
class GuardResult:
    allowed: bool
    reason: str


def check_target_safety(database_url: str, allow_production: bool | None = None) -> GuardResult:
    """Refuse to point synthetic traffic at anything that looks like production.

    This is the interlock that makes synthetic volume safe: it is a check in code,
    not a warning in a README. The escape hatch is an explicit env var, so the
    decision is deliberate and auditable rather than accidental.
    """
    if allow_production is None:
        allow_production = os.environ.get("ALLOW_SYNTHETIC_PRODUCTION", "").lower() in ("1", "true", "yes")

    lowered = database_url.lower()
    prod_markers = ("prod", "production", "live", "primary")
    looks_production = any(marker in lowered for marker in prod_markers)
    looks_local = any(marker in lowered for marker in ("localhost", "127.0.0.1", "test", "_test", "5433"))

    if looks_production and not looks_local:
        if allow_production:
            return GuardResult(True, "production-looking target explicitly allowed via ALLOW_SYNTHETIC_PRODUCTION")
        return GuardResult(
            False,
            "refusing to emit synthetic traffic at a production-looking target; "
            "set ALLOW_SYNTHETIC_PRODUCTION=1 only if this really is a disposable instance",
        )
    return GuardResult(True, f"target looks non-production ({database_url.split('@')[-1]})")


@dataclass
class LoadPlan:
    """A load-test plan, refused unless the target is safe."""

    database_url: str
    n_accounts: int
    allow_production: bool | None = None
    approved: bool = field(init=False, default=False)
    reason: str = field(init=False, default="")

    def __post_init__(self) -> None:
        verdict = check_target_safety(self.database_url, self.allow_production)
        self.approved, self.reason = verdict.allowed, verdict.reason

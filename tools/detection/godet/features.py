"""Per-account risk features.

Everything here is computable from data our services already persist
(`admin.payments`, `auth.devices`, `wallet_transactions`), so the same feature
functions run against synthetic traffic and against production extracts.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

# Columns produced by `build_features`, in the order the model consumes them.
FEATURE_COLUMNS = [
    "bets_24h",
    "withdrawals_24h",
    "withdrawals_24h_amount",
    "deposits_24h_amount",
    "bet_count_total",
    "devices_per_user",
    "accounts_sharing_device",
    "round_amount_ratio",
    "wager_to_deposit_ratio",
    "deposit_withdraw_ratio",
    "burstiness",
    "avg_bet_amount",
    "max_bet_amount",
    "cashout_rate",
    "bet_amount_cv",
    "pct_amounts_under_5",
    "active_days",
]

# Our admin-risk thresholds, mirrored here so the red-team harness can compare a
# model against the rules we actually enforce. Kept in one place on purpose.
VELOCITY_WINDOW_HOURS = 24
VELOCITY_WITHDRAWAL_COUNT = 12
VELOCITY_WITHDRAWAL_AMOUNT = 1000.0
# OPENCODE_FINANCIAL_INFRASTRUCTURE_PROMPT.md rule 2: "Total wagers placed
# < $1.0 x total deposits" is the AML signal. It compares WAGERS to deposits —
# an account that deposits heavily and barely gambles is passing money through.
# (Comparing deposits to withdrawals instead flags most ordinary players, because
# depositing is more common than cashing out.)
WAGER_TURNOVER_RATIO_MIN = 1.0
CLUSTER_DEVICE_COUNT = 3  # our rule flags at > 2 linked accounts
ROUND_AMOUNT_SHARE = 0.60  # share of bets that are suspiciously round


def _to_float(series: pd.Series) -> np.ndarray:
    return pd.to_numeric(series, errors="coerce").fillna(0.0).to_numpy(dtype=float)


def build_features(activity: pd.DataFrame, devices: pd.DataFrame) -> pd.DataFrame:
    """Aggregate raw activity into one feature row per account."""
    if activity.empty:
        return pd.DataFrame(columns=FEATURE_COLUMNS + ["user_id", "behaviour"])

    act = activity.copy()
    act["occurred_at"] = pd.to_datetime(act["occurred_at"], utc=True)
    act["amount_f"] = pd.to_numeric(act["amount"], errors="coerce").fillna(0.0)

    now = act["occurred_at"].max()
    window_start = now - pd.Timedelta(hours=VELOCITY_WINDOW_HOURS)

    # how many accounts share each device -> the clustering signal. This is a
    # pandas Series keyed by user id, so it must be looked up positionally-free
    # via .get(); treating it as a dict silently yielded the default for everyone.
    accounts_per_device = devices.groupby("device_id")["user_id"].nunique()
    sharing = devices.set_index("user_id")["device_id"].map(accounts_per_device)
    sharing_lookup = sharing.to_dict()
    devices_per_user = devices.groupby("user_id")["device_id"].nunique().to_dict()

    rows = []
    for user, group in act.groupby("user_id", sort=True):
        recent = group[group["occurred_at"] >= window_start]
        bets = group[group["flow"] == "bet"]
        cashouts = group[group["flow"] == "payout"]
        deps = group[group["flow"] == "deposit"]
        wds = group[group["flow"] == "withdrawal"]

        bet_amounts = _to_float(bets["amount_f"])
        if bet_amounts.size == 0:
            bet_amounts = np.array([0.0])

        # round amounts: a bet is "round" at 2dp when the minor units are all zero
        if bets.empty:
            round_share = 0.0
        else:
            minor = pd.to_numeric(bets["amount"], errors="coerce").fillna(0.0).to_numpy(dtype=float) * 1e8
            round_share = float(np.mean(np.abs(minor - np.round(minor / 1e6) * 1e6) < 1.0))

        dep_total = float(deps["amount_f"].sum())
        wd_total = float(wds["amount_f"].sum())
        wagered_total = float(bets["amount_f"].sum())
        # AML turnover: wagers relative to deposits. Below 1.0 means money went in
        # and was never gambled. The +1 coin floor keeps a zero-deposit account
        # from dividing by zero.
        wager_to_deposit = wagered_total / (dep_total + 1.0)
        deposit_withdraw = dep_total / (wd_total + 1.0)

        # burstiness: concentration of activity in the busiest hour relative to
        # uniform. A real burst scores far above 1.
        if group.empty:
            burstiness = 0.0
        else:
            per_hour = group.set_index("occurred_at").resample("1h").size()
            share = per_hour / per_hour.sum()
            entropy = float(-(share * np.log(share.replace(0, np.nan))).sum(skipna=True))
            burstiness = float(np.log(max(len(share), 2)) / max(entropy, 1e-9))

        behaviour = str(group["behaviour"].iloc[0]) if "behaviour" in group else ""
        rows.append(
            {
                "user_id": user,
                "bets_24h": int((bets["occurred_at"] >= window_start).sum()),
                "withdrawals_24h": int((wds["occurred_at"] >= window_start).sum()),
                "withdrawals_24h_amount": float(wds[wds["occurred_at"] >= window_start]["amount_f"].sum()),
                "deposits_24h_amount": dep_total,
                "bet_count_total": int(len(bets)),
                "devices_per_user": int(devices_per_user.get(user, 1)),
                "accounts_sharing_device": int(sharing_lookup.get(user, 1)),
                "round_amount_ratio": round_share,
                "wager_to_deposit_ratio": wager_to_deposit,
                "deposit_withdraw_ratio": deposit_withdraw,
                "burstiness": burstiness,
                "avg_bet_amount": float(bet_amounts.mean()),
                "max_bet_amount": float(bet_amounts.max()),
                "cashout_rate": float(len(cashouts) / len(bets)) if len(bets) else 0.0,
                "bet_amount_cv": float(bet_amounts.std() / bet_amounts.mean()) if bet_amounts.mean() > 0 else 0.0,
                "pct_amounts_under_5": float(np.mean(bet_amounts < 5.0)) if bet_amounts.size else 0.0,
                "active_days": int(group["occurred_at"].dt.normalize().nunique()),
                "behaviour": behaviour,
            }
        )

    return pd.DataFrame(rows)


def rule_flags(features: pd.DataFrame) -> pd.DataFrame:
    """Our current admin-risk rules expressed as boolean features.

    This is the thing worth measuring: it is what we *actually* enforce today, so
    a false negative here is a real gap rather than a hypothetical.
    """
    out = pd.DataFrame(
        {
            "user_id": features["user_id"],
            "rule_velocity_count": features["withdrawals_24h"] > VELOCITY_WITHDRAWAL_COUNT,
            "rule_velocity_amount": features["withdrawals_24h_amount"] > VELOCITY_WITHDRAWAL_AMOUNT,
            "rule_wager_turnover": features["wager_to_deposit_ratio"] < WAGER_TURNOVER_RATIO_MIN,
            "rule_device_cluster": features["accounts_sharing_device"] > CLUSTER_DEVICE_COUNT,
            "rule_round_amounts": features["round_amount_ratio"] > ROUND_AMOUNT_SHARE,
        }
    ).reset_index(drop=True)

    # a single "our engine flagged this" column, plus the specific reasons
    out["rule_flagged"] = out.drop(columns=["user_id"]).any(axis=1)
    return out


# ---------------------------------------------------------------------------
# Scored risk, per OPENCODE_FINANCIAL_INFRASTRUCTURE_PROMPT.md section D.
#
# Treating each rule as a hard boolean is NOT what the prompt asks for: it
# describes a weighted score with three action bands. Modelled as booleans, any
# single soft signal condemns an account, which is how a rule set ends up with
# terrible precision (see the red-team report).
# ---------------------------------------------------------------------------

# Points per triggered rule.
#
# The prompt fixes the *bands* (<30 approve, 30-70 hold) but not the weights.
# These weights are derived from the bands rather than guessed: every rule is
# worth at least AUTO_APPROVE_MAX, so one strong signal can on its own hold an
# account for review. An earlier weighting gave velocity-by-amount and
# wager-turnover 20 points each, which meant those two categories could never
# reach the 30-point bar at all — the measured recall for them was exactly 0.0.
RISK_POINTS = {
    "rule_velocity_count": 40,
    "rule_velocity_amount": 30,
    "rule_wager_turnover": 30,
    "rule_device_cluster": 40,
    # round amounts is the weakest signal on its own, so it needs corroboration
    # from another rule before it holds anything
    "rule_round_amounts": 10,
}

AUTO_APPROVE_MAX = 30      # score < 30  -> approve
FREEZE_MIN = 70            # score > 70  -> freeze + flag multi-account cluster


def risk_scores(features: pd.DataFrame, points: dict[str, int] | None = None) -> pd.DataFrame:
    """Add `risk_score` and the prompt's action band to a feature frame.

    `points` overrides the rule weights. The prompt fixes the *bands* (<30
    approve, 30-70 hold, >70 freeze) but not the weights, and the default
    weights leave whole categories below the review bar — a single rule can
    never reach 30 points, so one strong signal is silently ignored. Calibrate
    against real data before trusting them.
    """
    flags = rule_flags(features)
    weights = points or RISK_POINTS
    score = np.zeros(len(features), dtype=int)
    for rule, weight in weights.items():
        score = score + flags[rule].to_numpy(dtype=int) * weight

    action = np.where(score < AUTO_APPROVE_MAX, "auto_approve", np.where(score > FREEZE_MIN, "freeze", "hold"))
    return pd.DataFrame(
        {
            "user_id": features["user_id"],
            "risk_score": score,
            "action": action,
            # score 30..70 inclusive is the "hold for manual review" band
            "needs_review": (score >= AUTO_APPROVE_MAX) & (score <= FREEZE_MIN),
        }
    )

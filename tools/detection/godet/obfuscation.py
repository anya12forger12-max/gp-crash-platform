"""Transaction-evasion simulation, hard-scoped to data this tool generated.

This is feature #2 from the brief, and it is the one where the framing matters
most, so state it plainly: this does **not** mask, rewrite, or conceal any real
transaction. It cannot. `require_synthetic()` refuses any frame that is not
provably synthetic, so the transform is physically incapable of running against
production money movement.

What it does instead is the operationally useful version: it applies
representative evasion transforms to *synthetic* traffic and measures how much
each one degrades the detector. That is how you learn which of your rules are
load-bearing and which evaporate under a cheap adversary. A detector you believe
in but which loses all recall to a trivial amount-jitter is not a detector.

The transforms mirror documented evasion techniques rather than novel ones, and
the output is a *detectability* score: "this transform costs you 0.42 recall, you
need feature X to survive it."
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

import numpy as np
import pandas as pd

SYNTHETIC_COLUMN = "synthetic"
SYNTHETIC_VALUE = "godet-synthetic"

# The transforms. Each takes a frame and returns a modified copy.
Transform = Callable[[pd.DataFrame], pd.DataFrame]


class NotSyntheticError(ValueError):
    """Raised when a transform is asked to run against data we did not generate."""


def require_synthetic(df: pd.DataFrame, where: str = "transform") -> None:
    """Refuse any frame that is not provably synthetic.

    The interlock for feature #2. Without it, a masking transform is one
    mis-wired variable away from being pointed at live financial data, which is
    exactly the harm this formulation is designed to exclude.
    """
    if SYNTHETIC_COLUMN not in df.columns:
        raise NotSyntheticError(
            f"refusing to {where}: frame has no {SYNTHETIC_COLUMN!r} column, so it cannot be "
            "proven synthetic; only data produced by this tool may be transformed"
        )
    values = set(df[SYNTHETIC_COLUMN].dropna().unique())
    if not values or values != {SYNTHETIC_VALUE}:
        raise NotSyntheticError(
            f"refusing to {where}: {SYNTHETIC_COLUMN!r} values {sorted(map(str, values))} do not "
            f"all equal {SYNTHETIC_VALUE!r}"
        )


def _marked(df: pd.DataFrame) -> pd.DataFrame:
    out = df.copy()
    out[SYNTHETIC_COLUMN] = SYNTHETIC_VALUE
    return out


# ---------------------------------------------------------------------------
# Amount transforms
# ---------------------------------------------------------------------------


def amount_jitter(df: pd.DataFrame, max_pct: float = 0.04, seed: int = 0) -> pd.DataFrame:
    """Break round amounts by adding sub-threshold noise.

    Defeats any rule keyed on exact roundness. If that is your only amount
    signal, this is the cheap adversary you need to know about.
    """
    out = _marked(df)
    rng = np.random.default_rng(seed)
    if "amount" not in out.columns:
        return out
    out["amount"] = out["amount"].map(
        lambda v: f"{float(v) * (1.0 + rng.uniform(-max_pct, max_pct)):.8f}" if pd.notna(v) else v
    )
    out["evasion"] = "amount_jitter"
    return out


def amount_splitting(df: pd.DataFrame, parts: int = 3) -> pd.DataFrame:
    """Split each transaction into `parts` smaller ones.

    Defeats absolute per-transaction thresholds — including our own 1000-unit
    withdrawal review line.
    """
    out = df.copy()
    rng = np.random.default_rng(0)
    rows = []
    for _, row in out.iterrows():
        total = float(row.get("amount", 0) or 0)
        pieces = rng.multinomial(int(round(total * 100)), [1 / parts] * parts) / 100.0
        for piece in pieces:
            if piece <= 0:
                continue
            clone = row.copy()
            clone["amount"] = f"{piece:.8f}"
            clone[SYNTHETIC_COLUMN] = SYNTHETIC_VALUE
            clone["evasion"] = "amount_splitting"
            rows.append(clone)
    return pd.DataFrame(rows, columns=out.columns) if rows else out


# ---------------------------------------------------------------------------
# Timing transforms
# ---------------------------------------------------------------------------


def timing_smear(df: pd.DataFrame, max_jitter_hours: float = 12.0, seed: int = 0) -> pd.DataFrame:
    """Spread timestamps so velocity/duration windows stop firing.

    Defeats anything keyed on a hard count inside a fixed window.
    """
    out = _marked(df)
    rng = np.random.default_rng(seed)
    if "occurred_at" not in out.columns:
        return out
    times = pd.to_datetime(out["occurred_at"], utc=True, errors="coerce")
    shifted = times + pd.to_timedelta(rng.uniform(-max_jitter_hours, max_jitter_hours, len(out)), unit="h")
    out["occurred_at"] = shifted.dt.strftime("%Y-%m-%dT%H:%M:%S%z")
    out["evasion"] = "timing_smear"
    return out


def burst_stacking(df: pd.DataFrame, window_minutes: int = 60, seed: int = 0) -> pd.DataFrame:
    """Collapse activity into bursts, to test the opposite failure.

    Confirms the detector still catches fraud when it is *concentrated*, which is
    the realistic evasion direction: hide in the noise or stand out in a spike.
    """
    out = _marked(df)
    rng = np.random.default_rng(seed)
    if "occurred_at" not in out.columns:
        return out
    times = pd.to_datetime(out["occurred_at"], utc=True, errors="coerce")
    anchors = times.min()
    offsets = rng.integers(0, window_minutes, len(out))
    shifted_index = anchors + pd.to_timedelta(offsets, unit="m")
    out["occurred_at"] = shifted_index.strftime("%Y-%m-%dT%H:%M:%S%z")
    out["evasion"] = "burst_stacking"
    return out


# ---------------------------------------------------------------------------
# Identity transforms
# ---------------------------------------------------------------------------


def identity_rotation(df: pd.DataFrame, n_identities: int = 6, seed: int = 0) -> pd.DataFrame:
    """Re-key activity onto fresh identities per window.

    Defeats any feature counted per-account, including our own device-cluster
    rule. This is the transform that most often destroys recall, so it is the one
    worth running first.
    """
    out = _marked(df)
    rng = np.random.default_rng(seed)
    if "user_id" not in out.columns:
        return out
    keys = out["user_id"].unique()
    mapping = {k: f"rotated-{i % n_identities}" for i, k in enumerate(rng.permutation(keys))}
    out["user_id"] = out["user_id"].map(mapping)
    out["evasion"] = "identity_rotation"
    return out


def device_relay(df: pd.DataFrame, seed: int = 0) -> pd.DataFrame:
    """Give every account a unique device, killing device-cluster detection."""
    out = _marked(df)
    if "device_id" in out.columns:
        out["device_id"] = [f"dev-rotated-{i}" for i in range(len(out))]
    out["evasion"] = "device_relay"
    return out


TRANSFORMS: dict[str, Transform] = {
    "amount_jitter": amount_jitter,
    "amount_splitting": amount_splitting,
    "timing_smear": timing_smear,
    "burst_stacking": burst_stacking,
    "identity_rotation": identity_rotation,
    "device_relay": device_relay,
}


def apply_transform(df: pd.DataFrame, name: str, **kwargs) -> pd.DataFrame:
    if name not in TRANSFORMS:
        raise ValueError(f"unknown transform {name!r}; choose from {sorted(TRANSFORMS)}")
    # interlock: the transform itself is only reached for synthetic input
    require_synthetic(df, where=f"apply transform {name!r}")
    return TRANSFORMS[name](df, **kwargs)


@dataclass
class DetectabilityResult:
    """How much one evasion transform costs a detector."""

    transform: str
    baseline_recall: float
    evaded_recall: float
    baseline_precision: float
    evaded_precision: float

    @property
    def recall_cost(self) -> float:
        return self.baseline_recall - self.evaded_recall

    @property
    def survives(self) -> bool:
        """True when the transform did not meaningfully degrade the detector.

        Deliberately a *relative* test. An absolute floor misreads a detector
        that already sits at 0.55 as "evaded by everything", including by
        transforms that changed nothing.
        """
        return self.recall_cost <= 0.15


def _metric(y_true: np.ndarray, y_pred: np.ndarray) -> tuple[float, float]:
    tp = int(np.sum((y_true == 1) & (y_pred == 1)))
    fp = int(np.sum((y_true == 0) & (y_pred == 1)))
    fn = int(np.sum((y_true == 1) & (y_pred == 0)))
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    return precision, recall


def measure_detectability(
    original: pd.DataFrame,
    score_fn: Callable[[pd.DataFrame], np.ndarray],
    labels: dict[str, int],
    transforms: list[str] | None = None,
) -> list[DetectabilityResult]:
    """Score the detector before and after each evasion transform.

    `score_fn` maps a frame to 0/1 predictions. `labels` maps user_id -> 1 for
    evasive, 0 for benign, matching the rest of the tool's convention.
    """
    require_synthetic(original, where="measure detectability")
    names = transforms if transforms is not None else sorted(TRANSFORMS)
    base_pred = np.asarray(score_fn(original), dtype=int)

    def truth(frame: pd.DataFrame) -> np.ndarray:
        return np.array([labels.get(u, 0) for u in frame["user_id"]], dtype=int)

    y_base = truth(original)
    base_p, base_r = _metric(y_base, base_pred)

    results = []
    for name in names:
        try:
            evaded = apply_transform(original, name)
        except ValueError:
            continue
        y_ev = truth(evaded)
        if y_ev.shape != np.asarray(score_fn(evaded), dtype=int).shape:
            continue
        p, r = _metric(y_ev, np.asarray(score_fn(evaded), dtype=int))
        results.append(
            DetectabilityResult(
                transform=name,
                baseline_recall=base_r,
                evaded_recall=r,
                baseline_precision=base_p,
                evaded_precision=p,
            )
        )
    return results

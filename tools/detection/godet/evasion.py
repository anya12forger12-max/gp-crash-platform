"""Evasion-pattern analysis and countermeasure recommendations (feature #4).

Takes the outputs of the other modules — detectability measurements, structuring
findings, the bake-off, the alert log — and turns them into ranked, actionable
insight: which weakness is most costly, what specifically to add, and how to tell
whether the fix worked.

The recommendation set is derived from measured numbers rather than a fixed list,
so it only advises on weaknesses the run actually demonstrated.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import pandas as pd

from .adversarial import WITHDRAW_REVIEW_THRESHOLD, detect_structuring
from .behavior import event_false_positive_risk
from .netspoof import is_reserved


@dataclass
class Finding:
    """One weakness, with the evidence that produced it."""

    title: str
    severity: str
    evidence: str
    countermeasure: str
    verification: str

    def to_dict(self) -> dict:
        return {
            "title": self.title,
            "severity": self.severity,
            "evidence": self.evidence,
            "countermeasure": self.countermeasure,
            "verification": self.verification,
        }


@dataclass
class Analysis:
    findings: list[Finding] = field(default_factory=list)
    summary: dict = field(default_factory=dict)

    def ranked(self) -> list[Finding]:
        order = {"critical": 0, "high": 1, "medium": 2, "low": 3}
        return sorted(self.findings, key=lambda f: order.get(f.severity, 9))

    def as_json(self) -> dict:
        return {"summary": self.summary, "findings": [f.to_dict() for f in self.ranked()]}


def analyse(
    detectability=None,
    bake=None,
    sink=None,
    payments: pd.DataFrame | None = None,
    event_simulation=None,
    activity: pd.DataFrame | None = None,
) -> Analysis:
    """Run every check and return ranked findings with countermeasures."""
    analysis = Analysis()
    summary: dict = {}

    # ---- 1. which evasions actually worked ----
    if detectability:
        broken = [r for r in detectability if not r.survives]
        survived = [r for r in detectability if r.survives]
        summary["evasions_tested"] = len(detectability)
        summary["evasions_that_worked"] = len(broken)
        summary["mean_recall_cost"] = round(
            sum(r.recall_cost for r in detectability) / len(detectability), 4
        ) if detectability else 0.0
        summary["evasions_that_worked_names"] = [r.transform for r in broken]

        if broken:
            worst = min(broken, key=lambda r: r.evaded_recall)
            analysis.findings.append(
                Finding(
                    title=f"Detector recall collapses under `{worst.transform}`",
                    severity="critical" if worst.evaded_recall < 0.2 else "high",
                    evidence=(
                        f"{len(broken)} of {len(detectability)} simulated evasions drove recall below 0.60. "
                        f"Worst: {worst.transform} took recall from {worst.baseline_recall:.3f} to "
                        f"{worst.evaded_recall:.3f} (cost {worst.recall_cost:+.3f})."
                    ),
                    countermeasure=(
                        "Add a feature that is invariant to this transform. For per-account transforms "
                        "(identity_rotation, device_relay) the durable signals are graph features over the "
                        "payment graph — shared payout destinations, shared funding sources, and "
                        "amount-distribution overlap — plus velocity counted on value flow rather than "
                        "on row count. For amount transforms, use amount-distribution distance from the "
                        "cohort median rather than exact roundness."
                    ),
                    verification=(
                        "Re-run `godet evasion` and confirm the transform's post-evasion recall rises above "
                        "0.60. Gate the change in CI with `--max-recall-cost 0.25`."
                    ),
                )
            )
        if survived:
            names = ", ".join(r.transform for r in survived)
            analysis.findings.append(
                Finding(
                    title="Resistant to some evasions — confirm it is not by luck",
                    severity="low",
                    evidence=f"Survived with recall ≥ 0.60: {names}.",
                    countermeasure=(
                        "No change required. Keep these in the regression suite so a future rule change "
                        "cannot silently remove the resistance."
                    ),
                    verification="Keep the transforms in the bake-off corpus; alert if any drops below 0.60.",
                )
            )

    # ---- 2. categorised blind spots ----
    if bake is not None and getattr(bake, "evaluations", None):
        blind = bake.any_behaviour_missed_entirely()
        if blind:
            summary["blind_spots"] = blind
            items = "; ".join(f"{b} missed by {', '.join(n)}" for b, n in sorted(blind.items()))
            analysis.findings.append(
                Finding(
                    title="Detectors miss entire evasion categories",
                    severity="critical",
                    evidence=items,
                    countermeasure=(
                        "Add at least one detector per blind category rather than relying on a single "
                        "aggregate score, and rebalance the training set so the category is represented. "
                        "A model cannot learn a category it never sees."
                    ),
                    verification="`godet bakeoff` exits non-zero while any per-behaviour recall is 0.0.",
                )
            )

    # ---- 3. threshold evasion against our own payment hold ----
    if payments is not None and not payments.empty:
        findings = detect_structuring(payments)
        summary["structuring_findings"] = int(len(findings))
        patterns = findings["pattern"].value_counts().to_dict() if not findings.empty else {}
        if patterns:
            analysis.findings.append(
                Finding(
                    title=f"Threshold evasion is present in the data ({len(findings)} finding(s))",
                    severity="high",
                    evidence=f"Patterns observed: {patterns}. Review hold applies at {WITHDRAW_REVIEW_THRESHOLD:.0f}.",
                    countermeasure=(
                        "Evaluate the hold on a rolling window per account, not per transaction: a single "
                        f"24h total at or above {WITHDRAW_REVIEW_THRESHOLD:.0f} triggers review regardless of "
                        "how many transactions make it up. Add a same-amount repetition check to catch "
                        "deliberate sub-threshold splitting."
                    ),
                    verification="`godet evasion --payments <csv>` reports zero structuring findings.",
                )
            )

    # ---- 4. false positives from real-world events ----
    if event_simulation is not None:
        flags = {a.user_id for a in (sink.received if sink else [])}
        fp = event_false_positive_risk(event_simulation, flags)
        summary["event_false_positives"] = fp
        if fp:
            worst = max(fp.items(), key=lambda kv: kv[1])
            analysis.findings.append(
                Finding(
                    title=f"Legitimate events trigger false positives (`{worst[0]}`)",
                    severity="medium",
                    evidence=(
                        f"{sum(fp.values())} event-driven account(s) flagged; {worst[0]} accounts for "
                        f"{worst[1]}. A lottery draw or derby produces exactly the round-amount, "
                        "high-volume shape risk rules key on."
                    ),
                    countermeasure=(
                        "Do not score on volume alone. Require corroboration: round amounts *and* a "
                        "pass-through or velocity signal. Consider an event calendar as a known-unusual "
                        "window that raises the review bar rather than lowering it."
                    ),
                    verification="Re-run `godet events` and confirm the flagged count falls to zero.",
                )
            )

    # ---- 5. address hygiene ----
    if activity is not None and "ip" in activity.columns and not activity.empty:
        unreserved = [ip for ip in activity["ip"].dropna().unique()[:2000] if not is_reserved(str(ip))]
        summary["non_reserved_addresses"] = len(unreserved)
        if unreserved:
            analysis.findings.append(
                Finding(
                    title="Dataset contains non-reserved IP addresses",
                    severity="high",
                    evidence=f"{len(unreserved)} address(es) are outside IANA-reserved space.",
                    countermeasure=(
                        "Regenerate the dataset. The spoof generator only draws from reserved blocks, so "
                        "a non-reserved address means data came from somewhere else — which is a provenance "
                        "problem, not a formatting problem."
                    ),
                    verification="Re-run and confirm `non_reserved_addresses` is 0.",
                )
            )

    # ---- 6. alert quality ----
    if sink is not None and sink.count:
        from .stream import dedupe_alerts

        deduped = dedupe_alerts(sink.received)
        summary["alerts_raw"] = sink.count
        summary["alerts_deduped"] = len(deduped)
        ratio = len(deduped) / sink.count
        if ratio < 0.5:
            analysis.findings.append(
                Finding(
                    title="Alert volume is dominated by duplicates",
                    severity="medium",
                    evidence=(
                        f"{sink.count} raw alerts collapse to {len(deduped)} after dedupe "
                        f"({ratio:.0%} suppression). Unduped alerting trains the on-call to ignore the feed."
                    ),
                    countermeasure=(
                        "Deduplicate on (account, rule) with a rolling cooldown — `dedupe_alerts` — and "
                        "escalate severity as repeat counts grow instead of re-alerting identically."
                    ),
                    verification="Assert raw-to-deduped ratio ≥ 0.5 in the alerting test.",
                )
            )

    if not analysis.findings:
        analysis.findings.append(
            Finding(
                title="No exploitable weakness found in this run",
                severity="low",
                evidence="All simulated evasions were resisted and no blind spots were measured.",
                countermeasure="No change required. Keep the corpus in regression so drift is visible.",
                verification="Re-run on the next release.",
            )
        )

    analysis.summary = summary
    return analysis

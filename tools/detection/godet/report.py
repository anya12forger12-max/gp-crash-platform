"""Self-contained HTML reporting (features #8 and #10).

Analysts need to *see* what an evasion pattern does, not read a table of floats.
This renders a single `.html` file with inline SVG and no external requests: no
CDN, no fonts fetched, no data leaving the machine. That matters for this tool
specifically — the dataset is synthetic player activity and the operator's
deployment may be offline or air-gapped.

Coverage: #8 evasion-pattern visualisation, #10 trend/pattern analytics over the
generated traffic, plus the bake-off and real-time alert views.
"""

from __future__ import annotations

import html
import json
from dataclasses import dataclass, field

import pandas as pd

PALETTE = ["#5F53E8", "#1B5E20", "#9A6700", "#0D47A1", "#8E24AA", "#B71C1C"]
HEXES = ["#5F53E8", "#6C63FF", "#8E24AA", "#B71C1C", "#9A6700", "#1B5E20", "#0D47A1"]

_CSS = """
:root { --fg:#1A1A20; --muted:#5A5A6E; --bg:#FAFAFC; --card:#FFFFFF;
        --line:#E2E2EC; --good:#1B5E20; --warn:#9A6700; --bad:#B71C1C; }
@media (prefers-color-scheme: dark) {
  :root { --fg:#F0F0F5; --muted:#A0A0B4; --bg:#12121A; --card:#1C1C26;
          --line:#2E2E3C; }
}
* { box-sizing:border-box; }
body { margin:0; padding:32px; background:var(--bg); color:var(--fg);
       font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; }
h1 { font-size:24px; margin:0 0 4px; }
h2 { font-size:17px; margin:32px 0 12px; padding-bottom:6px; border-bottom:1px solid var(--line); }
.sub { color:var(--muted); font-size:13px; margin-bottom:8px; }
.card { background:var(--card); border:1px solid var(--line); border-radius:10px;
        padding:16px; margin-bottom:14px; }
table { border-collapse:collapse; width:100%; font-size:13px; }
th,td { text-align:left; padding:7px 10px; border-bottom:1px solid var(--line); }
th { color:var(--muted); font-weight:600; font-size:11px; text-transform:uppercase;
     letter-spacing:.05em; }
td.num,th.num { text-align:right; font-variant-numeric:tabular-nums; }
.ok { color:var(--good); font-weight:600; } .bad { color:var(--bad); font-weight:600; }
.warn { color:var(--warn); font-weight:600; }
.meter { height:6px; background:var(--line); border-radius:3px; overflow:hidden; min-width:70px; }
.meter > i { display:block; height:100%; background:var(--good); }
.meter.low > i { background:var(--bad); } .meter.mid > i { background:var(--warn); }
.tag { display:inline-block; padding:1px 7px; border-radius:20px; font-size:11px;
       font-weight:600; background:var(--line); }
.grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:12px; }
.kpi { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px; }
.kpi b { display:block; font-size:22px; margin-top:2px; }
svg text { fill:var(--muted); font:11px -apple-system,sans-serif; }
.note { border-left:3px solid var(--warn); padding:8px 12px; margin:10px 0;
        background:var(--card); border-radius:0 6px 6px 0; font-size:13px; }
"""


def _esc(v) -> str:
    return html.escape(str(v))


def _meter(value: float, invert: bool = False) -> str:
    pct = max(0.0, min(1.0, value)) * 100
    cls = "ok" if value >= 0.75 else ("mid" if value >= 0.5 else "low")
    if invert:
        cls = "low" if value >= 0.5 else "ok"
    return f'<div class="meter {cls}"><i style="width:{pct:.0f}%"></i></div>'


def _kpis(items: list[tuple[str, str]]) -> str:
    cells = "".join(f'<div class="kpi"><span class="sub">{_esc(k)}</span><b>{_esc(v)}</b></div>' for k, v in items)
    return f'<div class="grid">{cells}</div>'


def _bar_chart(series: dict[str, float], title: str, width: int = 660, height: int = 170) -> str:
    """Horizontal bars as inline SVG, so the file has zero external assets."""
    if not series:
        return f'<p class="sub">{_esc(title)}: no data</p>'
    items = sorted(series.items(), key=lambda kv: kv[1])
    top = max(v for _, v in items) or 1.0
    label_w, gap, bar_h = 150, 10, 22
    h = max(height, len(items) * (bar_h + gap) + 20)
    parts = [f'<svg viewBox="0 0 {width} {h}" width="100%" role="img" aria-label="{_esc(title)}">']
    for i, (k, v) in enumerate(items):
        y = 10 + i * (bar_h + gap)
        w = (v / top) * (width - label_w - 70)
        colour = HEXES[i % len(HEXES)]
        parts.append(f'<text x="0" y="{y + bar_h - 6}">{_esc(k[:22])}</text>')
        parts.append(
            f'<rect x="{label_w}" y="{y}" width="{max(w, 1):.1f}" height="{bar_h}" rx="3" fill="{colour}"/>'
        )
        parts.append(
            f'<text x="{label_w + w + 7:.1f}" y="{y + bar_h - 6}">{v:.3f}' if v < 1 else
            f'<text x="{label_w + w + 7:.1f}" y="{y + bar_h - 6}">{v:.0f}'
        )
        parts.append("</text>")
    parts.append("</svg>")
    return f'<div class="card"><strong>{_esc(title)}</strong>{"".join(parts)}</div>'


def _line_chart(x: list[str], series: dict[str, list[float]], title: str, width: int = 680, height: int = 200) -> str:
    """Time series as inline SVG polyline."""
    if not x or not series:
        return f'<p class="sub">{_esc(title)}: no data</p>'
    pad_l, pad_r, pad_t, pad_b = 44, 12, 14, 28
    w, h = width, height
    plot_w, plot_h = w - pad_l - pad_r, h - pad_t - pad_b
    flat = [v for vals in series.values() for v in vals] or [0.0]
    vmax = max(flat) or 1.0
    parts = [
        f'<svg viewBox="0 0 {w} {h}" width="100%" role="img" aria-label="{_esc(title)}">',
        f'<line x1="{pad_l}" y1="{pad_t + plot_h}" x2="{pad_l + plot_w}" y2="{pad_t + plot_h}" stroke="var(--line)"/>',
        f'<text x="0" y="{pad_t + 10}">{vmax:.0f}</text>',
        f'<text x="0" y="{pad_t + plot_h}">0</text>',
    ]
    n = len(x)
    for si, (name, vals) in enumerate(series.items()):
        colour = PALETTE[si % len(PALETTE)]
        pts = []
        for i, v in enumerate(vals):
            px = pad_l + (plot_w * i / max(1, n - 1))
            py = pad_t + plot_h - (v / vmax) * plot_h
            pts.append(f"{px:.1f},{py:.1f}")
        parts.append(f'<polyline fill="none" stroke="{colour}" stroke-width="2" points="{" ".join(pts)}"/>')
    for i in (0, n - 1):
        if n and x[i]:
            parts.append(
                f'<text x="{pad_l + (plot_w * i / max(1, n - 1)):.0f}" y="{h - 8}">{_esc(x[i])}</text>'
            )
    for si, name in enumerate(series):
        colour = PALETTE[si % len(PALETTE)]
        lx = pad_l + si * 130
        parts.append(f'<rect x="{lx}" y="0" width="9" height="9" fill="{colour}"/>')
        parts.append(f'<text x="{lx + 13}" y="9">{_esc(name)}</text>')
    parts.append("</svg>")
    return f'<div class="card"><strong>{_esc(title)}</strong>{"".join(parts)}</div>'


def _table(headers: list[str], rows: list[list], numeric: set[int] | None = None) -> str:
    numeric = numeric or set()
    head = "".join(f'<th class="num">{_esc(h)}</th>' if i in numeric else f"<th>{_esc(h)}</th>" for i, h in enumerate(headers))
    body = []
    for r in rows:
        cells = []
        for i, c in enumerate(r):
            cls = ' class="num"' if i in numeric else ""
            cells.append(f"<td{cls}>{c if str(c).startswith('<') else _esc(c)}</td>")
        body.append(f"<tr>{''.join(cells)}</tr>")
    return f"<table><thead><tr>{head}</tr></thead><tbody>{''.join(body)}</tbody></table>"


# ---------------------------------------------------------------------------
# Report sections
# ---------------------------------------------------------------------------


def render_evasion_patterns(results, title: str = "Evasion pattern detectability") -> str:
    """#8: what each evasion technique costs the detector."""
    if not results:
        return '<p class="sub">no detectability results</p>'
    rows = []
    for r in results:
        cls = "ok" if r.survives else "bad"
        verdict = "survives" if r.survives else "evaded"
        rows.append(
            [
                _esc(r.transform),
                f'{r.baseline_recall:.3f}',
                f'<span class="{cls}">{r.evaded_recall:.3f}</span>',
                f"{r.recall_cost:+.3f}",
                f"{r.baseline_precision:.3f}",
                f"{r.evaded_precision:.3f}",
                f'<span class="tag">{verdict}</span>',
            ]
        )
    table = _table(
        ["transform", "recall before", "recall after", "cost", "precision before", "precision after", "verdict"],
        rows,
        numeric={1, 2, 3, 4, 5},
    )
    broken = [r for r in results if not r.survives]
    note = ""
    if broken:
        names = ", ".join(r.transform for r in broken)
        note = (
            f'<div class="note"><strong>{len(broken)} transform(s) break the detector:</strong> {_esc(names)}. '
            "These are the rules to fix first — each is a cheap adversary that costs real recall."
            "</div>"
        )
    return f'<h2>{_esc(title)}</h2>{note}<div class="card">{table}</div>'


def render_bake_off(bake, title: str = "Detector bake-off") -> str:
    """#7: algorithms compared on identical rows."""
    if not bake or not bake.evaluations:
        return '<p class="sub">no bake-off results</p>'
    rows = []
    for ev in sorted(bake.evaluations, key=lambda e: -e.f1):
        rows.append(
            [
                _esc(ev.name),
                f"{ev.precision:.3f}",
                f"{ev.recall:.3f}",
                f"{ev.f1:.3f}",
                _meter(ev.recall),
                str(ev.false_negative),
                str(ev.false_positive),
            ]
        )
    table = _table(
        ["detector", "precision", "recall", "F1", "recall", "missed", "false alarms"],
        rows,
        numeric={1, 2, 3, 5, 6},
    )
    blind = bake.any_behaviour_missed_entirely()
    note = ""
    if blind:
        items = "; ".join(f"{b} (missed by {', '.join(names)})" for b, names in sorted(blind.items()))
        note = (
            f'<div class="note"><strong>Categorised blind spots:</strong> {_esc(items)}. '
            "A per-behaviour recall of zero is more urgent than a mediocre average."
            "</div>"
        )
    kpis = _kpis(
        [
            ("detectors compared", str(len(bake.evaluations))),
            ("train rows", str(bake.train_size)),
            ("test rows", str(bake.test_size)),
            ("features", str(bake.feature_count)),
        ]
    )
    return f'<h2>{_esc(title)}</h2>{kpis}{note}<div class="card">{table}</div>'


def render_alerts(sink, title: str = "Real-time alerts") -> str:
    """#9: what the streaming detector raised."""
    if sink is None or sink.count == 0:
        return f'<h2>{_esc(title)}</h2><p class="sub">no alerts raised</p>'
    by_sev = sink.by_severity()
    rules = dict(sink.top_rules()[:8])
    sev_rows = [[_esc(k), str(v)] for k, v in sorted(by_sev.items(), key=lambda kv: -kv[1])]
    sample = [
        [
            _esc(a.emitted_at),
            _esc(a.user_id),
            _esc(a.rule),
            _esc(a.severity.value),
            str(a.score),
            _esc(a.message),
        ]
        for a in sink.received[:12]
    ]
    kpis = _kpis(
        [
            ("alerts", str(sink.count)),
            ("high", str(by_sev.get("high", 0) + by_sev.get("critical", 0))),
            ("distinct users", str(len({a.user_id for a in sink.received}))),
            ("distinct rules", str(len(rules))),
        ]
    )
    return (
        f'<h2>{_esc(title)}</h2>{kpis}'
        + _bar_chart(rules, "Alerts by rule")
        + f'<div class="card">{_table(["when", "user", "rule", "severity", "score", "message"], sample, numeric={4})}</div>'
        + f'<div class="card"><strong>By severity</strong>{_table(["severity", "count"], sev_rows, numeric={1})}</div>'
    )


def render_trends(activity: pd.DataFrame, title: str = "Traffic trends") -> str:
    """#10: trend analytics over the generated traffic."""
    if activity is None or activity.empty:
        return f'<h2>{_esc(title)}</h2><p class="sub">no activity</p>'
    df = activity.copy()
    df["occurred_at"] = pd.to_datetime(df["occurred_at"], utc=True, errors="coerce")
    df = df.dropna(subset=["occurred_at"])
    if df.empty:
        return f'<h2>{_esc(title)}</h2><p class="sub">no parseable timestamps</p>'

    df["day"] = df["occurred_at"].dt.strftime("%m-%d")
    days = sorted(df["day"].unique())
    flows = [f for f in ("deposit", "withdrawal", "bet") if f in set(df["flow"])]
    series: dict[str, list[float]] = {}
    for flow in flows:
        sub = df[df["flow"] == flow]
        counts = sub.groupby("day").size()
        series[flow] = [float(counts.get(d, 0)) for d in days]

    behaviour_counts: dict[str, float] = {}
    if "behaviour" in df.columns:
        behaviour_counts = {str(k): float(v) for k, v in df["behaviour"].value_counts().head(8).items()}

    total = float(len(df))
    amount_col = "amount_f"
    if "amount" in df.columns:
        df[amount_col] = pd.to_numeric(df["amount"], errors="coerce").fillna(0.0)
        mean_amount = float(df[amount_col].mean()) if total else 0.0
    else:
        mean_amount = 0.0

    kpis = _kpis(
        [
            ("events", f"{int(total):,}"),
            ("days", str(len(days))),
            ("distinct users", f"{df['user_id'].nunique():,}"),
            ("mean amount", f"{mean_amount:.2f}"),
        ]
    )
    out = [f'<h2>{_esc(title)}</h2>{kpis}', _line_chart(days, series, "Event volume by flow")]
    if behaviour_counts:
        out.append(_bar_chart(behaviour_counts, "Events by behaviour"))
    if "flow" in df.columns:
        flow_share = {str(k): float(v) / total for k, v in df["flow"].value_counts().items()}
        out.append(_bar_chart(flow_share, "Flow mix (share of events)"))
    return "".join(out)


def render_structuring(findings: pd.DataFrame, title: str = "Evasion findings") -> str:
    """#2/#4: the structuring / cycling detector's output."""
    if findings is None or findings.empty:
        return f'<h2>{_esc(title)}</h2><p class="sub">no evasion patterns detected</p>'
    rows = [
        [
            _esc(r["user_id"]),
            _esc(r["pattern"]),
            f'<span class="{"bad" if r["severity"] == "high" else "warn"}">{_esc(r["severity"])}</span>',
            _esc(r["evidence"]),
        ]
        for _, r in findings.iterrows()
    ]
    return (
        f'<h2>{_esc(title)}</h2>'
        f'<div class="card">{_table(["user", "pattern", "severity", "evidence"], rows)}</div>'
    )


def render_report(
    *,
    title: str = "Godet — synthetic traffic analytics",
    kpis: list[tuple[str, str]] | None = None,
    trends: pd.DataFrame | None = None,
    detectability: list | None = None,
    bake=None,
    sink=None,
    findings: pd.DataFrame | None = None,
    extra_json: dict | None = None,
) -> str:
    """Assemble the whole self-contained report.

    Dark-mode aware, keyboard legible, and offline: no external stylesheet, font,
    or script is referenced, so the file opens anywhere.
    """
    body = [
        "<!doctype html><html lang='en'><head><meta charset='utf-8'>",
        "<meta name='viewport' content='width=device-width,initial-scale=1'>",
        f"<title>{_esc(title)}</title><style>{_CSS}</style></head><body>",
        f"<h1>{_esc(title)}</h1>",
        '<p class="sub">All data below is synthetic and generated by this tool. '
        "No production system, player, or transaction is involved.</p>",
    ]
    if kpis:
        body.append(_kpis(kpis))
    if detectability is not None:
        body.append(render_evasion_patterns(detectability))
    if bake is not None:
        body.append(render_bake_off(bake))
    if sink is not None:
        body.append(render_alerts(sink))
    if findings is not None:
        body.append(render_structuring(findings))
    if trends is not None:
        body.append(render_trends(trends))
    if extra_json:
        body.append(
            "<h2>Machine-readable</h2><div class='card'>"
            f"<pre style='overflow:auto;font-size:12px'>{_esc(json.dumps(extra_json, indent=2, default=str))}</pre></div>"
        )
    body.append(
        "<p class='sub' style='margin-top:28px'>Generated offline by godet. "
        "Client IP addresses are drawn exclusively from IANA-reserved ranges "
        "(RFC 5737 / 6598 / 3849) and cannot belong to a real network.</p></body></html>"
    )
    return "".join(body)

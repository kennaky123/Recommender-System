"""Silent Online Team-Draft Interleaving statistical analyzer (Domain C -> Domain D, FR-07)."""

from __future__ import annotations

import logging
import math
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from scipy.stats import binomtest, ttest_rel
from tabulate import tabulate

from recsys.evaluation.runner import (
    MetricRecord,
    create_experiment_run,
    fail_experiment_run,
    finalize_experiment_run,
    get_git_commit_short,
    insert_experiment_metrics,
)
from recsys.evaluation.stats import sanitize_json_floats

logger = logging.getLogger(__name__)

POSITIVE_INTERLEAVING_EVENTS: tuple[str, ...] = (
    "click",
    "play_start",
    "play_50",
    "play_complete",
)

INTERLEAVING_SESSIONS_SQL = """
SELECT
  rs.id::text AS session_id,
  rs.interleaving_config->>'algoA' AS algo_a,
  rs.interleaving_config->>'algoB' AS algo_b,
  COUNT(DISTINCT CASE WHEN ri.assigned_team = 'A' THEN ri.id END) AS impr_a,
  COUNT(DISTINCT CASE WHEN ri.assigned_team = 'B' THEN ri.id END) AS impr_b,
  COUNT(DISTINCT CASE WHEN ri.assigned_team = 'A' AND ie.id IS NOT NULL THEN ri.id END) AS clicks_a,
  COUNT(DISTINCT CASE WHEN ri.assigned_team = 'B' AND ie.id IS NOT NULL THEN ri.id END) AS clicks_b
FROM recommendation_sessions rs
LEFT JOIN users u ON u.id = rs.user_id
JOIN recommendation_impressions ri ON ri.session_id = rs.id
LEFT JOIN interaction_events ie
  ON ie.event_type IN ('click', 'play_start', 'play_50', 'play_complete')
  AND (
    ie.impression_id = ri.id
    OR (
      ie.impression_id IS NULL
      AND ie.session_id = ri.session_id
      AND ie.movie_id = ri.movie_id
    )
  )
WHERE rs.interleaving_config IS NOT NULL
  AND rs.placement = %s
  AND (rs.user_id IS NULL OR u.is_synthetic = FALSE)
GROUP BY rs.id, rs.interleaving_config->>'algoA', rs.interleaving_config->>'algoB'
ORDER BY rs.id ASC
""".strip()

_Z_95 = 1.959963984540054


@dataclass(frozen=True)
class InterleavingReport:
    """Aggregated online Team-Draft Interleaving statistics and artifact links."""

    placement: str
    algo_a: str | None
    algo_b: str | None
    total_sessions: int
    decisive_sessions: int
    wins_a: int
    wins_b: int
    ties: int
    win_rate_a: float
    win_rate_a_ci95: tuple[float, float]
    ctr_a: float
    ctr_b: float
    delta_ctr: float
    p_value: float
    paired_p_value: float
    total_clicks_a: int
    total_clicks_b: int
    total_impr_a: int
    total_impr_b: int
    run_id: str | None = None
    report_path: Path | None = None
    is_simulated: bool = False

    def to_dict(self) -> dict[str, Any]:
        """Convert report to a JSON-safe plain dictionary."""
        raw = asdict(self)
        raw["win_rate_a_ci95"] = list(self.win_rate_a_ci95)
        raw["report_path"] = str(self.report_path) if self.report_path is not None else None
        return sanitize_json_floats(raw)


def _wilson_ci95(wins: int, trials: int) -> tuple[float, float]:
    if trials <= 0:
        return (0.0, 1.0)
    p = wins / trials
    z2 = _Z_95 * _Z_95
    denom = 1.0 + z2 / trials
    center = (p + z2 / (2.0 * trials)) / denom
    half_width = (_Z_95 * math.sqrt((p * (1.0 - p) + z2 / (4.0 * trials)) / trials)) / denom
    lo = max(0.0, min(1.0, center - half_width))
    hi = max(0.0, min(1.0, center + half_width))
    return (float(lo), float(hi))


def compute_interleaving_stats(
    sessions: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    """Compute Team-Draft win rate, Wilson 95% CI, CTR, delta CTR, and significance p-values."""
    total_sessions = len(sessions)
    wins_a = 0
    wins_b = 0
    ties = 0
    total_clicks_a = 0
    total_clicks_b = 0
    total_impr_a = 0
    total_impr_b = 0
    clicks_a_vec: list[float] = []
    clicks_b_vec: list[float] = []

    for row in sessions:
        ca = int(row.get("clicks_a", 0) or 0)
        cb = int(row.get("clicks_b", 0) or 0)
        ia = int(row.get("impr_a", 0) or 0)
        ib = int(row.get("impr_b", 0) or 0)

        if ca > cb:
            wins_a += 1
        elif cb > ca:
            wins_b += 1
        else:
            ties += 1

        total_clicks_a += ca
        total_clicks_b += cb
        total_impr_a += ia
        total_impr_b += ib
        clicks_a_vec.append(float(ca))
        clicks_b_vec.append(float(cb))

    decisive_sessions = wins_a + wins_b
    win_rate_a = float(wins_a / decisive_sessions) if decisive_sessions > 0 else 0.5
    win_rate_a_ci95 = _wilson_ci95(wins_a, decisive_sessions)

    ctr_a = float(total_clicks_a / total_impr_a) if total_impr_a > 0 else 0.0
    ctr_b = float(total_clicks_b / total_impr_b) if total_impr_b > 0 else 0.0
    delta_ctr = float(ctr_a - ctr_b)

    if decisive_sessions > 0:
        p_value = float(
            binomtest(wins_a, decisive_sessions, p=0.5, alternative="two-sided").pvalue
        )
        if not math.isfinite(p_value):
            p_value = 1.0
    else:
        p_value = 1.0

    paired_p_value = 1.0
    if total_sessions >= 2:
        arr_a = np.asarray(clicks_a_vec, dtype=np.float64)
        arr_b = np.asarray(clicks_b_vec, dtype=np.float64)
        diff = arr_a - arr_b
        if float(np.std(diff)) > 1e-12:
            t_res = ttest_rel(arr_a, arr_b)
            raw_p = float(t_res.pvalue)
            if math.isfinite(raw_p):
                paired_p_value = raw_p

    return {
        "total_sessions": total_sessions,
        "decisive_sessions": decisive_sessions,
        "wins_a": wins_a,
        "wins_b": wins_b,
        "ties": ties,
        "win_rate_a": win_rate_a,
        "win_rate_a_ci95": win_rate_a_ci95,
        "ctr_a": ctr_a,
        "ctr_b": ctr_b,
        "delta_ctr": delta_ctr,
        "p_value": p_value,
        "paired_p_value": paired_p_value,
        "total_clicks_a": total_clicks_a,
        "total_clicks_b": total_clicks_b,
        "total_impr_a": total_impr_a,
        "total_impr_b": total_impr_b,
    }


def _write_interleaving_reports(
    output_dir: Path,
    report: InterleavingReport,
) -> Path:
    output_dir.mkdir(parents=True, exist_ok=True)
    md_path = output_dir / "interleaving_summary.md"
    csv_path = output_dir / "interleaving_summary.csv"

    row = {
        "placement": report.placement,
        "algo_a": report.algo_a or "-",
        "algo_b": report.algo_b or "-",
        "total_sessions": report.total_sessions,
        "decisive_sessions": report.decisive_sessions,
        "wins_a": report.wins_a,
        "wins_b": report.wins_b,
        "ties": report.ties,
        "win_rate_a": report.win_rate_a,
        "ci95_low": report.win_rate_a_ci95[0],
        "ci95_high": report.win_rate_a_ci95[1],
        "ctr_a": report.ctr_a,
        "ctr_b": report.ctr_b,
        "delta_ctr": report.delta_ctr,
        "binomial_p_value": report.p_value,
        "paired_p_value": report.paired_p_value,
    }
    pd.DataFrame([row]).to_csv(csv_path, index=False)

    table = tabulate([row], headers="keys", tablefmt="github", floatfmt=".4f")
    lines = [
        "# Online Team-Draft Interleaving Summary",
        "",
        f"- **Placement:** `{report.placement}`",
        f"- **Algorithms:** `{report.algo_a or 'none'}` vs `{report.algo_b or 'none'}`",
        f"- **Run ID:** `{report.run_id or 'no-db'}`",
        "",
        table,
        "",
    ]
    md_path.write_text("\n".join(lines), encoding="utf-8")
    return md_path


def analyze_interleaving_sessions(
    conn: Any | None,
    placement: str = "home_for_you",
    *,
    output_dir: Path | None = None,
    persist: bool = True,
) -> InterleavingReport:
    """Query Domain C interleaving sessions (excluding synthetic users) and persist to Domain D."""
    sessions_by_pair: dict[tuple[str | None, str | None], list[dict[str, Any]]] = defaultdict(list)

    if conn is not None:
        with conn.cursor() as cur:
            cur.execute(INTERLEAVING_SESSIONS_SQL, (placement,))
            raw_rows = cur.fetchall()
        for row in raw_rows:
            _, algo_a, algo_b, impr_a, impr_b, clicks_a, clicks_b = row
            pair = (
                str(algo_a) if algo_a is not None else None,
                str(algo_b) if algo_b is not None else None,
            )
            sessions_by_pair[pair].append(
                {
                    "impr_a": int(impr_a or 0),
                    "impr_b": int(impr_b or 0),
                    "clicks_a": int(clicks_a or 0),
                    "clicks_b": int(clicks_b or 0),
                }
            )

    algo_a: str | None = None
    algo_b: str | None = None
    session_rows: list[dict[str, Any]] = []
    if sessions_by_pair:
        sorted_pairs = sorted(
            sessions_by_pair.items(),
            key=lambda kv: (-len(kv[1]), kv[0][0] or "", kv[0][1] or ""),
        )
        (algo_a, algo_b), session_rows = sorted_pairs[0]
        if len(sorted_pairs) > 1:
            logger.warning(
                "Multiple interleaving algorithm pairs found for placement=%s (%d distinct pairs); "
                "analyzing dominant pair (%s vs %s, n=%d sessions) only.",
                placement,
                len(sorted_pairs),
                algo_a,
                algo_b,
                len(session_rows),
            )

    stats = compute_interleaving_stats(session_rows)
    run_id: str | None = None

    if conn is not None and persist:
        run_id = create_experiment_run(
            conn,
            name=f"online_interleaving_{placement}",
            experiment_type="online_interleaving_eval",
            split_config={
                "protocol": "online_team_draft_interleaving",
                "placement": placement,
                "excludeSynthetic": True,
                "positiveEvents": list(POSITIVE_INTERLEAVING_EVENTS),
            },
            dataset_stats={
                "totalSessions": stats["total_sessions"],
                "decisiveSessions": stats["decisive_sessions"],
                "algoA": algo_a,
                "algoB": algo_b,
            },
            git_commit=get_git_commit_short(),
        )
        try:
            label_a = algo_a or "team_a"
            label_b = algo_b or "team_b"
            record = MetricRecord(
                algorithm_name=f"{label_a}_vs_{label_b}",
                eval_k=8,
                hyperparams={
                    "placement": placement,
                    "algoA": algo_a,
                    "algoB": algo_b,
                    "method": "team_draft",
                },
                rmse=None,
                mae=None,
                nmae=None,
                precision_at_k=None,
                recall_at_k=None,
                f1_at_k=None,
                mrr=None,
                ndcg_at_k=None,
                catalog_coverage=None,
                intra_list_diversity=None,
                novelty=None,
                serendipity=None,
                avg_latency_ms=None,
                extra_metrics=sanitize_json_floats(
                    {
                        "placement": placement,
                        "totalSessions": stats["total_sessions"],
                        "decisiveSessions": stats["decisive_sessions"],
                        "winsA": stats["wins_a"],
                        "winsB": stats["wins_b"],
                        "ties": stats["ties"],
                        "winRateA": stats["win_rate_a"],
                        "winRateACi95": list(stats["win_rate_a_ci95"]),
                        "ctrA": stats["ctr_a"],
                        "ctrB": stats["ctr_b"],
                        "deltaCtr": stats["delta_ctr"],
                        "pValue": stats["p_value"],
                        "pairedPValue": stats["paired_p_value"],
                        "totalClicksA": stats["total_clicks_a"],
                        "totalClicksB": stats["total_clicks_b"],
                        "totalImprA": stats["total_impr_a"],
                        "totalImprB": stats["total_impr_b"],
                    }
                ),
            )
            insert_experiment_metrics(conn, run_id, [record])
            finalize_experiment_run(
                conn,
                run_id,
                notes=f"winsA={stats['wins_a']}, winsB={stats['wins_b']}, ties={stats['ties']}, p={stats['p_value']:.4f}",
            )
        except Exception as exc:
            conn.rollback()
            fail_experiment_run(conn, run_id, str(exc))
            raise

    report = InterleavingReport(
        placement=placement,
        algo_a=algo_a,
        algo_b=algo_b,
        total_sessions=stats["total_sessions"],
        decisive_sessions=stats["decisive_sessions"],
        wins_a=stats["wins_a"],
        wins_b=stats["wins_b"],
        ties=stats["ties"],
        win_rate_a=stats["win_rate_a"],
        win_rate_a_ci95=stats["win_rate_a_ci95"],
        ctr_a=stats["ctr_a"],
        ctr_b=stats["ctr_b"],
        delta_ctr=stats["delta_ctr"],
        p_value=stats["p_value"],
        paired_p_value=stats["paired_p_value"],
        total_clicks_a=stats["total_clicks_a"],
        total_clicks_b=stats["total_clicks_b"],
        total_impr_a=stats["total_impr_a"],
        total_impr_b=stats["total_impr_b"],
        run_id=run_id,
        report_path=None,
        is_simulated=False,
    )

    if output_dir is not None:
        report_path = _write_interleaving_reports(output_dir, report)
        report = InterleavingReport(
            **{**asdict(report), "report_path": report_path}
        )

    return report

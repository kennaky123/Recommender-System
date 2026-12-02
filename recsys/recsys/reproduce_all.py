"""End-to-end reproducible Milestone 5 orchestrator, H1-H4 verifier, audits, and report compiler."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
import math
from typing import Any, Literal

import numpy as np
import pandas as pd

from recsys.evaluation.interleaving_analyzer import (
    InterleavingReport,
    compute_interleaving_stats,
)
from recsys.evaluation.runner import MetricRecord

HypothesisStatus = Literal["PASS", "WARN", "FAIL", "SKIP"]
EvidenceSource = Literal["real", "simulated", "n/a"]
StepStatus = Literal["PASS", "WARN", "FAIL", "SKIP"]

_EPSILON = 1e-12


@dataclass(frozen=True)
class HypothesisResult:
    """Quantitative verification outcome for one research hypothesis (H1-H4)."""

    code: str
    title: str
    status: HypothesisStatus
    evidence_source: EvidenceSource
    summary: str
    metrics: dict[str, Any]
    threshold_note: str


@dataclass(frozen=True)
class AuditCheckResult:
    """Static governance audit outcome (Pure VOD UI or Synthetic Isolation)."""

    name: str
    passed: bool
    checked_files: int
    violations: tuple[str, ...]


@dataclass(frozen=True)
class PipelineStepResult:
    """Execution status and timing for one pipeline stage."""

    step_name: str
    status: StepStatus
    duration_ms: int
    details: dict[str, Any]


@dataclass(frozen=True)
class ReproduceAllReport:
    """Full end-to-end Milestone 5 reproduction report."""

    seed: int
    git_commit: str | None
    offline_csv: bool
    started_at_utc: str
    total_duration_ms: int
    steps: tuple[PipelineStepResult, ...]
    hypotheses: tuple[HypothesisResult, ...]
    audits: tuple[AuditCheckResult, ...]
    report_paths: dict[str, str]


def _finite_float(value: Any) -> float | None:
    if value is None or value is pd.NA:
        return None
    if isinstance(value, bool):
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    return parsed if math.isfinite(parsed) else None


def _safe_pct_change(baseline: float | None, candidate: float | None) -> float | None:
    if baseline is None or candidate is None:
        return None
    if not (math.isfinite(baseline) and math.isfinite(candidate)):
        return None
    if abs(baseline) <= _EPSILON or baseline <= 0.0:
        return None
    pct = ((candidate - baseline) / baseline) * 100.0
    return pct if math.isfinite(pct) else None


def _safe_pct_reduction(baseline: float | None, candidate: float | None) -> float | None:
    if baseline is None or candidate is None:
        return None
    if not (math.isfinite(baseline) and math.isfinite(candidate)):
        return None
    if abs(baseline) <= _EPSILON or baseline <= 0.0:
        return None
    pct = ((baseline - candidate) / baseline) * 100.0
    return pct if math.isfinite(pct) else None


def _find_algo_row(df: pd.DataFrame, algorithm_name: str) -> Mapping[str, Any] | None:
    if df is None or df.empty or "algorithm_name" not in df.columns:
        return None
    matched = df.loc[df["algorithm_name"].astype(str) == algorithm_name]
    if matched.empty:
        return None
    return matched.iloc[0].to_dict()


def _resolve_ild_value(row: Mapping[str, Any] | None) -> float | None:
    if row is None:
        return None
    for key in ("intra_list_diversity", "ild"):
        val = _finite_float(row.get(key))
        if val is not None:
            return val
    return None


def _resolve_ndcg_value(row: Mapping[str, Any] | None) -> float | None:
    if row is None:
        return None
    for key in ("ndcg_at_10", "ndcg_at_k"):
        val = _finite_float(row.get(key))
        if val is not None:
            return val
    for key in row:
        if str(key).startswith("ndcg_at_"):
            val = _finite_float(row.get(key))
            if val is not None:
                return val
    return None


def _resolve_recall_value(row: Mapping[str, Any] | None) -> float | None:
    if row is None:
        return None
    for key in ("recall_at_10", "recall_at_k"):
        val = _finite_float(row.get(key))
        if val is not None:
            return val
    for key in row:
        if str(key).startswith("recall_at_"):
            val = _finite_float(row.get(key))
            if val is not None:
                return val
    return None


def _extract_rmse_p_value(
    summary_df: pd.DataFrame,
    records: Sequence[MetricRecord],
    algorithm_name: str,
) -> float | None:
    row = _find_algo_row(summary_df, algorithm_name)
    if row is not None:
        direct = _finite_float(row.get("rmse_p_value"))
        if direct is not None:
            return direct

    for rec in records:
        if rec.algorithm_name != algorithm_name:
            continue
        extra = rec.extra_metrics if isinstance(rec.extra_metrics, Mapping) else {}
        for container_key in ("pairedTestsAll", "pairedTests"):
            container = extra.get(container_key)
            if isinstance(container, Mapping):
                rmse_block = container.get("rmse")
                if isinstance(rmse_block, Mapping):
                    p_val = _finite_float(rmse_block.get("pValue"))
                    if p_val is not None:
                        return p_val
        vs_base = extra.get("pairedTestVsBaseline")
        if isinstance(vs_base, Mapping) and str(vs_base.get("metric", "")).lower() == "rmse":
            p_val = _finite_float(vs_base.get("pValue"))
            if p_val is not None:
                return p_val
    return None


def simulate_interleaving_smoke_sessions(
    seed: int = 42,
    n_sessions: int = 40,
) -> list[dict[str, int]]:
    """Deterministically simulate controlled Team-Draft click sessions for H4 pipeline smoke."""
    if n_sessions <= 0:
        return []
    rng = np.random.default_rng(int(seed))
    sessions: list[dict[str, int]] = []
    for _ in range(int(n_sessions)):
        clicks_a = int(rng.binomial(4, 0.22))
        clicks_b = int(rng.binomial(4, 0.10))
        sessions.append(
            {
                "impr_a": 4,
                "impr_b": 4,
                "clicks_a": clicks_a,
                "clicks_b": clicks_b,
            }
        )
    return sessions


def evaluate_h1(
    summary_df: pd.DataFrame,
    records: Sequence[MetricRecord] = (),
) -> HypothesisResult:
    """Verify H1: Funk SVD reduces RMSE by >= 4.0% vs baseline_bias with paired p < 0.01."""
    title = "Funk SVD Accuracy vs Baseline Bias (RMSE)"
    threshold_note = "RMSE reduction >= 4.0% vs baseline_bias with paired p < 0.01"

    base_row = _find_algo_row(summary_df, "baseline_bias")
    svd_row = _find_algo_row(summary_df, "funk_svd")
    rmse_base = _finite_float(base_row.get("rmse")) if base_row is not None else None
    rmse_svd = _finite_float(svd_row.get("rmse")) if svd_row is not None else None
    reduction_pct = _safe_pct_reduction(rmse_base, rmse_svd)
    rmse_p_value = _extract_rmse_p_value(summary_df, records, "funk_svd")

    metrics: dict[str, Any] = {
        "baselineRmse": rmse_base,
        "funkSvdRmse": rmse_svd,
        "rmseReductionPct": reduction_pct,
        "rmsePValue": rmse_p_value,
    }

    if rmse_base is None or rmse_svd is None or reduction_pct is None:
        return HypothesisResult(
            code="H1",
            title=title,
            status="WARN",
            evidence_source="real",
            summary="Missing or non-finite/zero RMSE for baseline_bias or funk_svd.",
            metrics=metrics,
            threshold_note=threshold_note,
        )

    passed_threshold = (
        reduction_pct >= 4.0
        and rmse_p_value is not None
        and math.isfinite(rmse_p_value)
        and rmse_p_value < 0.01
    )
    if passed_threshold:
        summary = (
            f"PASS: Funk SVD RMSE {rmse_svd:.4f} vs Baseline {rmse_base:.4f} "
            f"(-{reduction_pct:.4f}%, p={rmse_p_value:.4f})."
        )
        status: HypothesisStatus = "PASS"
    else:
        p_text = f"{rmse_p_value:.4f}" if rmse_p_value is not None else "n/a"
        summary = (
            f"WARN: Funk SVD RMSE {rmse_svd:.4f} vs Baseline {rmse_base:.4f} "
            f"(reduction={reduction_pct:.4f}%, p={p_text}) below H1 threshold."
        )
        status = "WARN"

    return HypothesisResult(
        code="H1",
        title=title,
        status=status,
        evidence_source="real",
        summary=summary,
        metrics=metrics,
        threshold_note=threshold_note,
    )


def evaluate_h2(
    cohort_summary_df: pd.DataFrame,
    *,
    cohort_source: str | None = None,
) -> HypothesisResult:
    """Verify H2: Switching Hybrid improves Cold-Start (<8 ratings) nDCG@10 & Recall@10 by >= 15.0%."""
    title = "Switching Hybrid Cold-Start Lift (< 8 Ratings)"
    threshold_note = "Cold-start nDCG@10 lift >= 15.0% AND Recall@10 lift >= 15.0% vs funk_svd"

    resolved_source = cohort_source
    if (
        resolved_source is None
        and cohort_summary_df is not None
        and not cohort_summary_df.empty
        and "cohort_source" in cohort_summary_df.columns
    ):
        non_null_src = cohort_summary_df["cohort_source"].dropna()
        if not non_null_src.empty:
            resolved_source = str(non_null_src.iloc[0])

    if (
        cohort_summary_df is None
        or cohort_summary_df.empty
        or "cohort" not in cohort_summary_df.columns
    ):
        return HypothesisResult(
            code="H2",
            title=title,
            status="WARN",
            evidence_source="real",
            summary="Cold-start cohort summary is empty or missing 'cohort' column.",
            metrics={"cohortSource": resolved_source},
            threshold_note=threshold_note,
        )

    cold_df = cohort_summary_df.loc[
        cohort_summary_df["cohort"].astype(str) == "cold"
    ].copy()
    svd_row = _find_algo_row(cold_df, "funk_svd")
    hybrid_algo = "switching_hybrid"
    hybrid_row = _find_algo_row(cold_df, "switching_hybrid")
    if hybrid_row is None:
        hybrid_algo = "switching_hybrid_mmr"
        hybrid_row = _find_algo_row(cold_df, "switching_hybrid_mmr")
    mmr_row = _find_algo_row(cold_df, "switching_hybrid_mmr")

    svd_ndcg = _resolve_ndcg_value(svd_row)
    svd_recall = _resolve_recall_value(svd_row)
    hyb_ndcg = _resolve_ndcg_value(hybrid_row)
    hyb_recall = _resolve_recall_value(hybrid_row)

    ndcg_lift_pct = _safe_pct_change(svd_ndcg, hyb_ndcg)
    recall_lift_pct = _safe_pct_change(svd_recall, hyb_recall)

    mmr_ndcg = _resolve_ndcg_value(mmr_row)
    mmr_recall = _resolve_recall_value(mmr_row)
    mmr_ndcg_lift = _safe_pct_change(svd_ndcg, mmr_ndcg)
    mmr_recall_lift = _safe_pct_change(svd_recall, mmr_recall)

    n_users_raw = (
        hybrid_row.get("n_users")
        if hybrid_row is not None
        else (svd_row.get("n_users") if svd_row is not None else None)
    )
    n_users = int(n_users_raw) if _finite_float(n_users_raw) is not None else None

    metrics: dict[str, Any] = {
        "cohortSource": resolved_source,
        "hybridAlgorithm": hybrid_algo if hybrid_row is not None else None,
        "nColdUsers": n_users,
        "funkSvdNdcgAt10": svd_ndcg,
        "funkSvdRecallAt10": svd_recall,
        "hybridNdcgAt10": hyb_ndcg,
        "hybridRecallAt10": hyb_recall,
        "ndcgLiftPct": ndcg_lift_pct,
        "recallLiftPct": recall_lift_pct,
        "mmrNdcgLiftPct": mmr_ndcg_lift,
        "mmrRecallLiftPct": mmr_recall_lift,
    }

    if ndcg_lift_pct is None or recall_lift_pct is None:
        return HypothesisResult(
            code="H2",
            title=title,
            status="WARN",
            evidence_source="real",
            summary=(
                f"Insufficient or zero baseline cold-start metrics (source={resolved_source or 'unknown'}) "
                "for funk_svd vs switching_hybrid."
            ),
            metrics=metrics,
            threshold_note=threshold_note,
        )

    if ndcg_lift_pct >= 15.0 and recall_lift_pct >= 15.0:
        status: HypothesisStatus = "PASS"
        summary = (
            f"PASS: {hybrid_algo} cold-start nDCG@10 +{ndcg_lift_pct:.4f}% & "
            f"Recall@10 +{recall_lift_pct:.4f}% vs funk_svd (source={resolved_source or 'unknown'})."
        )
    else:
        status = "WARN"
        summary = (
            f"WARN: {hybrid_algo} cold-start nDCG@10 +{ndcg_lift_pct:.4f}% & "
            f"Recall@10 +{recall_lift_pct:.4f}% vs funk_svd below >= 15.0% target "
            f"(source={resolved_source or 'unknown'})."
        )

    return HypothesisResult(
        code="H2",
        title=title,
        status=status,
        evidence_source="real",
        summary=summary,
        metrics=metrics,
        threshold_note=threshold_note,
    )


def evaluate_h3(summary_df: pd.DataFrame) -> HypothesisResult:
    """Verify H3: MMR (lambda=0.75) increases ILD >= 25% & Coverage >= 20% with < 3% nDCG@10 loss."""
    title = "MMR Diversity-Accuracy Tradeoff (lambda_rel = 0.75)"
    threshold_note = (
        "ILD lift >= 25.0% AND Coverage lift >= 20.0% vs switching_hybrid, with nDCG@10 drop < 3.0%"
    )

    base_row = _find_algo_row(summary_df, "switching_hybrid")
    mmr_row = _find_algo_row(summary_df, "switching_hybrid_mmr")
    svd_row = _find_algo_row(summary_df, "funk_svd")

    base_ild = _resolve_ild_value(base_row)
    mmr_ild = _resolve_ild_value(mmr_row)
    base_cov = _finite_float(base_row.get("catalog_coverage")) if base_row is not None else None
    mmr_cov = _finite_float(mmr_row.get("catalog_coverage")) if mmr_row is not None else None
    base_ndcg = _resolve_ndcg_value(base_row)
    mmr_ndcg = _resolve_ndcg_value(mmr_row)

    ild_lift_pct = _safe_pct_change(base_ild, mmr_ild)
    cov_lift_pct = _safe_pct_change(base_cov, mmr_cov)
    ndcg_drop_pct = _safe_pct_reduction(base_ndcg, mmr_ndcg)

    svd_ild = _resolve_ild_value(svd_row)
    svd_cov = _finite_float(svd_row.get("catalog_coverage")) if svd_row is not None else None
    svd_ndcg = _resolve_ndcg_value(svd_row)

    metrics: dict[str, Any] = {
        "switchingHybridIld": base_ild,
        "mmrIld": mmr_ild,
        "ildLiftPct": ild_lift_pct,
        "switchingHybridCoverage": base_cov,
        "mmrCoverage": mmr_cov,
        "coverageLiftPct": cov_lift_pct,
        "switchingHybridNdcgAt10": base_ndcg,
        "mmrNdcgAt10": mmr_ndcg,
        "ndcgDropPct": ndcg_drop_pct,
        "vsFunkSvdIldLiftPct": _safe_pct_change(svd_ild, mmr_ild),
        "vsFunkSvdCoverageLiftPct": _safe_pct_change(svd_cov, mmr_cov),
        "vsFunkSvdNdcgDropPct": _safe_pct_reduction(svd_ndcg, mmr_ndcg),
    }

    if ild_lift_pct is None or cov_lift_pct is None or ndcg_drop_pct is None:
        return HypothesisResult(
            code="H3",
            title=title,
            status="WARN",
            evidence_source="real",
            summary="Missing or non-finite/zero ILD, Coverage, or nDCG@10 for switching_hybrid vs switching_hybrid_mmr.",
            metrics=metrics,
            threshold_note=threshold_note,
        )

    if ild_lift_pct >= 25.0 and cov_lift_pct >= 20.0 and ndcg_drop_pct < 3.0:
        status: HypothesisStatus = "PASS"
        summary = (
            f"PASS: MMR ILD +{ild_lift_pct:.4f}%, Coverage +{cov_lift_pct:.4f}%, "
            f"nDCG@10 drop {ndcg_drop_pct:.4f}% vs switching_hybrid."
        )
    else:
        status = "WARN"
        summary = (
            f"WARN: MMR ILD +{ild_lift_pct:.4f}%, Coverage +{cov_lift_pct:.4f}%, "
            f"nDCG@10 drop {ndcg_drop_pct:.4f}% vs switching_hybrid outside H3 target."
        )

    return HypothesisResult(
        code="H3",
        title=title,
        status=status,
        evidence_source="real",
        summary=summary,
        metrics=metrics,
        threshold_note=threshold_note,
    )


def evaluate_h4(
    interleaving_report: InterleavingReport | None,
    *,
    seed: int = 42,
    allow_simulated_smoke: bool = True,
) -> HypothesisResult:
    """Verify H4: Online Team-Draft Interleaving on real telemetry, or explicit simulated smoke fallback."""
    threshold_note = "decisive_sessions > 0 from real Domain C telemetry with Win Rate / CTR & p-value"

    if (
        interleaving_report is not None
        and not interleaving_report.is_simulated
        and interleaving_report.decisive_sessions > 0
    ):
        ci_low, ci_high = interleaving_report.win_rate_a_ci95
        metrics: dict[str, Any] = {
            "placement": interleaving_report.placement,
            "algoA": interleaving_report.algo_a,
            "algoB": interleaving_report.algo_b,
            "totalSessions": interleaving_report.total_sessions,
            "decisiveSessions": interleaving_report.decisive_sessions,
            "winsA": interleaving_report.wins_a,
            "winsB": interleaving_report.wins_b,
            "ties": interleaving_report.ties,
            "winRateA": interleaving_report.win_rate_a,
            "winRateACi95": [ci_low, ci_high],
            "ctrA": interleaving_report.ctr_a,
            "ctrB": interleaving_report.ctr_b,
            "deltaCtr": interleaving_report.delta_ctr,
            "pValue": interleaving_report.p_value,
            "pairedPValue": interleaving_report.paired_p_value,
        }
        return HypothesisResult(
            code="H4",
            title="Online Team-Draft Interleaving (Domain C Telemetry)",
            status="PASS",
            evidence_source="real",
            summary=(
                f"PASS: {interleaving_report.decisive_sessions} decisive real sessions on "
                f"{interleaving_report.placement}; WinRate(A)={interleaving_report.win_rate_a:.4f} "
                f"[{ci_low:.4f}, {ci_high:.4f}], deltaCTR={interleaving_report.delta_ctr:.4f}, "
                f"p={interleaving_report.p_value:.4f}."
            ),
            metrics=metrics,
            threshold_note=threshold_note,
        )

    if not allow_simulated_smoke:
        return HypothesisResult(
            code="H4",
            title="Online Team-Draft Interleaving (Skipped — No Real Clicks)",
            status="SKIP",
            evidence_source="n/a",
            summary="SKIP: 0 real decisive Domain C sessions and simulated smoke disabled (--no-simulated-h4).",
            metrics={
                "decisiveSessions": interleaving_report.decisive_sessions
                if interleaving_report is not None
                else 0,
            },
            threshold_note=threshold_note,
        )

    sim_sessions = simulate_interleaving_smoke_sessions(seed=seed, n_sessions=40)
    stats = compute_interleaving_stats(sim_sessions)
    ci_low, ci_high = stats["win_rate_a_ci95"]
    sim_metrics: dict[str, Any] = {
        "simulatedSessions": stats["total_sessions"],
        "decisiveSessions": stats["decisive_sessions"],
        "winsA": stats["wins_a"],
        "winsB": stats["wins_b"],
        "ties": stats["ties"],
        "winRateA": stats["win_rate_a"],
        "winRateACi95": [ci_low, ci_high],
        "ctrA": stats["ctr_a"],
        "ctrB": stats["ctr_b"],
        "deltaCtr": stats["delta_ctr"],
        "pValue": stats["p_value"],
        "pairedPValue": stats["paired_p_value"],
        "seed": int(seed),
    }
    return HypothesisResult(
        code="H4",
        title="[SIMULATED SMOKE] Online Team-Draft Interleaving",
        status="WARN",
        evidence_source="simulated",
        summary=(
            f"WARN [SIMULATED SMOKE]: 0 real Domain C clicks; deterministic smoke ({stats['total_sessions']} "
            f"sessions, seed={seed}) yielded WinRate(A)={stats['win_rate_a']:.4f} "
            f"[{ci_low:.4f}, {ci_high:.4f}], deltaCTR={stats['delta_ctr']:.4f}, p={stats['p_value']:.4f}."
        ),
        metrics=sim_metrics,
        threshold_note=threshold_note,
    )


__all__ = [
    "AuditCheckResult",
    "EvidenceSource",
    "HypothesisResult",
    "HypothesisStatus",
    "PipelineStepResult",
    "ReproduceAllReport",
    "StepStatus",
    "evaluate_h1",
    "evaluate_h2",
    "evaluate_h3",
    "evaluate_h4",
    "simulate_interleaving_smoke_sessions",
]

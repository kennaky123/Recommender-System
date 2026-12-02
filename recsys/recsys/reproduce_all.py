"""End-to-end reproducible Milestone 5 orchestrator, H1-H4 verifier, audits, and report compiler."""

from __future__ import annotations

import argparse
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import json
import logging
import math
from pathlib import Path
import re
import time
from typing import Any, Literal

import numpy as np
import pandas as pd
from tabulate import tabulate

from recsys.cli import configure_cli_logging, notify_cache_invalidation
from recsys.config import REPO_ROOT, RecSysConfig, load_config
from recsys.db import (
    MODEL_TYPES,
    db_connection,
    load_dataset_from_csv,
    load_dataset_from_db,
)
from recsys.evaluation.interleaving_analyzer import (
    InterleavingReport,
    analyze_interleaving_sessions,
    compute_interleaving_stats,
)
from recsys.evaluation.runner import (
    MetricRecord,
    get_git_commit_short,
    run_offline_evaluation,
)
from recsys.evaluation.stats import sanitize_json_floats
from recsys.simulation.personas import run_persona_suite
from recsys.train import train_and_publish_models
from recsys.verify_parity import run_parity_verification

logger = logging.getLogger("recsys.reproduce_all")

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


FORBIDDEN_UI_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("Funk SVD", re.compile(r"\bfunk[\s_]+svd\b", re.IGNORECASE)),
    ("Pearson", re.compile(r"\bpearson\b", re.IGNORECASE)),
    ("Slope One", re.compile(r"\bslope[\s_]+one\b", re.IGNORECASE)),
    ("Borda Count", re.compile(r"\bborda[\s_]+count\b", re.IGNORECASE)),
    ("Adjusted Cosine", re.compile(r"\badjusted[\s_]+cosine\b", re.IGNORECASE)),
    ("assigned_team", re.compile(r"\bassigned_team\b")),
    ("assignedTeam", re.compile(r"\bassignedTeam\b")),
)

_UI_SOURCE_EXTENSIONS = frozenset({".ts", ".tsx", ".js", ".jsx"})
_UI_TEST_FILE_RE = re.compile(r"\.(?:test|spec)\.(?:ts|tsx|js|jsx)$", re.IGNORECASE)


def audit_pure_vod_ui(client_src_dir: Path) -> AuditCheckResult:
    """Scan client/src (excluding tests) to ensure zero internal algorithm jargon or team leaks."""
    root = Path(client_src_dir)
    if not root.is_dir():
        return AuditCheckResult(
            name="pure_vod_ui",
            passed=False,
            checked_files=0,
            violations=(f"Client source directory not found: {root}",),
        )

    violations: list[str] = []
    checked_files = 0
    for path in sorted(root.rglob("*")):
        if not path.is_file() or path.suffix.lower() not in _UI_SOURCE_EXTENSIONS:
            continue
        if "__tests__" in path.parts or _UI_TEST_FILE_RE.search(path.name):
            continue
        checked_files += 1
        rel = path.relative_to(root).as_posix()
        try:
            content = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            content = path.read_text(encoding="utf-8", errors="replace")
        for line_no, line in enumerate(content.splitlines(), start=1):
            for label, pattern in FORBIDDEN_UI_PATTERNS:
                if pattern.search(line):
                    violations.append(f"{rel}:{line_no} ({label})")

    return AuditCheckResult(
        name="pure_vod_ui",
        passed=len(violations) == 0,
        checked_files=checked_files,
        violations=tuple(violations),
    )


def audit_synthetic_isolation(recsys_pkg_dir: Path) -> AuditCheckResult:
    """Verify synthetic user/rating isolation guards exist across loader, runner, and analyzer."""
    root = Path(recsys_pkg_dir)
    if not root.is_dir():
        return AuditCheckResult(
            name="synthetic_isolation",
            passed=False,
            checked_files=0,
            violations=(f"RecSys package directory not found: {root}",),
        )

    checks: tuple[tuple[Path, tuple[tuple[str, tuple[str, ...]], ...]], ...] = (
        (
            root / "db" / "loader.py",
            (
                ("is_synthetic = FALSE", ("is_synthetic = FALSE",)),
                ("persona_sim", ("persona_sim",)),
            ),
        ),
        (
            root / "evaluation" / "runner.py",
            (
                (
                    "filter_real_records or is_synthetic = FALSE",
                    ("filter_real_records", "is_synthetic = FALSE"),
                ),
            ),
        ),
        (
            root / "evaluation" / "interleaving_analyzer.py",
            (("is_synthetic = FALSE", ("is_synthetic = FALSE",)),),
        ),
    )

    violations: list[str] = []
    checked_files = 0
    for file_path, required_groups in checks:
        rel = file_path.relative_to(root).as_posix()
        if not file_path.is_file():
            violations.append(f"{rel}: missing required module")
            continue
        checked_files += 1
        text = file_path.read_text(encoding="utf-8")
        for label, options in required_groups:
            if not any(opt in text for opt in options):
                violations.append(f"{rel}: missing isolation guard ({label})")

    return AuditCheckResult(
        name="synthetic_isolation",
        passed=len(violations) == 0,
        checked_files=checked_files,
        violations=tuple(violations),
    )


def _fmt_4(value: Any) -> str:
    val = _finite_float(value)
    return f"{val:.4f}" if val is not None else "-"


def _fmt_df_4decimals(df: pd.DataFrame) -> pd.DataFrame:
    formatted = df.copy()
    for col in formatted.columns:
        if pd.api.types.is_bool_dtype(formatted[col]):
            formatted[col] = formatted[col].map(lambda v: str(bool(v)) if pd.notna(v) else "-")
        elif pd.api.types.is_integer_dtype(formatted[col]):
            formatted[col] = formatted[col].map(lambda v: str(int(v)) if pd.notna(v) else "-")
        elif pd.api.types.is_float_dtype(formatted[col]) or pd.api.types.is_numeric_dtype(
            formatted[col]
        ):
            formatted[col] = formatted[col].map(_fmt_4)
        else:
            formatted[col] = formatted[col].map(
                lambda v: "-"
                if v is None or (isinstance(v, float) and not math.isfinite(v))
                else (_fmt_4(v) if isinstance(v, (int, float)) else str(v))
            )
    return formatted


def render_hypothesis_summary_markdown(
    report: ReproduceAllReport,
    *,
    offline_80_20_df: pd.DataFrame | None = None,
    cohort_df: pd.DataFrame | None = None,
    offline_5fold_df: pd.DataFrame | None = None,
    persona_results: Sequence[Any] = (),
    chart_files: Sequence[str] = (),
) -> str:
    """Compile the academic Milestone 5 hypothesis verification report in Markdown."""
    mode_label = "offline-csv" if report.offline_csv else "postgresql-live"
    lines: list[str] = [
        "# Milestone 5 Verification Report — Research Hypotheses (H1–H4)",
        "",
        "## Run Metadata",
        "",
        f"- **Seed:** `{report.seed}`",
        f"- **Git Commit:** `{report.git_commit or 'unavailable'}`",
        f"- **Mode:** `{mode_label}`",
        f"- **Started At (UTC):** `{report.started_at_utc}`",
        f"- **Total Duration:** `{report.total_duration_ms} ms`",
        "",
        "## Hypothesis Summary (H1–H4)",
        "",
    ]

    hyp_rows = [
        {
            "Hypothesis": f"{h.code}: {h.title}",
            "Status": h.status,
            "Evidence": h.evidence_source,
            "Threshold": h.threshold_note,
            "Summary": h.summary,
        }
        for h in report.hypotheses
    ]
    lines.append(tabulate(hyp_rows, headers="keys", tablefmt="github"))
    lines.append("")

    for h in report.hypotheses:
        if h.code == "H4" and h.evidence_source == "simulated":
            lines.extend(
                [
                    "> **[SIMULATED SMOKE]** `H4` telemetry in Domain C has `0` decisive real user clicks; "
                    "the `H4` row above uses a deterministic synthetic click-model smoke test (`seed="
                    f"{report.seed}`) and is explicitly flagged `WARN` until live VOD UI clicks are collected.",
                    "",
                ]
            )
            break

    if offline_80_20_df is not None and not offline_80_20_df.empty:
        lines.extend(
            [
                "## Offline Evaluation — Temporal Global Split (80/20)",
                "",
                tabulate(
                    _fmt_df_4decimals(offline_80_20_df),
                    headers="keys",
                    tablefmt="github",
                    showindex=False,
                    disable_numparse=True,
                ),
                "",
            ]
        )

    if cohort_df is not None and not cohort_df.empty:
        lines.extend(
            [
                "## Cold-Start vs. Warm Cohort Breakdown (< 8 vs >= 8 Train Ratings)",
                "",
                tabulate(
                    _fmt_df_4decimals(cohort_df),
                    headers="keys",
                    tablefmt="github",
                    showindex=False,
                    disable_numparse=True,
                ),
                "",
            ]
        )

    if offline_5fold_df is not None and not offline_5fold_df.empty:
        lines.extend(
            [
                "## Offline Evaluation — Temporal Expanding-Window 5-Fold",
                "",
                tabulate(
                    _fmt_df_4decimals(offline_5fold_df),
                    headers="keys",
                    tablefmt="github",
                    showindex=False,
                    disable_numparse=True,
                ),
                "",
            ]
        )

    if persona_results:
        persona_rows = []
        for p in persona_results:
            metrics_dict = getattr(p, "metrics", {}) or {}
            formatted_metrics = ", ".join(
                f"{k}={_fmt_4(v) if isinstance(v, float) else v}"
                for k, v in metrics_dict.items()
            )
            persona_rows.append(
                {
                    "Persona": getattr(p, "persona_key", "-"),
                    "Tier": getattr(p, "tier", "-"),
                    "Top-K": getattr(p, "top_k", "-"),
                    "User Bias": _fmt_4(getattr(p, "user_bias", None)),
                    "Mean Score": _fmt_4(getattr(p, "mean_predicted_score", None)),
                    "Status": "PASS" if getattr(p, "passed", False) else "FAIL",
                    "Assertions": formatted_metrics or "-",
                }
            )
        lines.extend(
            [
                "## Synthetic Persona Simulation Suite (5/5)",
                "",
                tabulate(
                    persona_rows,
                    headers="keys",
                    tablefmt="github",
                    disable_numparse=True,
                ),
                "",
            ]
        )

    if report.steps:
        step_rows = [
            {
                "Step": s.step_name,
                "Status": s.status,
                "Duration (ms)": s.duration_ms,
                "Details": json.dumps(sanitize_json_floats(s.details), ensure_ascii=False),
            }
            for s in report.steps
        ]
        lines.extend(
            [
                "## Pipeline Steps",
                "",
                tabulate(step_rows, headers="keys", tablefmt="github"),
                "",
            ]
        )

    if report.audits:
        audit_rows = [
            {
                "Audit": a.name,
                "Status": "PASS" if a.passed else "FAIL",
                "Checked Files": a.checked_files,
                "Violations": "; ".join(a.violations[:5]) if a.violations else "0",
            }
            for a in report.audits
        ]
        lines.extend(
            [
                "## Governance Audits",
                "",
                tabulate(audit_rows, headers="keys", tablefmt="github"),
                "",
            ]
        )

    if chart_files:
        lines.extend(["## Generated Charts & Report Artifacts", ""])
        for name in chart_files:
            lines.append(f"- [`{name}`](./{name})")
        lines.append("")

    return "\n".join(lines)


def write_reproduce_artifacts(
    report: ReproduceAllReport,
    markdown_text: str,
    *,
    out_dir: Path,
) -> tuple[Path, Path]:
    """Write `hypothesis_summary.md` and JSON-safe `reproduce_summary.json` into `out_dir`."""
    target_dir = Path(out_dir)
    target_dir.mkdir(parents=True, exist_ok=True)
    md_path = target_dir / "hypothesis_summary.md"
    json_path = target_dir / "reproduce_summary.json"

    md_path.write_text(markdown_text, encoding="utf-8")
    payload = sanitize_json_floats(asdict(report))
    json_path.write_text(
        json.dumps(payload, indent=2, allow_nan=False, ensure_ascii=False),
        encoding="utf-8",
    )
    return md_path, json_path


def _reconstruct_cohort_df_from_records(
    records: Sequence[MetricRecord],
    *,
    fallback_source: str | None = None,
) -> pd.DataFrame:
    rows: list[dict[str, Any]] = []
    seen_algos: set[str] = set()
    for rec in records:
        if rec.algorithm_name in seen_algos:
            continue
        extra = rec.extra_metrics if isinstance(rec.extra_metrics, Mapping) else {}
        cohort_metrics = extra.get("cohortMetrics")
        if not isinstance(cohort_metrics, Mapping) or not cohort_metrics:
            continue
        seen_algos.add(rec.algorithm_name)
        src = extra.get("cohortSource") or fallback_source
        for cohort_name in ("cold", "warm"):
            block = cohort_metrics.get(cohort_name)
            if not isinstance(block, Mapping):
                continue
            ndcg_val = _resolve_ndcg_value(block)
            recall_val = _resolve_recall_value(block)
            rows.append(
                {
                    "algorithm_name": rec.algorithm_name,
                    "cohort": cohort_name,
                    "ndcg_at_10": ndcg_val,
                    "recall_at_10": recall_val,
                    "rmse": _finite_float(block.get("rmse")),
                    "n_users": block.get("nUsers"),
                    "cohort_source": src,
                }
            )
    return pd.DataFrame(rows)


def _collect_chart_files(out_dir: Path) -> list[str]:
    if not out_dir.is_dir():
        return []
    preferred = [
        "rmse_comparison.png",
        "ndcg_vs_ild_pareto.png",
        "cold_vs_warm_ndcg.png",
    ]
    existing_pngs = sorted(p.name for p in out_dir.glob("*.png") if p.is_file())
    ordered: list[str] = [name for name in preferred if name in existing_pngs]
    for name in existing_pngs:
        if name not in ordered:
            ordered.append(name)
    return ordered


def _safe_rollback(conn: Any | None) -> None:
    if conn is None:
        return
    try:
        conn.rollback()
    except Exception:
        pass


def _run_offline_and_persona_stages(
    *,
    dataset: Any,
    conn: Any | None,
    cfg: RecSysConfig,
    effective_seed: int,
    out_dir: Path,
    placement: str,
    steps: list[PipelineStepResult],
) -> tuple[
    dict[str, Any] | None,
    dict[str, Any] | None,
    Any | None,
    InterleavingReport | None,
]:
    eval_80_20: dict[str, Any] | None = None
    t0 = time.perf_counter()
    try:
        eval_80_20 = run_offline_evaluation(
            dataset,
            protocol="temporal_global_split",
            cfg=cfg,
            conn=conn,
            output_dir=out_dir,
            seed=effective_seed,
            export_reports=True,
            prefix_charts=False,
        )
        steps.append(
            PipelineStepResult(
                step_name="offline_80_20",
                status="PASS",
                duration_ms=int(round((time.perf_counter() - t0) * 1000)),
                details={
                    "protocol": "temporal_global_split",
                    "runId": eval_80_20.get("run_id"),
                    "cohortSource": eval_80_20.get("cohort_source"),
                    "prefixCharts": False,
                },
            )
        )
    except Exception as exc:
        logger.exception("offline_80_20 failed: %s", exc)
        _safe_rollback(conn)
        steps.append(
            PipelineStepResult(
                step_name="offline_80_20",
                status="FAIL",
                duration_ms=int(round((time.perf_counter() - t0) * 1000)),
                details={"error": str(exc)},
            )
        )

    eval_5fold: dict[str, Any] | None = None
    t0 = time.perf_counter()
    try:
        eval_5fold = run_offline_evaluation(
            dataset,
            protocol="temporal_expanding_5fold",
            cfg=cfg,
            conn=conn,
            output_dir=out_dir,
            seed=effective_seed,
            export_reports=True,
            prefix_charts=True,
        )
        steps.append(
            PipelineStepResult(
                step_name="offline_5fold",
                status="PASS",
                duration_ms=int(round((time.perf_counter() - t0) * 1000)),
                details={
                    "protocol": "temporal_expanding_5fold",
                    "runId": eval_5fold.get("run_id"),
                    "prefixCharts": True,
                },
            )
        )
    except Exception as exc:
        logger.exception("offline_5fold failed: %s", exc)
        _safe_rollback(conn)
        steps.append(
            PipelineStepResult(
                step_name="offline_5fold",
                status="FAIL",
                duration_ms=int(round((time.perf_counter() - t0) * 1000)),
                details={"error": str(exc)},
            )
        )

    persona_report: Any | None = None
    t0 = time.perf_counter()
    try:
        persona_report = run_persona_suite(
            conn,
            dataset=dataset,
            cfg=cfg,
            seed=effective_seed,
            output_dir=out_dir,
        )
        all_ok = bool(getattr(persona_report, "all_passed", False))
        results_tuple = tuple(getattr(persona_report, "results", ()) or ())
        steps.append(
            PipelineStepResult(
                step_name="persona",
                status="PASS" if all_ok else "FAIL",
                duration_ms=int(round((time.perf_counter() - t0) * 1000)),
                details={
                    "runId": getattr(persona_report, "run_id", None),
                    "passedCount": sum(1 for r in results_tuple if getattr(r, "passed", False)),
                    "totalCount": len(results_tuple),
                    "allPassed": all_ok,
                },
            )
        )
    except Exception as exc:
        logger.exception("persona suite failed: %s", exc)
        _safe_rollback(conn)
        steps.append(
            PipelineStepResult(
                step_name="persona",
                status="FAIL",
                duration_ms=int(round((time.perf_counter() - t0) * 1000)),
                details={"error": str(exc)},
            )
        )

    interleaving_report: InterleavingReport | None = None
    t0 = time.perf_counter()
    try:
        interleaving_report = analyze_interleaving_sessions(
            conn,
            placement=placement,
            output_dir=out_dir,
            persist=conn is not None,
        )
        steps.append(
            PipelineStepResult(
                step_name="interleaving",
                status="PASS" if interleaving_report.decisive_sessions > 0 else "WARN",
                duration_ms=int(round((time.perf_counter() - t0) * 1000)),
                details={
                    "placement": placement,
                    "totalSessions": interleaving_report.total_sessions,
                    "decisiveSessions": interleaving_report.decisive_sessions,
                    "runId": interleaving_report.run_id,
                },
            )
        )
    except Exception as exc:
        logger.exception("interleaving analysis failed: %s", exc)
        _safe_rollback(conn)
        steps.append(
            PipelineStepResult(
                step_name="interleaving",
                status="FAIL",
                duration_ms=int(round((time.perf_counter() - t0) * 1000)),
                details={"error": str(exc)},
            )
        )

    return eval_80_20, eval_5fold, persona_report, interleaving_report


def run_reproduce_all(
    *,
    cfg: RecSysConfig | None = None,
    seed: int | None = None,
    database_url: str | None = None,
    offline_csv: bool = False,
    csv_dir: Path | None = None,
    output_dir: Path | None = None,
    placement: str = "home_for_you",
    skip_train: bool = False,
    skip_parity: bool = False,
    skip_invalidate: bool = False,
    allow_simulated_h4: bool = True,
    client_src_dir: Path | None = None,
    recsys_pkg_dir: Path | None = None,
) -> ReproduceAllReport:
    """Orchestrate full Milestone 2-5 training, parity, offline eval, persona, interleaving, and H1-H4 report."""
    run_start = time.perf_counter()
    started_at_utc = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    resolved_cfg = cfg or load_config()
    effective_seed = resolved_cfg.seed if seed is None else int(seed)
    out_dir = Path(output_dir) if output_dir is not None else resolved_cfg.reports_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    git_commit = get_git_commit_short(REPO_ROOT)

    steps: list[PipelineStepResult] = []
    eval_80_20: dict[str, Any] | None = None
    eval_5fold: dict[str, Any] | None = None
    persona_report: Any | None = None
    interleaving_report: InterleavingReport | None = None

    if offline_csv:
        dataset = load_dataset_from_csv(csv_dir or resolved_cfg.default_csv_dir)

        if skip_train:
            steps.append(
                PipelineStepResult("train", "SKIP", 0, {"reason": "--skip-train", "dryRun": True})
            )
        else:
            t0 = time.perf_counter()
            try:
                train_report = train_and_publish_models(
                    dataset,
                    cfg=resolved_cfg,
                    model_types=MODEL_TYPES,
                    seed=effective_seed,
                    conn=None,
                )
                steps.append(
                    PipelineStepResult(
                        "train",
                        "PASS",
                        int(round((time.perf_counter() - t0) * 1000)),
                        {
                            "dryRun": train_report.dry_run,
                            "modelCount": len(train_report.models),
                        },
                    )
                )
            except Exception as exc:
                logger.exception("train step failed: %s", exc)
                steps.append(
                    PipelineStepResult(
                        "train",
                        "FAIL",
                        int(round((time.perf_counter() - t0) * 1000)),
                        {"error": str(exc)},
                    )
                )

        steps.append(
            PipelineStepResult(
                "verify_parity",
                "SKIP",
                0,
                {"reason": "--offline-csv mode skips PostgreSQL/Node.js parity"},
            )
        )

        eval_80_20, eval_5fold, persona_report, interleaving_report = (
            _run_offline_and_persona_stages(
                dataset=dataset,
                conn=None,
                cfg=resolved_cfg,
                effective_seed=effective_seed,
                out_dir=out_dir,
                placement=placement,
                steps=steps,
            )
        )
    else:
        db_url = database_url or resolved_cfg.database_url
        with db_connection(db_url) as read_conn:
            dataset = load_dataset_from_db(read_conn, exclude_synthetic=True)

        if skip_train:
            steps.append(
                PipelineStepResult("train", "SKIP", 0, {"reason": "--skip-train"})
            )
        else:
            t0 = time.perf_counter()
            try:
                train_report = train_and_publish_models(
                    dataset,
                    cfg=resolved_cfg,
                    model_types=MODEL_TYPES,
                    seed=effective_seed,
                    conn_factory=lambda: db_connection(db_url),
                )
                invalidation_ok: bool | None = None
                if not skip_invalidate:
                    inv = notify_cache_invalidation(
                        resolved_cfg.cache_invalidate_url,
                        internal_api_token=resolved_cfg.internal_api_token,
                    )
                    invalidation_ok = inv.ok
                steps.append(
                    PipelineStepResult(
                        "train",
                        "PASS",
                        int(round((time.perf_counter() - t0) * 1000)),
                        {
                            "dryRun": train_report.dry_run,
                            "modelCount": len(train_report.models),
                            "cacheInvalidationOk": invalidation_ok,
                        },
                    )
                )
            except Exception as exc:
                logger.exception("train step failed: %s", exc)
                steps.append(
                    PipelineStepResult(
                        "train",
                        "FAIL",
                        int(round((time.perf_counter() - t0) * 1000)),
                        {"error": str(exc)},
                    )
                )

        if skip_parity:
            steps.append(
                PipelineStepResult("verify_parity", "SKIP", 0, {"reason": "--skip-parity"})
            )
        else:
            t0 = time.perf_counter()
            try:
                parity_report = run_parity_verification(
                    database_url=db_url,
                    seed=effective_seed,
                    n_cold=10,
                    n_warm=10,
                    tolerance=1e-3,
                )
                steps.append(
                    PipelineStepResult(
                        "verify_parity",
                        "PASS" if parity_report.passed else "FAIL",
                        int(round((time.perf_counter() - t0) * 1000)),
                        {
                            "pairCount": parity_report.pair_count,
                            "overallMaxAbsDiff": parity_report.overall_max_abs_diff,
                            "tolerance": parity_report.tolerance,
                            "failureReasons": list(parity_report.failure_reasons),
                        },
                    )
                )
            except Exception as exc:
                logger.exception("verify_parity failed: %s", exc)
                steps.append(
                    PipelineStepResult(
                        "verify_parity",
                        "FAIL",
                        int(round((time.perf_counter() - t0) * 1000)),
                        {"error": str(exc)},
                    )
                )

        with db_connection(db_url) as eval_conn:
            eval_80_20, eval_5fold, persona_report, interleaving_report = (
                _run_offline_and_persona_stages(
                    dataset=dataset,
                    conn=eval_conn,
                    cfg=resolved_cfg,
                    effective_seed=effective_seed,
                    out_dir=out_dir,
                    placement=placement,
                    steps=steps,
                )
            )

    summary_80_20_df = (
        eval_80_20.get("summary_df")
        if isinstance(eval_80_20, Mapping)
        and isinstance(eval_80_20.get("summary_df"), pd.DataFrame)
        else pd.DataFrame()
    )
    records_80_20 = (
        eval_80_20.get("records", ()) if isinstance(eval_80_20, Mapping) else ()
    )
    cohort_source = (
        eval_80_20.get("cohort_source") if isinstance(eval_80_20, Mapping) else None
    )
    cohort_df = (
        eval_80_20.get("cohort_summary_df")
        if isinstance(eval_80_20, Mapping)
        and isinstance(eval_80_20.get("cohort_summary_df"), pd.DataFrame)
        else pd.DataFrame()
    )
    if cohort_df.empty and records_80_20:
        cohort_df = _reconstruct_cohort_df_from_records(
            records_80_20, fallback_source=cohort_source
        )

    summary_5fold_df = (
        eval_5fold.get("summary_df")
        if isinstance(eval_5fold, Mapping)
        and isinstance(eval_5fold.get("summary_df"), pd.DataFrame)
        else pd.DataFrame()
    )

    h1 = evaluate_h1(summary_80_20_df, records_80_20)
    h2 = evaluate_h2(cohort_df, cohort_source=cohort_source)
    h3 = evaluate_h3(summary_80_20_df)
    h4 = evaluate_h4(
        interleaving_report,
        seed=effective_seed,
        allow_simulated_smoke=allow_simulated_h4,
    )
    hypotheses = (h1, h2, h3, h4)

    ui_audit = audit_pure_vod_ui(client_src_dir or (REPO_ROOT / "client" / "src"))
    iso_audit = audit_synthetic_isolation(
        recsys_pkg_dir or (REPO_ROOT / "recsys" / "recsys")
    )
    audits = (ui_audit, iso_audit)

    chart_files = _collect_chart_files(out_dir)
    persona_results = (
        tuple(getattr(persona_report, "results", ()) or ())
        if persona_report is not None
        else ()
    )

    total_duration_ms = int(round((time.perf_counter() - run_start) * 1000))
    draft_report = ReproduceAllReport(
        seed=effective_seed,
        git_commit=git_commit,
        offline_csv=offline_csv,
        started_at_utc=started_at_utc,
        total_duration_ms=total_duration_ms,
        steps=tuple(steps),
        hypotheses=hypotheses,
        audits=audits,
        report_paths={},
    )

    md_text = render_hypothesis_summary_markdown(
        draft_report,
        offline_80_20_df=summary_80_20_df,
        cohort_df=cohort_df,
        offline_5fold_df=summary_5fold_df,
        persona_results=persona_results,
        chart_files=chart_files,
    )

    report_paths: dict[str, str] = {}
    if isinstance(eval_80_20, Mapping):
        for k, v in (eval_80_20.get("report_paths") or {}).items():
            report_paths[f"offline_80_20_{k}"] = str(v)
    if isinstance(eval_5fold, Mapping):
        for k, v in (eval_5fold.get("report_paths") or {}).items():
            report_paths[f"offline_5fold_{k}"] = str(v)
    if persona_report is not None and getattr(persona_report, "report_path", None):
        report_paths["persona_md"] = str(persona_report.report_path)
    if interleaving_report is not None and interleaving_report.report_path is not None:
        report_paths["interleaving_md"] = str(interleaving_report.report_path)
    report_paths["hypothesis_summary_md"] = str(out_dir / "hypothesis_summary.md")
    report_paths["reproduce_summary_json"] = str(out_dir / "reproduce_summary.json")

    final_report = ReproduceAllReport(
        seed=draft_report.seed,
        git_commit=draft_report.git_commit,
        offline_csv=draft_report.offline_csv,
        started_at_utc=draft_report.started_at_utc,
        total_duration_ms=draft_report.total_duration_ms,
        steps=draft_report.steps,
        hypotheses=draft_report.hypotheses,
        audits=draft_report.audits,
        report_paths=report_paths,
    )
    write_reproduce_artifacts(final_report, md_text, out_dir=out_dir)
    return final_report


def build_reproduce_parser() -> argparse.ArgumentParser:
    """Create CLI argument parser for `python -m recsys.reproduce_all`."""
    parser = argparse.ArgumentParser(
        prog="python -m recsys.reproduce_all",
        description="Run end-to-end Milestone 5 reproduction, H1-H4 checks, and governance audits.",
    )
    parser.add_argument("--seed", type=int, default=None, help="Random seed override.")
    parser.add_argument("--database-url", default=None, help="PostgreSQL URL override.")
    parser.add_argument(
        "--offline-csv",
        action="store_true",
        help="Run using MovieLens CSV files without connecting to PostgreSQL.",
    )
    parser.add_argument("--csv-dir", type=Path, default=None, help="CSV dataset directory.")
    parser.add_argument("--output-dir", type=Path, default=None, help="Reports output directory.")
    parser.add_argument(
        "--placement",
        default="home_for_you",
        help="Interleaving placement to analyze (default: home_for_you).",
    )
    parser.add_argument("--skip-train", action="store_true", help="Skip batch model training.")
    parser.add_argument("--skip-parity", action="store_true", help="Skip Train/Serve parity check.")
    parser.add_argument(
        "--skip-invalidate",
        action="store_true",
        help="Skip Node.js cache invalidation webhook after DB train.",
    )
    parser.add_argument(
        "--no-simulated-h4",
        action="store_true",
        help="Mark H4 as SKIP instead of running simulated smoke when Domain C has 0 real clicks.",
    )
    parser.add_argument(
        "--strict-hypotheses",
        action="store_true",
        help="Exit with code 1 if any hypothesis H1-H4 is not PASS.",
    )
    parser.add_argument("--verbose", action="store_true", help="Enable debug logging.")
    return parser


def _format_console_summary(report: ReproduceAllReport) -> str:
    hyp_rows = [
        [h.code, h.status, h.evidence_source, h.summary]
        for h in report.hypotheses
    ]
    audit_rows = [
        [a.name, "PASS" if a.passed else "FAIL", a.checked_files, len(a.violations)]
        for a in report.audits
    ]
    lines = [
        f"Space-X VOD Milestone 5 Reproduction (seed={report.seed}, commit={report.git_commit or 'n/a'}, "
        f"offline_csv={report.offline_csv}, elapsed={report.total_duration_ms}ms)",
        "",
        tabulate(hyp_rows, headers=["Hypothesis", "Status", "Evidence", "Summary"], tablefmt="github"),
        "",
        tabulate(audit_rows, headers=["Audit", "Status", "Files", "Violations"], tablefmt="github"),
        "",
        f"Markdown report: {report.report_paths.get('hypothesis_summary_md', '-')}",
        f"JSON summary:    {report.report_paths.get('reproduce_summary_json', '-')}",
    ]
    return "\n".join(lines)


def main(argv: Sequence[str] | None = None) -> int:
    """CLI entrypoint for `python -m recsys.reproduce_all`."""
    parser = build_reproduce_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)
    configure_cli_logging(verbose=bool(args.verbose))

    report = run_reproduce_all(
        seed=args.seed,
        database_url=args.database_url,
        offline_csv=bool(args.offline_csv),
        csv_dir=args.csv_dir,
        output_dir=args.output_dir,
        placement=args.placement,
        skip_train=bool(args.skip_train),
        skip_parity=bool(args.skip_parity),
        skip_invalidate=bool(args.skip_invalidate),
        allow_simulated_h4=not bool(args.no_simulated_h4),
    )
    print(_format_console_summary(report))

    if any(step.status == "FAIL" for step in report.steps):
        return 1
    if any(not audit.passed for audit in report.audits):
        return 1
    if args.strict_hypotheses and any(h.status != "PASS" for h in report.hypotheses):
        return 1
    return 0


__all__ = [
    "AuditCheckResult",
    "EvidenceSource",
    "FORBIDDEN_UI_PATTERNS",
    "HypothesisResult",
    "HypothesisStatus",
    "PipelineStepResult",
    "ReproduceAllReport",
    "StepStatus",
    "audit_pure_vod_ui",
    "audit_synthetic_isolation",
    "build_reproduce_parser",
    "evaluate_h1",
    "evaluate_h2",
    "evaluate_h3",
    "evaluate_h4",
    "main",
    "render_hypothesis_summary_markdown",
    "run_reproduce_all",
    "simulate_interleaving_smoke_sessions",
    "write_reproduce_artifacts",
]


if __name__ == "__main__":
    raise SystemExit(main())

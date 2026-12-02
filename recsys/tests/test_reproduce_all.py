from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

import pandas as pd
import pytest

from recsys.evaluation.interleaving_analyzer import InterleavingReport
from recsys.evaluation.runner import MetricRecord
from recsys.reproduce_all import (
    AuditCheckResult,
    PipelineStepResult,
    ReproduceAllReport,
    audit_pure_vod_ui,
    audit_synthetic_isolation,
    evaluate_h1,
    evaluate_h2,
    evaluate_h3,
    evaluate_h4,
    render_hypothesis_summary_markdown,
    simulate_interleaving_smoke_sessions,
    write_reproduce_artifacts,
)


def _metric_record(
    algo: str, k: int, rmse: float, ndcg: float, rmse_p: float, ndcg_p: float
) -> MetricRecord:
    return MetricRecord(
        algorithm_name=algo,
        eval_k=k,
        hyperparams={},
        rmse=rmse,
        mae=rmse * 0.75,
        nmae=(rmse * 0.75) / 4.5,
        precision_at_k=0.25,
        recall_at_k=0.35,
        f1_at_k=0.29,
        mrr=0.45,
        ndcg_at_k=ndcg,
        catalog_coverage=0.25,
        intra_list_diversity=0.50,
        novelty=5.0,
        serendipity=0.10,
        avg_latency_ms=1.5,
        extra_metrics={
            "pairedTestVsBaseline": {
                "baseline": "baseline_bias",
                "metric": f"ndcg_at_{k}",
                "tStatistic": 4.2,
                "pValue": ndcg_p,
            },
            "pairedTestsAll": {
                "rmse": {"tStatistic": -5.1, "pValue": rmse_p},
            },
        },
    )


def test_evaluate_h1_h2_h3_pass_when_thresholds_met_and_handle_zero_or_nan() -> None:
    summary_df = pd.DataFrame(
        [
            {
                "algorithm_name": "baseline_bias",
                "rmse": 0.9500,
                "ndcg_at_10": 0.2500,
                "ild": 0.4000,
                "catalog_coverage": 0.1500,
                "rmse_p_value": 1.0,
            },
            {
                "algorithm_name": "funk_svd",
                "rmse": 0.8900,
                "ndcg_at_10": 0.3100,
                "ild": 0.4400,
                "catalog_coverage": 0.2000,
                "rmse_p_value": 0.0005,
            },
            {
                "algorithm_name": "switching_hybrid",
                "rmse": 0.8850,
                "ndcg_at_10": 0.3200,
                "ild": 0.4600,
                "catalog_coverage": 0.2400,
                "rmse_p_value": 0.0002,
            },
            {
                "algorithm_name": "switching_hybrid_mmr",
                "rmse": 0.8880,
                "ndcg_at_10": 0.3150,
                "ild": 0.6200,
                "catalog_coverage": 0.3600,
                "rmse_p_value": 0.0003,
            },
        ]
    )
    records = [
        _metric_record("baseline_bias", 10, 0.95, 0.25, 1.0, 1.0),
        _metric_record("funk_svd", 10, 0.89, 0.31, 0.0005, 0.001),
    ]
    h1 = evaluate_h1(summary_df, records)
    assert h1.code == "H1" and h1.status == "PASS" and h1.evidence_source == "real"
    assert h1.metrics["rmseReductionPct"] >= 4.0
    assert h1.metrics["rmsePValue"] < 0.01

    # Also resolves p-value from records when summary_df omits rmse_p_value
    no_pval_df = summary_df.drop(columns=["rmse_p_value"])
    h1_from_records = evaluate_h1(no_pval_df, records)
    assert h1_from_records.status == "PASS"
    assert math.isclose(h1_from_records.metrics["rmsePValue"], 0.0005, rel_tol=1e-9)

    cohort_df = pd.DataFrame(
        [
            {
                "algorithm_name": "funk_svd",
                "cohort": "cold",
                "ndcg_at_10": 0.1800,
                "recall_at_10": 0.2000,
                "n_users": 30,
            },
            {
                "algorithm_name": "switching_hybrid",
                "cohort": "cold",
                "ndcg_at_10": 0.2400,
                "recall_at_10": 0.2600,
                "n_users": 30,
            },
            {
                "algorithm_name": "switching_hybrid_mmr",
                "cohort": "cold",
                "ndcg_at_10": 0.2350,
                "recall_at_10": 0.2550,
                "n_users": 30,
            },
        ]
    )
    h2 = evaluate_h2(cohort_df, cohort_source="natural_temporal")
    assert h2.code == "H2" and h2.status == "PASS"
    assert h2.metrics["ndcgLiftPct"] >= 15.0
    assert h2.metrics["recallLiftPct"] >= 15.0

    # Also accepts 'ild' or 'intra_list_diversity'
    h3 = evaluate_h3(summary_df)
    assert h3.code == "H3" and h3.status == "PASS"
    assert h3.metrics["ildLiftPct"] >= 25.0
    assert h3.metrics["coverageLiftPct"] >= 20.0
    assert h3.metrics["ndcgDropPct"] < 3.0

    # Zero denominator / NaN must not crash or produce fake PASS
    bad_df = pd.DataFrame(
        [
            {
                "algorithm_name": "baseline_bias",
                "rmse": 0.0,
                "ndcg_at_10": 0.0,
                "intra_list_diversity": float("nan"),
                "catalog_coverage": 0.0,
            },
            {
                "algorithm_name": "funk_svd",
                "rmse": float("nan"),
                "ndcg_at_10": 0.0,
                "intra_list_diversity": 0.5,
                "catalog_coverage": 0.1,
            },
        ]
    )
    assert evaluate_h1(bad_df).status in ("WARN", "FAIL")
    assert evaluate_h3(bad_df).status in ("WARN", "FAIL")


def test_evaluate_h4_distinguishes_real_telemetry_vs_simulated_smoke_vs_skip() -> None:
    real_report = InterleavingReport(
        placement="home_for_you",
        algo_a="switching_hybrid_mmr",
        algo_b="funk_svd",
        total_sessions=25,
        decisive_sessions=20,
        wins_a=15,
        wins_b=5,
        ties=5,
        win_rate_a=0.75,
        win_rate_a_ci95=(0.531, 0.888),
        ctr_a=0.22,
        ctr_b=0.09,
        delta_ctr=0.13,
        p_value=0.0414,
        paired_p_value=0.032,
        total_clicks_a=22,
        total_clicks_b=9,
        total_impr_a=100,
        total_impr_b=100,
        run_id="run-real-1",
        report_path=None,
        is_simulated=False,
    )
    h4_real = evaluate_h4(real_report, seed=42, allow_simulated_smoke=True)
    assert h4_real.status == "PASS"
    assert h4_real.evidence_source == "real"

    empty_report = InterleavingReport(
        placement="home_for_you",
        algo_a="switching_hybrid_mmr",
        algo_b="funk_svd",
        total_sessions=0,
        decisive_sessions=0,
        wins_a=0,
        wins_b=0,
        ties=0,
        win_rate_a=0.5,
        win_rate_a_ci95=(0.0, 1.0),
        ctr_a=0.0,
        ctr_b=0.0,
        delta_ctr=0.0,
        p_value=1.0,
        paired_p_value=1.0,
        total_clicks_a=0,
        total_clicks_b=0,
        total_impr_a=0,
        total_impr_b=0,
        run_id=None,
        report_path=None,
        is_simulated=False,
    )
    h4_sim = evaluate_h4(empty_report, seed=42, allow_simulated_smoke=True)
    assert h4_sim.status == "WARN"
    assert h4_sim.evidence_source == "simulated"
    assert "SIMULATED SMOKE" in h4_sim.title
    assert h4_sim.metrics["simulatedSessions"] == 40
    assert math.isfinite(h4_sim.metrics["pValue"])

    # Deterministic simulation
    assert simulate_interleaving_smoke_sessions(
        seed=42
    ) == simulate_interleaving_smoke_sessions(seed=42)

    h4_skip = evaluate_h4(empty_report, seed=42, allow_simulated_smoke=False)
    assert h4_skip.status == "SKIP"
    assert h4_skip.evidence_source == "n/a"


def test_audit_pure_vod_ui_detects_jargon_and_camel_case_assigned_team_while_ignoring_tests(
    tmp_path: Path,
) -> None:
    clean_dir = tmp_path / "clean_client"
    (clean_dir / "components").mkdir(parents=True)
    (clean_dir / "components" / "Card.tsx").write_text(
        "export const Card = () => <div>Recommended for you</div>;\n",
        encoding="utf-8",
    )
    (clean_dir / "components" / "Card.test.tsx").write_text(
        "// Funk SVD assignedTeam\n",
        encoding="utf-8",
    )
    ok = audit_pure_vod_ui(clean_dir)
    assert ok.passed is True
    assert ok.checked_files == 1
    assert ok.violations == ()

    dirty_dir = tmp_path / "dirty_client"
    dirty_dir.mkdir()
    (dirty_dir / "Leaky.tsx").write_text(
        "const label = 'Funk SVD'; const team = item.assignedTeam;\n",
        encoding="utf-8",
    )
    bad = audit_pure_vod_ui(dirty_dir)
    assert bad.passed is False
    assert len(bad.violations) == 2

    missing = audit_pure_vod_ui(tmp_path / "nonexistent_dir")
    assert missing.passed is False
    assert len(missing.violations) >= 1


def test_audit_synthetic_isolation_verifies_required_guards(tmp_path: Path) -> None:
    pkg = tmp_path / "recsys_pkg"
    (pkg / "db").mkdir(parents=True)
    (pkg / "evaluation").mkdir(parents=True)
    (pkg / "db" / "loader.py").write_text(
        "SQL = \"WHERE u.is_synthetic = FALSE AND r.source <> 'persona_sim'\"\n",
        encoding="utf-8",
    )
    (pkg / "evaluation" / "runner.py").write_text(
        "def run(): return filter_real_records(u, r)\n",
        encoding="utf-8",
    )
    (pkg / "evaluation" / "interleaving_analyzer.py").write_text(
        "SQL = 'WHERE u.is_synthetic = FALSE'\n",
        encoding="utf-8",
    )
    assert audit_synthetic_isolation(pkg).passed is True

    (pkg / "evaluation" / "interleaving_analyzer.py").write_text(
        "SQL = 'SELECT * FROM recommendation_sessions'\n",
        encoding="utf-8",
    )
    bad = audit_synthetic_isolation(pkg)
    assert bad.passed is False
    assert any("interleaving_analyzer.py" in v for v in bad.violations)


def test_render_and_write_hypothesis_summary_markdown_includes_ci_pvalues_charts_and_json(
    tmp_path: Path,
) -> None:
    h1 = evaluate_h1(
        pd.DataFrame(
            [
                {
                    "algorithm_name": "baseline_bias",
                    "rmse": 0.95,
                    "ndcg_at_10": 0.25,
                    "ild": 0.40,
                    "catalog_coverage": 0.15,
                    "rmse_p_value": 1.0,
                },
                {
                    "algorithm_name": "funk_svd",
                    "rmse": 0.89,
                    "ndcg_at_10": 0.31,
                    "ild": 0.44,
                    "catalog_coverage": 0.20,
                    "rmse_p_value": 0.0005,
                },
            ]
        )
    )
    h4 = evaluate_h4(None, seed=42, allow_simulated_smoke=True)
    report = ReproduceAllReport(
        seed=42,
        git_commit="deadbeef",
        offline_csv=True,
        started_at_utc="2026-12-02T00:00:00Z",
        total_duration_ms=1234,
        steps=(
            PipelineStepResult(
                "offline_80_20", "PASS", 500, {"protocol": "temporal_global_split"}
            ),
        ),
        hypotheses=(h1, h4),
        audits=(AuditCheckResult("pure_vod_ui", True, 10, ()),),
        report_paths={},
    )
    summary_80_20 = pd.DataFrame(
        [
            {
                "algorithm_name": "baseline_bias",
                "rmse": 0.95,
                "rmse_ci_low": 0.94,
                "rmse_ci_high": 0.96,
                "ndcg_at_10": 0.25,
                "intra_list_diversity": 0.40,
                "catalog_coverage": 0.15,
                "rmse_p_value": 1.0,
            },
            {
                "algorithm_name": "funk_svd",
                "rmse": 0.89,
                "rmse_ci_low": 0.88,
                "rmse_ci_high": 0.90,
                "ndcg_at_10": 0.31,
                "intra_list_diversity": 0.44,
                "catalog_coverage": 0.20,
                "rmse_p_value": 0.0005,
            },
        ]
    )
    md = render_hypothesis_summary_markdown(
        report,
        offline_80_20_df=summary_80_20,
        chart_files=(
            "rmse_comparison.png",
            "ndcg_vs_ild_pareto.png",
            "cold_vs_warm_ndcg.png",
        ),
    )
    assert "H1" in md and "H4" in md
    assert "SIMULATED SMOKE" in md
    assert "0.8900" in md
    assert "rmse_comparison.png" in md

    md_path, json_path = write_reproduce_artifacts(report, md, out_dir=tmp_path)
    assert md_path.name == "hypothesis_summary.md" and md_path.exists()
    assert json_path.name == "reproduce_summary.json" and json_path.exists()
    parsed = json.loads(json_path.read_text(encoding="utf-8"))
    assert parsed["seed"] == 42 and parsed["git_commit"] == "deadbeef"

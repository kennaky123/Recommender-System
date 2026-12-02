from __future__ import annotations

import math
from pathlib import Path
from typing import Any

import pandas as pd
import pytest

from recsys.evaluation.interleaving_analyzer import InterleavingReport
from recsys.evaluation.runner import MetricRecord
from recsys.reproduce_all import (
    evaluate_h1,
    evaluate_h2,
    evaluate_h3,
    evaluate_h4,
    simulate_interleaving_smoke_sessions,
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

"""Offline evaluation package: temporal splits, 12 metrics, and statistical significance."""

from recsys.evaluation.metrics import (
    AccuracySummary,
    EvaluationResult,
    RankingAndBeyondSummary,
    compute_accuracy_metrics,
    compute_beyond_accuracy_metrics,
    compute_ranking_metrics_for_user,
    evaluate_predictions,
)
from recsys.evaluation.splits import (
    SplitResult,
    build_cold_start_prefix_split,
    build_split_config_payload,
    temporal_expanding_kfold,
    temporal_global_split,
)
from recsys.evaluation.stats import (
    MeanCI95,
    PairedTestResult,
    compute_mean_and_ci95,
    paired_significance_test,
    sanitize_json_floats,
    summarize_with_ci_and_tests,
)

__all__ = [
    "AccuracySummary",
    "EvaluationResult",
    "MeanCI95",
    "PairedTestResult",
    "RankingAndBeyondSummary",
    "SplitResult",
    "build_cold_start_prefix_split",
    "build_split_config_payload",
    "compute_accuracy_metrics",
    "compute_beyond_accuracy_metrics",
    "compute_mean_and_ci95",
    "compute_ranking_metrics_for_user",
    "evaluate_predictions",
    "paired_significance_test",
    "sanitize_json_floats",
    "summarize_with_ci_and_tests",
    "temporal_expanding_kfold",
    "temporal_global_split",
]

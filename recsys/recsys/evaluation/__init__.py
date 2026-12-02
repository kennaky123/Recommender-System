"""Offline evaluation package: temporal splits, 12 metrics, and statistical significance."""

from recsys.evaluation.interleaving_analyzer import (
    INTERLEAVING_SESSIONS_SQL,
    InterleavingReport,
    analyze_interleaving_sessions,
    compute_interleaving_stats,
)
from recsys.evaluation.metrics import (
    AccuracySummary,
    EvaluationResult,
    RankingAndBeyondSummary,
    compute_accuracy_metrics,
    compute_beyond_accuracy_metrics,
    compute_ranking_metrics_for_user,
    evaluate_predictions,
)
from recsys.evaluation.runner import (
    DEFAULT_EVAL_ALGORITHMS,
    MetricRecord,
    build_popularity_rankings,
    export_report_artifacts,
    filter_aux_tables_by_cutoff,
    fit_evaluation_models,
    run_offline_evaluation,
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
    "DEFAULT_EVAL_ALGORITHMS",
    "EvaluationResult",
    "INTERLEAVING_SESSIONS_SQL",
    "InterleavingReport",
    "MeanCI95",
    "MetricRecord",
    "PairedTestResult",
    "RankingAndBeyondSummary",
    "SplitResult",
    "analyze_interleaving_sessions",
    "build_cold_start_prefix_split",
    "build_popularity_rankings",
    "build_split_config_payload",
    "compute_accuracy_metrics",
    "compute_beyond_accuracy_metrics",
    "compute_interleaving_stats",
    "compute_mean_and_ci95",
    "compute_ranking_metrics_for_user",
    "evaluate_predictions",
    "export_report_artifacts",
    "filter_aux_tables_by_cutoff",
    "fit_evaluation_models",
    "paired_significance_test",
    "run_offline_evaluation",
    "sanitize_json_floats",
    "summarize_with_ci_and_tests",
    "temporal_expanding_kfold",
    "temporal_global_split",
]

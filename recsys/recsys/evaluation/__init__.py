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
    build_split_config_payload,
    temporal_expanding_kfold,
    temporal_global_split,
)

__all__ = [
    "AccuracySummary",
    "EvaluationResult",
    "RankingAndBeyondSummary",
    "SplitResult",
    "build_split_config_payload",
    "compute_accuracy_metrics",
    "compute_beyond_accuracy_metrics",
    "compute_ranking_metrics_for_user",
    "evaluate_predictions",
    "temporal_expanding_kfold",
    "temporal_global_split",
]

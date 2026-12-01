"""Offline evaluation package: temporal splits, 12 metrics, and statistical significance."""

from recsys.evaluation.splits import (
    SplitResult,
    build_split_config_payload,
    temporal_expanding_kfold,
    temporal_global_split,
)

__all__ = [
    "SplitResult",
    "build_split_config_payload",
    "temporal_expanding_kfold",
    "temporal_global_split",
]

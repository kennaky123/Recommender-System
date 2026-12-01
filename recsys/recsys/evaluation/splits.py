"""Leakage-free, synthetic-isolated temporal data splits (TDD §5.1)."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Literal

import numpy as np
import pandas as pd

from recsys.db.loader import filter_real_records

_REQUIRED_COLUMNS = ("user_id", "movie_id", "rating", "rated_at")


@dataclass(frozen=True)
class SplitResult:
    """Container for a temporal train/test split with cold/warm partitions and seen-item map."""

    train_df: pd.DataFrame
    test_df: pd.DataFrame
    cold_start_test_df: pd.DataFrame
    warm_test_df: pd.DataFrame
    train_seen_by_user: dict[int, set[int]]
    cutoff_timestamp: pd.Timestamp | None
    fold_index: int | None = None


def _prepare_real_temporal_ratings(
    ratings_df: pd.DataFrame,
    users_df: pd.DataFrame | None = None,
) -> pd.DataFrame:
    missing = [col for col in _REQUIRED_COLUMNS if col not in ratings_df.columns]
    if missing:
        raise ValueError(f"ratings_df is missing required columns: {missing}")

    if users_df is not None:
        _, df = filter_real_records(users_df, ratings_df)
    else:
        df = ratings_df.copy()
        if "source" in df.columns and not df.empty:
            df = df.loc[
                df["source"].fillna("").astype(str) != "persona_sim"
            ].reset_index(drop=True)

    if df.empty:
        return df.reset_index(drop=True)

    parsed_ts = pd.to_datetime(df["rated_at"], utc=True, errors="coerce")
    if parsed_ts.isna().any():
        raise ValueError("ratings_df contains missing or invalid rated_at timestamps.")
    df["rated_at"] = parsed_ts

    df["user_id"] = pd.to_numeric(df["user_id"], errors="raise").astype(np.int64)
    df["movie_id"] = pd.to_numeric(df["movie_id"], errors="raise").astype(np.int64)
    df["rating"] = pd.to_numeric(df["rating"], errors="raise").astype(np.float64)
    df = df.loc[np.isfinite(df["rating"].to_numpy(dtype=np.float64))]

    return df.sort_values(
        by=["rated_at", "user_id", "movie_id"], kind="mergesort"
    ).reset_index(drop=True)


def _build_split_result(
    train_df: pd.DataFrame,
    raw_test_df: pd.DataFrame,
    *,
    min_train_ratings: int,
    cold_start_threshold: int,
    fold_index: int | None = None,
) -> SplitResult:
    train_clean = train_df.reset_index(drop=True)
    train_seen_by_user: dict[int, set[int]] = {}
    for uid, mid in zip(
        train_clean["user_id"].tolist(), train_clean["movie_id"].tolist()
    ):
        train_seen_by_user.setdefault(int(uid), set()).add(int(mid))

    train_counts = {uid: len(mids) for uid, mids in train_seen_by_user.items()}

    if raw_test_df.empty:
        empty_test = raw_test_df.reset_index(drop=True)
        cutoff = (
            pd.Timestamp(train_clean["rated_at"].max())
            if not train_clean.empty
            else None
        )
        return SplitResult(
            train_df=train_clean,
            test_df=empty_test.copy(),
            cold_start_test_df=empty_test.copy(),
            warm_test_df=empty_test.copy(),
            train_seen_by_user=train_seen_by_user,
            cutoff_timestamp=cutoff,
            fold_index=fold_index,
        )

    unseen_mask = [
        int(mid) not in train_seen_by_user.get(int(uid), set())
        for uid, mid in zip(
            raw_test_df["user_id"].tolist(), raw_test_df["movie_id"].tolist()
        )
    ]
    unseen_test = raw_test_df.loc[unseen_mask].reset_index(drop=True)

    test_uids = unseen_test["user_id"].tolist()
    eval_mask = [train_counts.get(int(uid), 0) >= min_train_ratings for uid in test_uids]
    cold_mask = [
        1 <= train_counts.get(int(uid), 0) < cold_start_threshold for uid in test_uids
    ]
    warm_mask = [
        train_counts.get(int(uid), 0) >= cold_start_threshold for uid in test_uids
    ]

    cutoff = (
        pd.Timestamp(train_clean["rated_at"].max())
        if not train_clean.empty
        else None
    )
    return SplitResult(
        train_df=train_clean,
        test_df=unseen_test.loc[eval_mask].reset_index(drop=True),
        cold_start_test_df=unseen_test.loc[cold_mask].reset_index(drop=True),
        warm_test_df=unseen_test.loc[warm_mask].reset_index(drop=True),
        train_seen_by_user=train_seen_by_user,
        cutoff_timestamp=cutoff,
        fold_index=fold_index,
    )


def temporal_global_split(
    ratings_df: pd.DataFrame,
    test_ratio: float = 0.2,
    min_train_ratings: int = 5,
    *,
    cold_start_threshold: int = 8,
    users_df: pd.DataFrame | None = None,
) -> SplitResult:
    """Split real ratings chronologically (oldest `1 - test_ratio` train, newest `test_ratio` test)."""
    if not (0.0 < float(test_ratio) < 1.0):
        raise ValueError(f"test_ratio must be in (0.0, 1.0), got {test_ratio!r}.")
    if min_train_ratings < 1:
        raise ValueError(f"min_train_ratings must be >= 1, got {min_train_ratings!r}.")
    if cold_start_threshold < 1:
        raise ValueError(
            f"cold_start_threshold must be >= 1, got {cold_start_threshold!r}."
        )

    clean = _prepare_real_temporal_ratings(ratings_df, users_df=users_df)
    if len(clean) < 2:
        raise ValueError("Need at least 2 real finite ratings to perform temporal split.")

    n_test = max(1, int(round(len(clean) * float(test_ratio))))
    cut = min(len(clean) - 1, max(1, len(clean) - n_test))
    train_df = clean.iloc[:cut]
    raw_test_df = clean.iloc[cut:]
    return _build_split_result(
        train_df,
        raw_test_df,
        min_train_ratings=min_train_ratings,
        cold_start_threshold=cold_start_threshold,
        fold_index=None,
    )


def temporal_expanding_kfold(
    ratings_df: pd.DataFrame,
    n_folds: int = 5,
    *,
    min_train_ratings: int = 5,
    cold_start_threshold: int = 8,
    users_df: pd.DataFrame | None = None,
) -> list[SplitResult]:
    """Split real ratings into `n_folds + 1` chronological blocks and yield expanding-window folds."""
    if isinstance(n_folds, bool) or not isinstance(n_folds, int) or n_folds < 2:
        raise ValueError(f"n_folds must be an integer >= 2, got {n_folds!r}.")
    if min_train_ratings < 1:
        raise ValueError(f"min_train_ratings must be >= 1, got {min_train_ratings!r}.")
    if cold_start_threshold < 1:
        raise ValueError(
            f"cold_start_threshold must be >= 1, got {cold_start_threshold!r}."
        )

    clean = _prepare_real_temporal_ratings(ratings_df, users_df=users_df)
    if len(clean) < n_folds + 1:
        raise ValueError(
            f"Need at least {n_folds + 1} real ratings for {n_folds}-fold expanding split, got {len(clean)}."
        )

    chunks = np.array_split(np.arange(len(clean)), n_folds + 1)
    folds: list[SplitResult] = []
    for fold_idx in range(1, n_folds + 1):
        train_indices = np.concatenate(chunks[:fold_idx])
        test_indices = chunks[fold_idx]
        folds.append(
            _build_split_result(
                clean.iloc[train_indices],
                clean.iloc[test_indices],
                min_train_ratings=min_train_ratings,
                cold_start_threshold=cold_start_threshold,
                fold_index=fold_idx,
            )
        )
    return folds


def build_cold_start_prefix_split(
    split: SplitResult,
    *,
    prefix_ratings: int = 5,
    cold_start_threshold: int = 8,
) -> SplitResult:
    """Create a leakage-free cold-start cohort by capping eval users' train history to `prefix_ratings` (< `cold_start_threshold`)."""
    if isinstance(prefix_ratings, bool) or not isinstance(prefix_ratings, int) or prefix_ratings < 1:
        raise ValueError(f"prefix_ratings must be an integer >= 1, got {prefix_ratings!r}.")
    if (
        isinstance(cold_start_threshold, bool)
        or not isinstance(cold_start_threshold, int)
        or prefix_ratings >= cold_start_threshold
    ):
        raise ValueError(
            f"prefix_ratings ({prefix_ratings}) must be < cold_start_threshold ({cold_start_threshold})."
        )

    source_test = (
        split.warm_test_df if not split.warm_test_df.empty else split.test_df
    )
    if split.train_df.empty or source_test.empty:
        return SplitResult(
            train_df=split.train_df.copy(),
            test_df=source_test.iloc[0:0].copy(),
            cold_start_test_df=source_test.iloc[0:0].copy(),
            warm_test_df=source_test.iloc[0:0].copy(),
            train_seen_by_user=dict(split.train_seen_by_user),
            cutoff_timestamp=split.cutoff_timestamp,
            fold_index=split.fold_index,
        )

    target_users = {int(uid) for uid in source_test["user_id"].tolist()}
    ordered_train = split.train_df.sort_values(
        by=["rated_at", "user_id", "movie_id"], kind="mergesort"
    ).reset_index(drop=True)
    within_user_rank = ordered_train.groupby("user_id", sort=False).cumcount()
    is_target = ordered_train["user_id"].astype(int).isin(target_users)
    keep_mask = (~is_target) | (within_user_rank < prefix_ratings)
    masked_train = ordered_train.loc[keep_mask].reset_index(drop=True)
    masked_raw_test = source_test.loc[
        source_test["user_id"].astype(int).isin(target_users)
    ].reset_index(drop=True)

    return _build_split_result(
        masked_train,
        masked_raw_test,
        min_train_ratings=1,
        cold_start_threshold=cold_start_threshold,
        fold_index=split.fold_index,
    )


def build_split_config_payload(
    protocol: Literal["temporal_global_split", "temporal_expanding_5fold"],
    *,
    test_ratio: float = 0.2,
    n_folds: int = 5,
    min_train_ratings: int = 5,
    relevance_threshold: float = 4.0,
    k_values: Sequence[int] = (5, 10, 20),
    random_seed: int = 42,
    exclude_synthetic: bool = True,
) -> dict[str, Any]:
    """Build JSONB `split_config` payload matching `backend_schema.md §4.2.C`."""
    if protocol not in ("temporal_global_split", "temporal_expanding_5fold"):
        raise ValueError(f"Unsupported split protocol: {protocol!r}.")

    payload: dict[str, Any] = {
        "protocol": protocol,
        "testRatio": float(test_ratio),
        "minUserRatings": int(min_train_ratings),
        "relevanceThreshold": float(relevance_threshold),
        "kValues": [int(k) for k in k_values],
        "randomSeed": int(random_seed),
        "excludeSynthetic": bool(exclude_synthetic),
    }
    if protocol == "temporal_expanding_5fold":
        payload["nFolds"] = int(n_folds)
    return payload


__all__ = [
    "SplitResult",
    "build_cold_start_prefix_split",
    "build_split_config_payload",
    "temporal_expanding_kfold",
    "temporal_global_split",
]

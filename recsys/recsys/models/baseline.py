"""Baseline recommenders (`GlobalMeanRecommender`, `BaselineBiasRecommender`) and rating cleanup."""

from __future__ import annotations

import math
from typing import Any, Self

import numpy as np
import pandas as pd

from recsys.config import BaselineBiasConfig
from recsys.models.base import BaseRecommender, clip_rating

_EMPTY_RATINGS_COLUMNS = ("user_id", "movie_id", "rating")


def _empty_clean_ratings() -> pd.DataFrame:
    return pd.DataFrame(
        {
            "user_id": pd.Series(dtype=np.int64),
            "movie_id": pd.Series(dtype=np.int64),
            "rating": pd.Series(dtype=np.float64),
        }
    )


def prepare_clean_ratings(ratings_df: pd.DataFrame) -> pd.DataFrame:
    """Return deduplicated finite `(user_id, movie_id, rating)` rows with `int64/int64/float64` dtypes."""
    if ratings_df.empty:
        return _empty_clean_ratings()

    missing = [col for col in _EMPTY_RATINGS_COLUMNS if col not in ratings_df.columns]
    if missing:
        raise ValueError(f"ratings_df is missing required columns: {missing}")

    cleaned = ratings_df.loc[:, list(_EMPTY_RATINGS_COLUMNS)].copy()
    cleaned = cleaned.dropna(subset=["user_id", "movie_id", "rating"])
    if cleaned.empty:
        return _empty_clean_ratings()

    cleaned["rating"] = pd.to_numeric(cleaned["rating"], errors="coerce").astype(np.float64)
    cleaned = cleaned.loc[np.isfinite(cleaned["rating"].to_numpy(dtype=np.float64))]
    if cleaned.empty:
        return _empty_clean_ratings()

    cleaned["user_id"] = pd.to_numeric(cleaned["user_id"], errors="raise").astype(np.int64)
    cleaned["movie_id"] = pd.to_numeric(cleaned["movie_id"], errors="raise").astype(np.int64)
    cleaned = cleaned.drop_duplicates(subset=["user_id", "movie_id"], keep="last").reset_index(
        drop=True
    )
    return cleaned


def _validate_non_negative_finite(value: float, name: str) -> float:
    val = float(value)
    if not math.isfinite(val) or val < 0.0:
        raise ValueError(f"{name} must be finite and >= 0, got {value!r}.")
    return val


def _validate_positive_int(value: int, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise ValueError(f"{name} must be an integer >= 1, got {value!r}.")
    return int(value)


class GlobalMeanRecommender(BaseRecommender):
    """Non-personalized global mean rating predictor."""

    def __init__(self, model_type: str = "global_mean") -> None:
        super().__init__()
        self.model_type = str(model_type)
        self.global_mean: float = 3.0
        self.total_ratings: int = 0

    def fit(
        self,
        ratings_df: pd.DataFrame,
        movies_df: pd.DataFrame,
        **kwargs: Any,
    ) -> Self:
        """Fit global mean rating over clean training ratings."""
        clean = prepare_clean_ratings(ratings_df)
        self.total_ratings = int(len(clean))
        self.global_mean = float(clean["rating"].mean()) if self.total_ratings > 0 else 3.0
        self._set_catalog_from_movies(movies_df)
        self._is_fitted = True
        return self

    def predict_score(self, user_id: int, movie_id: int) -> float:
        """Return clipped global mean rating for any `(user_id, movie_id)`."""
        self._require_fitted()
        return clip_rating(self.global_mean)

    def get_hyperparams(self) -> dict[str, Any]:
        """Return empty hyperparameters dict."""
        return {}


class BaselineBiasRecommender(BaseRecommender):
    """Regularized alternating baseline bias predictor (`mu + b_u + b_i`) and Bayesian prior."""

    model_type: str = "baseline_bias"

    def __init__(
        self,
        lambda_item: float = 10.0,
        lambda_user: float = 5.0,
        n_iters: int = 5,
        bayesian_m: float = 10.0,
    ) -> None:
        super().__init__()
        self.lambda_item = _validate_non_negative_finite(lambda_item, "lambda_item")
        self.lambda_user = _validate_non_negative_finite(lambda_user, "lambda_user")
        self.n_iters = _validate_positive_int(n_iters, "n_iters")
        self.bayesian_m = _validate_non_negative_finite(bayesian_m, "bayesian_m")

        self.global_mean: float = 3.0
        self.total_ratings: int = 0
        self.user_means: dict[int, float] = {}
        self.user_counts: dict[int, int] = {}
        self.user_biases: dict[int, float] = {}
        self.item_means: dict[int, float] = {}
        self.item_counts: dict[int, int] = {}
        self.item_biases: dict[int, float] = {}
        self.bayesian_avgs: dict[int, float] = {}
        self.popularity_scores: dict[int, float] = {}

    @classmethod
    def from_config(cls, cfg: BaselineBiasConfig) -> BaselineBiasRecommender:
        """Instantiate from a frozen `BaselineBiasConfig`."""
        return cls(
            lambda_item=cfg.lambda_item,
            lambda_user=cfg.lambda_user,
            n_iters=cfg.n_iters,
            bayesian_m=cfg.bayesian_m,
        )

    def fit(
        self,
        ratings_df: pd.DataFrame,
        movies_df: pd.DataFrame,
        **kwargs: Any,
    ) -> Self:
        """Fit user/item biases via vectorized alternating updates and compute Bayesian priors."""
        clean = prepare_clean_ratings(ratings_df)
        self._set_catalog_from_movies(movies_df)

        self.total_ratings = int(len(clean))
        self.user_means = {}
        self.user_counts = {}
        self.user_biases = {}
        self.item_means = {}
        self.item_counts = {}
        self.item_biases = {}
        self.bayesian_avgs = {}
        self.popularity_scores = {}

        if clean.empty:
            self.global_mean = 3.0
            for mid in self._catalog_movie_ids:
                self.item_counts[mid] = 0
                self.bayesian_avgs[mid] = 3.0
                self.popularity_scores[mid] = 0.0
            self._is_fitted = True
            return self

        user_ids = clean["user_id"].to_numpy(dtype=np.int64)
        movie_ids = clean["movie_id"].to_numpy(dtype=np.int64)
        ratings = clean["rating"].to_numpy(dtype=np.float64)

        mu = float(np.mean(ratings))
        self.global_mean = mu

        unique_users, u_idx = np.unique(user_ids, return_inverse=True)
        unique_items, i_idx = np.unique(movie_ids, return_inverse=True)

        u_counts = np.bincount(u_idx)
        i_counts = np.bincount(i_idx)
        u_sums = np.bincount(u_idx, weights=ratings)
        i_sums = np.bincount(i_idx, weights=ratings)
        u_means = u_sums / u_counts
        i_means = i_sums / i_counts

        b_u = np.zeros(len(unique_users), dtype=np.float64)
        b_i = np.zeros(len(unique_items), dtype=np.float64)
        residuals_base = ratings - mu

        for _ in range(self.n_iters):
            item_res = residuals_base - b_u[u_idx]
            b_i = np.bincount(i_idx, weights=item_res, minlength=len(unique_items)) / (
                i_counts + self.lambda_item
            )
            user_res = residuals_base - b_i[i_idx]
            b_u = np.bincount(u_idx, weights=user_res, minlength=len(unique_users)) / (
                u_counts + self.lambda_user
            )

        for idx, uid in enumerate(unique_users):
            uid_int = int(uid)
            self.user_counts[uid_int] = int(u_counts[idx])
            self.user_means[uid_int] = float(u_means[idx])
            self.user_biases[uid_int] = float(b_u[idx])

        for idx, mid in enumerate(unique_items):
            mid_int = int(mid)
            self.item_counts[mid_int] = int(i_counts[idx])
            self.item_means[mid_int] = float(i_means[idx])
            self.item_biases[mid_int] = float(b_i[idx])

        all_movie_ids = set(self._catalog_movie_ids) | set(self.item_counts.keys())
        for mid in all_movie_ids:
            cnt = self.item_counts.get(mid, 0)
            self.item_counts[mid] = cnt
            mean = self.item_means.get(mid, mu)
            denom = cnt + self.bayesian_m
            bayes = (cnt * mean + self.bayesian_m * mu) / denom if denom > 0.0 else mu
            self.bayesian_avgs[mid] = float(bayes)
            self.popularity_scores[mid] = float(bayes * math.log1p(cnt)) if cnt > 0 else 0.0

        self._is_fitted = True
        return self

    def predict_raw(self, user_id: int, movie_id: int) -> float:
        """Return unclipped baseline prediction `mu + b_u + b_i`."""
        self._require_fitted()
        uid = int(user_id)
        mid = int(movie_id)
        return float(
            self.global_mean + self.user_biases.get(uid, 0.0) + self.item_biases.get(mid, 0.0)
        )

    def predict_score(self, user_id: int, movie_id: int) -> float:
        """Predict clipped baseline bias rating in `[0.5, 5.0]`."""
        return clip_rating(self.predict_raw(user_id, movie_id))

    def get_hyperparams(self) -> dict[str, Any]:
        """Return pinned baseline bias hyperparameters matching `BaselineBiasConfig`."""
        return {
            "lambda_item": self.lambda_item,
            "lambda_user": self.lambda_user,
            "n_iters": self.n_iters,
            "bayesian_m": self.bayesian_m,
        }


__all__ = [
    "BaselineBiasRecommender",
    "GlobalMeanRecommender",
    "prepare_clean_ratings",
]

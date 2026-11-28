"""Abstract base recommender interface and rating normalization helpers."""

from __future__ import annotations

import math
from abc import ABC, abstractmethod
from collections.abc import Iterable
from typing import Any, Self

import pandas as pd

RATING_MIN: float = 0.5
RATING_MAX: float = 5.0


def clip_rating(score: float, *, fallback: float | None = None) -> float:
    """Validate finiteness and clip a predicted rating into [0.5, 5.0]."""
    val = float(score)
    if not math.isfinite(val):
        if fallback is not None:
            fb = float(fallback)
            if not math.isfinite(fb):
                raise ValueError("Fallback rating score must be finite.")
            val = fb
        else:
            raise ValueError(f"Rating score must be finite, got {score!r}.")
    return float(min(RATING_MAX, max(RATING_MIN, val)))


def normalize_rating_score(predicted_rating: float) -> float:
    """Map a clipped rating in [0.5, 5.0] to [0.0, 1.0] per TDD §3.7."""
    clipped = clip_rating(predicted_rating)
    return (clipped - RATING_MIN) / (RATING_MAX - RATING_MIN)


class BaseRecommender(ABC):
    """Abstract base class shared by all offline RecSys models."""

    model_type: str = "base"

    def __init__(self) -> None:
        self._is_fitted: bool = False
        self._catalog_movie_ids: list[int] = []

    @property
    def is_fitted(self) -> bool:
        """Return True once `fit()` has completed."""
        return self._is_fitted

    def _require_fitted(self) -> None:
        if not self._is_fitted:
            raise RuntimeError(
                f"{self.__class__.__name__} must be fitted before prediction."
            )

    def _set_catalog_from_movies(self, movies_df: pd.DataFrame) -> None:
        if movies_df.empty or "id" not in movies_df.columns:
            self._catalog_movie_ids = []
            return
        self._catalog_movie_ids = list(
            dict.fromkeys(int(mid) for mid in movies_df["id"].tolist())
        )

    @abstractmethod
    def fit(
        self,
        ratings_df: pd.DataFrame,
        movies_df: pd.DataFrame,
        **kwargs: Any,
    ) -> Self:
        """Fit model parameters on training ratings and movie catalog."""

    @abstractmethod
    def predict_score(self, user_id: int, movie_id: int) -> float:
        """Predict explicit rating or relevance score for `(user_id, movie_id)`."""

    def recommend_top_k(
        self,
        user_id: int,
        k: int,
        exclude_movie_ids: set[int] | None = None,
        candidate_movie_ids: Iterable[int] | None = None,
    ) -> list[tuple[int, float]]:
        """Return Top-K `(movie_id, score)` pairs sorted by `(-score, movie_id)`."""
        self._require_fitted()
        if k <= 0:
            return []

        excluded = exclude_movie_ids or set()
        candidates = (
            list(dict.fromkeys(int(mid) for mid in candidate_movie_ids))
            if candidate_movie_ids is not None
            else self._catalog_movie_ids
        )
        scored: list[tuple[int, float]] = []
        for mid in candidates:
            if mid in excluded:
                continue
            score = float(self.predict_score(user_id, mid))
            if not math.isfinite(score):
                raise ValueError(
                    f"{self.__class__.__name__}.predict_score({user_id}, {mid}) returned non-finite score {score!r}."
                )
            scored.append((mid, score))
        scored.sort(key=lambda item: (-item[1], item[0]))
        return scored[:k]

    def get_hyperparams(self) -> dict[str, Any]:
        """Return hyperparameters used to fit this model instance."""
        return {}


__all__ = [
    "BaseRecommender",
    "RATING_MAX",
    "RATING_MIN",
    "clip_rating",
    "normalize_rating_score",
]

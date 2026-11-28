# recsys/tests/test_base_model.py
import math
from typing import Any, Self

import pandas as pd
import pytest

from recsys.models.base import (
    RATING_MAX,
    RATING_MIN,
    BaseRecommender,
    clip_rating,
    normalize_rating_score,
)


def test_clip_rating_and_normalize_handle_bounds_and_reject_non_finite():
    assert RATING_MIN == 0.5
    assert RATING_MAX == 5.0
    assert clip_rating(0.0) == 0.5
    assert clip_rating(-10.0) == 0.5
    assert clip_rating(3.25) == 3.25
    assert clip_rating(7.5) == 5.0
    assert isinstance(clip_rating(4), float)

    # Non-finite values must never silently slip through without explicit fallback
    with pytest.raises(ValueError, match="finite"):
        clip_rating(float("nan"))
    with pytest.raises(ValueError, match="finite"):
        clip_rating(float("inf"))
    with pytest.raises(ValueError, match="finite"):
        clip_rating(float("-inf"))
    assert clip_rating(float("nan"), fallback=3.5) == 3.5

    # TDD §3.7: (r - 0.5) / 4.5
    assert math.isclose(normalize_rating_score(0.5), 0.0, abs_tol=1e-9)
    assert math.isclose(normalize_rating_score(2.75), 0.5, abs_tol=1e-9)
    assert math.isclose(normalize_rating_score(5.0), 1.0, abs_tol=1e-9)
    assert math.isclose(normalize_rating_score(9.0), 1.0, abs_tol=1.0e-9)


class _StubRecommender(BaseRecommender):
    model_type = "stub"

    def __init__(self, scores: dict[int, float]):
        super().__init__()
        self._scores = scores

    def fit(self, ratings_df: pd.DataFrame, movies_df: pd.DataFrame, **kwargs: Any) -> Self:
        self._set_catalog_from_movies(movies_df)
        self._is_fitted = True
        return self

    def predict_score(self, user_id: int, movie_id: int) -> float:
        self._require_fitted()
        return clip_rating(self._scores.get(movie_id, 3.0))


def test_base_recommender_enforces_fit_guard_exclusion_and_deterministic_tie_break():
    model = _StubRecommender({10: 4.5, 20: 4.5, 30: 5.0, 40: 2.0})
    assert model.is_fitted is False
    with pytest.raises(RuntimeError, match="must be fitted"):
        model.recommend_top_k(user_id=1, k=3)

    movies = pd.DataFrame([{"id": mid} for mid in (40, 20, 10, 30)])
    ratings = pd.DataFrame(columns=["user_id", "movie_id", "rating"])
    chained = model.fit(ratings, movies)
    assert chained is model
    assert model.is_fitted is True

    # Exclude 30 (score 5.0); 10 and 20 tie at 4.5 -> ascending movie_id tie-break
    top2 = model.recommend_top_k(user_id=1, k=2, exclude_movie_ids={30})
    assert top2 == [(10, 4.5), (20, 4.5)]
    assert model.recommend_top_k(user_id=1, k=0) == []
    assert model.recommend_top_k(user_id=1, k=5, candidate_movie_ids=[40, 20]) == [
        (20, 4.5),
        (40, 2.0),
    ]


def test_recommend_top_k_rejects_non_finite_candidate_scores():
    model = _StubRecommender({10: 4.0})
    movies = pd.DataFrame([{"id": 10}, {"id": 20}])
    model.fit(pd.DataFrame(columns=["user_id", "movie_id", "rating"]), movies)
    model.predict_score = lambda user_id, movie_id: (  # type: ignore[method-assign]
        float("nan") if movie_id == 20 else 4.0
    )

    with pytest.raises(ValueError, match="finite"):
        model.recommend_top_k(user_id=1, k=2)

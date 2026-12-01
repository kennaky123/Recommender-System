"""Recommender model abstractions and implementations."""

from recsys.models.base import (
    RATING_MAX,
    RATING_MIN,
    BaseRecommender,
    clip_rating,
    normalize_rating_score,
)
from recsys.models.baseline import (
    BaselineBiasRecommender,
    GlobalMeanRecommender,
)
from recsys.models.funk_svd import FunkSvdBiasRecommender
from recsys.models.hybrid import (
    BordaHybridRecommender,
    MmrReranker,
    SwitchingHybridRecommender,
    WeightedHybridRecommender,
    extract_primary_genres,
    tfidf_cosine_similarity,
)
from recsys.models.item_knn import ItemKnnAdjustedCosineRecommender
from recsys.models.slope_one import WeightedSlopeOneRecommender
from recsys.models.tfidf_cb import TfidfContentRecommender
from recsys.models.user_knn import UserKnnPearsonRecommender

__all__ = [
    "BaseRecommender",
    "BaselineBiasRecommender",
    "BordaHybridRecommender",
    "FunkSvdBiasRecommender",
    "GlobalMeanRecommender",
    "ItemKnnAdjustedCosineRecommender",
    "MmrReranker",
    "RATING_MAX",
    "RATING_MIN",
    "SwitchingHybridRecommender",
    "TfidfContentRecommender",
    "UserKnnPearsonRecommender",
    "WeightedHybridRecommender",
    "WeightedSlopeOneRecommender",
    "clip_rating",
    "extract_primary_genres",
    "normalize_rating_score",
    "tfidf_cosine_similarity",
]

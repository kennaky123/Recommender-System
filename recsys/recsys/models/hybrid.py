"""Python Hybrid recommenders (Weighted, Switching, Borda) and MMR diversity reranker (TDD §3.7-§3.8)."""

from __future__ import annotations

import math
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal, Self

import numpy as np
import pandas as pd

from recsys.config import HybridConfig
from recsys.models.base import (
    RATING_MAX,
    RATING_MIN,
    BaseRecommender,
    clip_rating,
    normalize_rating_score,
)
from recsys.models.baseline import (
    BaselineBiasRecommender,
    _validate_positive_int,
    prepare_clean_ratings,
)
from recsys.models.funk_svd import FunkSvdBiasRecommender
from recsys.models.item_knn import ItemKnnAdjustedCosineRecommender
from recsys.models.tfidf_cb import TfidfContentRecommender
from recsys.models.user_knn import UserKnnPearsonRecommender

DEFAULT_COLD_WEIGHTS: dict[str, float] = {
    "tfidf": 0.65,
    "bayesian": 0.25,
    "context": 0.10,
}

DEFAULT_WARM_WEIGHTS: dict[str, float] = {
    "funk_svd": 0.35,
    "item_knn": 0.25,
    "user_knn": 0.15,
    "tfidf": 0.15,
    "context": 0.10,
}


def _validate_unit_float(value: float, name: str) -> float:
    if isinstance(value, bool):
        raise ValueError(f"{name} must be a finite float in [0.0, 1.0], got {value!r}.")
    val = float(value)
    if not math.isfinite(val) or val < 0.0 or val > 1.0:
        raise ValueError(f"{name} must be finite and in [0.0, 1.0], got {value!r}.")
    return val


def _validate_non_negative_weight(value: float, name: str) -> float:
    if isinstance(value, bool):
        raise ValueError(f"{name} must be a finite float >= 0.0, got {value!r}.")
    val = float(value)
    if not math.isfinite(val) or val < 0.0:
        raise ValueError(f"{name} must be finite and >= 0.0, got {value!r}.")
    return val


def _validate_weight_dict(
    weights: Mapping[str, float] | None,
    defaults: Mapping[str, float],
    name: str,
) -> dict[str, float]:
    resolved: dict[str, float] = {}
    source = defaults if weights is None else weights
    for key in defaults:
        resolved[key] = _validate_non_negative_weight(
            source.get(key, 0.0), f"{name}[{key!r}]"
        )
    if sum(resolved.values()) <= 1e-12:
        raise ValueError(f"{name} must have a strictly positive sum of weights.")
    return resolved


def _clamp01(value: float) -> float:
    val = float(value)
    if not math.isfinite(val):
        return 0.0
    return max(0.0, min(1.0, val))


def _norm_to_rating(norm_score: float) -> float:
    return clip_rating(RATING_MIN + (RATING_MAX - RATING_MIN) * _clamp01(norm_score))


def _l2_norm(vec: Mapping[str, float]) -> float:
    norm_sq = 0.0
    for val in vec.values():
        f = float(val)
        if not math.isfinite(f):
            return math.nan
        norm_sq += f * f
    return math.sqrt(norm_sq)


def _to_unit_vector(vec: Mapping[str, float]) -> dict[str, float]:
    if not vec:
        return {}
    norm = _l2_norm(vec)
    if not math.isfinite(norm) or norm <= 1e-12:
        return {}
    return {term: float(val) / norm for term, val in vec.items()}


def _unit_dot_similarity(
    unit_a: Mapping[str, float],
    unit_b: Mapping[str, float],
) -> float:
    if not unit_a or not unit_b:
        return 0.0
    small, large = (unit_a, unit_b) if len(unit_a) <= len(unit_b) else (unit_b, unit_a)
    dot = 0.0
    for term, weight in small.items():
        if term in large:
            dot += weight * large[term]
    if not math.isfinite(dot):
        return 0.0
    return float(max(0.0, min(1.0, dot)))


def tfidf_cosine_similarity(
    vec_a: Mapping[str, float],
    vec_b: Mapping[str, float],
) -> float:
    """Compute cosine similarity in `[0.0, 1.0]` between two sparse TF-IDF maps."""
    if not vec_a or not vec_b:
        return 0.0

    norm_a = _l2_norm(vec_a)
    norm_b = _l2_norm(vec_b)
    if (
        not (math.isfinite(norm_a) and math.isfinite(norm_b))
        or norm_a <= 1e-12
        or norm_b <= 1e-12
    ):
        return 0.0

    small, large = (vec_a, vec_b) if len(vec_a) <= len(vec_b) else (vec_b, vec_a)
    dot = 0.0
    for term, weight in small.items():
        if term in large:
            dot += float(weight) * float(large[term])
    if not math.isfinite(dot):
        return 0.0
    return float(max(0.0, min(1.0, dot / (norm_a * norm_b))))


def extract_primary_genres(movies_df: pd.DataFrame) -> dict[int, str]:
    """Extract the first non-empty genre string for each movie `id` in `movies_df`."""
    if movies_df.empty or "id" not in movies_df.columns or "genres" not in movies_df.columns:
        return {}

    result: dict[int, str] = {}
    for raw_id, raw_genres in zip(movies_df["id"].tolist(), movies_df["genres"].tolist()):
        if raw_id is None or raw_id is pd.NA:
            continue
        if isinstance(raw_id, (float, np.floating)) and math.isnan(float(raw_id)):
            continue
        mid = int(raw_id)

        primary = ""
        if isinstance(raw_genres, str):
            primary = raw_genres.strip()
        elif isinstance(raw_genres, (bytes, bytearray, dict)):
            primary = ""
        elif isinstance(raw_genres, Iterable):
            for item in raw_genres:
                if item is None or item is pd.NA:
                    continue
                if isinstance(item, (float, np.floating)) and math.isnan(float(item)):
                    continue
                text = str(item).strip()
                if text:
                    primary = text
                    break
        if primary:
            result[mid] = primary
    return result


class MmrReranker:
    """Maximal Marginal Relevance reranker with max-2 consecutive primary genre constraint."""

    DEFAULT_LAMBDA_REL: float = 0.75
    MAX_CONSECUTIVE_PRIMARY_GENRE: int = 2

    def rerank(
        self,
        candidates: Sequence[tuple[int, float]],
        movie_tfidf_vecs: Mapping[int, Mapping[str, float]],
        *,
        limit: int,
        lambda_rel: float = DEFAULT_LAMBDA_REL,
        primary_genres: Mapping[int, str] | None = None,
    ) -> list[tuple[int, float]]:
        """Select up to `limit` items balancing relevance and TF-IDF diversity without stalling."""
        lam = _validate_unit_float(lambda_rel, "lambda_rel")
        if limit <= 0 or not candidates:
            return []

        deduped: dict[int, float] = {}
        for raw_mid, raw_score in candidates:
            mid = int(raw_mid)
            score = float(raw_score)
            if not math.isfinite(score):
                raise ValueError(f"MMR candidate score must be finite, got {raw_score!r}.")
            if mid not in deduped or score > deduped[mid]:
                deduped[mid] = score

        remaining: list[tuple[int, float]] = list(deduped.items())
        target_count = min(int(limit), len(remaining))
        genre_lookup = primary_genres or {}
        unit_vecs: dict[int, dict[str, float]] = {
            mid: _to_unit_vector(movie_tfidf_vecs.get(mid, {})) for mid in deduped
        }
        max_sim_by_mid: dict[int, float] = {mid: 0.0 for mid in deduped}

        def _norm_genre(mid: int) -> str:
            return str(genre_lookup.get(mid, "") or "").strip().lower()

        selected: list[tuple[int, float]] = []
        while len(selected) < target_count and remaining:
            blocked_genre = ""
            if len(selected) >= self.MAX_CONSECUTIVE_PRIMARY_GENRE:
                g_tail = _norm_genre(selected[-1][0])
                g_prev = _norm_genre(selected[-2][0])
                if g_tail and g_tail == g_prev:
                    blocked_genre = g_tail

            if blocked_genre:
                diverse_pool = [
                    item for item in remaining if _norm_genre(item[0]) != blocked_genre
                ]
                pool = diverse_pool if diverse_pool else remaining
            else:
                pool = remaining

            best_mmr = -math.inf
            best_item = pool[0]

            for cand_mid, cand_rel in pool:
                max_sim = max_sim_by_mid[cand_mid]
                mmr_score = lam * cand_rel - (1.0 - lam) * max_sim
                if (
                    mmr_score > best_mmr + 1e-12
                    or (
                        abs(mmr_score - best_mmr) <= 1e-12
                        and (
                            cand_rel > best_item[1]
                            or (cand_rel == best_item[1] and cand_mid < best_item[0])
                        )
                    )
                ):
                    best_mmr = mmr_score
                    best_item = (cand_mid, cand_rel)

            selected.append(best_item)
            remaining.remove(best_item)
            best_vec = unit_vecs[best_item[0]]
            if best_vec:
                for rem_mid, _ in remaining:
                    sim = _unit_dot_similarity(unit_vecs[rem_mid], best_vec)
                    if sim > max_sim_by_mid[rem_mid]:
                        max_sim_by_mid[rem_mid] = sim

        return selected


@dataclass(frozen=True)
class _HybridComponents:
    baseline: BaselineBiasRecommender
    funk_svd: FunkSvdBiasRecommender | None
    item_knn: ItemKnnAdjustedCosineRecommender | None
    user_knn: UserKnnPearsonRecommender | None
    tfidf_cb: TfidfContentRecommender


def _resolve_components(
    clean_ratings: pd.DataFrame,
    movies_df: pd.DataFrame,
    *,
    baseline: BaselineBiasRecommender | None = None,
    funk_svd: FunkSvdBiasRecommender | None = None,
    item_knn: ItemKnnAdjustedCosineRecommender | None = None,
    user_knn: UserKnnPearsonRecommender | None = None,
    tfidf_cb: TfidfContentRecommender | None = None,
    watch_history_df: pd.DataFrame | None = None,
    watchlist_df: pd.DataFrame | None = None,
    users_df: pd.DataFrame | None = None,
    seed: int = 42,
    need_cf: bool = True,
) -> _HybridComponents:
    if baseline is not None:
        baseline._require_fitted()
        resolved_base = baseline
    else:
        resolved_base = BaselineBiasRecommender().fit(clean_ratings, movies_df)

    if tfidf_cb is not None:
        tfidf_cb._require_fitted()
        resolved_tfidf = tfidf_cb
    else:
        resolved_tfidf = TfidfContentRecommender().fit(
            clean_ratings,
            movies_df,
            watch_history_df=watch_history_df,
            watchlist_df=watchlist_df,
            users_df=users_df,
        )

    resolved_svd: FunkSvdBiasRecommender | None = None
    resolved_iknn: ItemKnnAdjustedCosineRecommender | None = None
    resolved_uknn: UserKnnPearsonRecommender | None = None

    if need_cf:
        if funk_svd is not None:
            funk_svd._require_fitted()
            resolved_svd = funk_svd
        else:
            resolved_svd = FunkSvdBiasRecommender(seed=seed).fit(clean_ratings, movies_df)

        if item_knn is not None:
            item_knn._require_fitted()
            resolved_iknn = item_knn
        else:
            resolved_iknn = ItemKnnAdjustedCosineRecommender().fit(
                clean_ratings, movies_df, baseline=resolved_base
            )

        if user_knn is not None:
            user_knn._require_fitted()
            resolved_uknn = user_knn
        else:
            resolved_uknn = UserKnnPearsonRecommender().fit(
                clean_ratings, movies_df, baseline=resolved_base
            )

    return _HybridComponents(
        baseline=resolved_base,
        funk_svd=resolved_svd,
        item_knn=resolved_iknn,
        user_knn=resolved_uknn,
        tfidf_cb=resolved_tfidf,
    )


def _resolve_context_score(
    context_score_fn: Callable[[int, int], float] | None,
    user_id: int,
    movie_id: int,
) -> float:
    if context_score_fn is None:
        return 0.5
    return _clamp01(float(context_score_fn(user_id, movie_id)))


class WeightedHybridRecommender(BaseRecommender):
    """Weighted Hybrid combining Funk SVD, Item-kNN, User-kNN, TF-IDF, and Context (TDD §3.7)."""

    model_type: str = "weighted_hybrid"

    def __init__(
        self,
        *,
        warm_weights: Mapping[str, float] | None = None,
        seed: int = 42,
        context_score_fn: Callable[[int, int], float] | None = None,
    ) -> None:
        super().__init__()
        self.warm_weights = _validate_weight_dict(
            warm_weights, DEFAULT_WARM_WEIGHTS, "warm_weights"
        )
        self.seed = _validate_positive_int(seed + 1, "seed + 1") - 1
        self.context_score_fn = context_score_fn
        self._components: _HybridComponents | None = None

    @classmethod
    def from_config(
        cls,
        cfg: HybridConfig,
        *,
        seed: int = 42,
    ) -> WeightedHybridRecommender:
        """Instantiate from a frozen `HybridConfig`."""
        return cls(warm_weights=cfg.warm_weights, seed=seed)

    def fit(
        self,
        ratings_df: pd.DataFrame,
        movies_df: pd.DataFrame,
        *,
        baseline: BaselineBiasRecommender | None = None,
        funk_svd: FunkSvdBiasRecommender | None = None,
        item_knn: ItemKnnAdjustedCosineRecommender | None = None,
        user_knn: UserKnnPearsonRecommender | None = None,
        tfidf_cb: TfidfContentRecommender | None = None,
        watch_history_df: pd.DataFrame | None = None,
        watchlist_df: pd.DataFrame | None = None,
        users_df: pd.DataFrame | None = None,
        **kwargs: Any,
    ) -> Self:
        """Fit or reuse component recommenders on training data."""
        clean = prepare_clean_ratings(ratings_df)
        self._set_catalog_from_movies(movies_df)
        self._components = _resolve_components(
            clean,
            movies_df,
            baseline=baseline,
            funk_svd=funk_svd,
            item_knn=item_knn,
            user_knn=user_knn,
            tfidf_cb=tfidf_cb,
            watch_history_df=watch_history_df,
            watchlist_df=watchlist_df,
            users_df=users_df,
            seed=self.seed,
            need_cf=True,
        )
        self._is_fitted = True
        return self

    def predict_normalized(self, user_id: int, movie_id: int) -> float:
        """Predict normalized hybrid relevance score in `[0.0, 1.0]`."""
        self._require_fitted()
        assert self._components is not None
        assert self._components.funk_svd is not None
        assert self._components.item_knn is not None
        assert self._components.user_knn is not None

        uid = int(user_id)
        mid = int(movie_id)
        s_svd = normalize_rating_score(self._components.funk_svd.predict_score(uid, mid))
        s_iknn = normalize_rating_score(self._components.item_knn.predict_score(uid, mid))
        s_uknn = normalize_rating_score(self._components.user_knn.predict_score(uid, mid))
        s_tfidf = self._components.tfidf_cb.predict_similarity(uid, mid)
        s_ctx = _resolve_context_score(self.context_score_fn, uid, mid)

        w = self.warm_weights
        total_w = sum(w.values())
        raw = (
            w["funk_svd"] * s_svd
            + w["item_knn"] * s_iknn
            + w["user_knn"] * s_uknn
            + w["tfidf"] * s_tfidf
            + w["context"] * s_ctx
        ) / total_w
        return _clamp01(raw)

    def predict_score(self, user_id: int, movie_id: int) -> float:
        """Map normalized weighted hybrid score into `[0.5, 5.0]`."""
        return _norm_to_rating(self.predict_normalized(user_id, movie_id))

    def get_hyperparams(self) -> dict[str, Any]:
        """Return pinned weighted hybrid hyperparameters."""
        return {
            "warm_weights": dict(self.warm_weights),
            "seed": self.seed,
        }


class SwitchingHybridRecommender(BaseRecommender):
    """Switching Hybrid (`<8` cold vs `>=8` warm) with optional MMR diversity reranking (TDD §3.7-§3.8)."""

    def __init__(
        self,
        *,
        cold_start_threshold: int = 8,
        cold_weights: Mapping[str, float] | None = None,
        warm_weights: Mapping[str, float] | None = None,
        use_mmr: bool = False,
        mmr_lambda_rel: float = 0.75,
        mmr_pool_size: int = 100,
        seed: int = 42,
        context_score_fn: Callable[[int, int], float] | None = None,
    ) -> None:
        super().__init__()
        self.cold_start_threshold = _validate_positive_int(
            cold_start_threshold, "cold_start_threshold"
        )
        self.cold_weights = _validate_weight_dict(
            cold_weights, DEFAULT_COLD_WEIGHTS, "cold_weights"
        )
        self.warm_weights = _validate_weight_dict(
            warm_weights, DEFAULT_WARM_WEIGHTS, "warm_weights"
        )
        self.use_mmr = bool(use_mmr)
        self.mmr_lambda_rel = _validate_unit_float(mmr_lambda_rel, "mmr_lambda_rel")
        self.mmr_pool_size = _validate_positive_int(mmr_pool_size, "mmr_pool_size")
        self.seed = _validate_positive_int(seed + 1, "seed + 1") - 1
        self.context_score_fn = context_score_fn

        self.model_type: str = (
            "switching_hybrid_mmr" if self.use_mmr else "switching_hybrid"
        )
        self._components: _HybridComponents | None = None
        self._primary_genres: dict[int, str] = {}
        self._mmr_reranker = MmrReranker()

    @classmethod
    def from_config(
        cls,
        cfg: HybridConfig,
        *,
        use_mmr: bool = False,
        seed: int = 42,
    ) -> SwitchingHybridRecommender:
        """Instantiate from a frozen `HybridConfig`."""
        return cls(
            cold_start_threshold=cfg.cold_start_threshold,
            cold_weights=cfg.cold_weights,
            warm_weights=cfg.warm_weights,
            use_mmr=use_mmr,
            mmr_lambda_rel=cfg.mmr_lambda_rel,
            seed=seed,
        )

    def fit(
        self,
        ratings_df: pd.DataFrame,
        movies_df: pd.DataFrame,
        *,
        baseline: BaselineBiasRecommender | None = None,
        funk_svd: FunkSvdBiasRecommender | None = None,
        item_knn: ItemKnnAdjustedCosineRecommender | None = None,
        user_knn: UserKnnPearsonRecommender | None = None,
        tfidf_cb: TfidfContentRecommender | None = None,
        watch_history_df: pd.DataFrame | None = None,
        watchlist_df: pd.DataFrame | None = None,
        users_df: pd.DataFrame | None = None,
        **kwargs: Any,
    ) -> Self:
        """Fit or reuse component models and extract catalog primary genres."""
        clean = prepare_clean_ratings(ratings_df)
        self._set_catalog_from_movies(movies_df)
        self._primary_genres = extract_primary_genres(movies_df)
        self._components = _resolve_components(
            clean,
            movies_df,
            baseline=baseline,
            funk_svd=funk_svd,
            item_knn=item_knn,
            user_knn=user_knn,
            tfidf_cb=tfidf_cb,
            watch_history_df=watch_history_df,
            watchlist_df=watchlist_df,
            users_df=users_df,
            seed=self.seed,
            need_cf=True,
        )
        self._is_fitted = True
        return self

    def resolve_tier(self, user_id: int) -> Literal["cold", "warm"]:
        """Return `'cold'` when train rating count `< cold_start_threshold`, else `'warm'`."""
        self._require_fitted()
        assert self._components is not None
        count = self._components.baseline.user_counts.get(int(user_id), 0)
        return "cold" if count < self.cold_start_threshold else "warm"

    def predict_normalized(self, user_id: int, movie_id: int) -> float:
        """Predict normalized relevance score in `[0.0, 1.0]` using cold or warm tier."""
        self._require_fitted()
        assert self._components is not None
        uid = int(user_id)
        mid = int(movie_id)
        s_tfidf = self._components.tfidf_cb.predict_similarity(uid, mid)
        s_ctx = _resolve_context_score(self.context_score_fn, uid, mid)

        if self.resolve_tier(uid) == "cold":
            bayes_rating = self._components.baseline.bayesian_avgs.get(
                mid, self._components.baseline.global_mean
            )
            s_bayes = normalize_rating_score(bayes_rating)
            cw = self.cold_weights
            raw = (
                cw["tfidf"] * s_tfidf
                + cw["bayesian"] * s_bayes
                + cw["context"] * s_ctx
            ) / sum(cw.values())
            return _clamp01(raw)

        assert self._components.funk_svd is not None
        assert self._components.item_knn is not None
        assert self._components.user_knn is not None
        s_svd = normalize_rating_score(self._components.funk_svd.predict_score(uid, mid))
        s_iknn = normalize_rating_score(self._components.item_knn.predict_score(uid, mid))
        s_uknn = normalize_rating_score(self._components.user_knn.predict_score(uid, mid))
        ww = self.warm_weights
        raw = (
            ww["funk_svd"] * s_svd
            + ww["item_knn"] * s_iknn
            + ww["user_knn"] * s_uknn
            + ww["tfidf"] * s_tfidf
            + ww["context"] * s_ctx
        ) / sum(ww.values())
        return _clamp01(raw)

    def predict_score(self, user_id: int, movie_id: int) -> float:
        """Map normalized switching hybrid score into `[0.5, 5.0]`."""
        return _norm_to_rating(self.predict_normalized(user_id, movie_id))

    def recommend_top_k(
        self,
        user_id: int,
        k: int,
        exclude_movie_ids: set[int] | None = None,
        candidate_movie_ids: Iterable[int] | None = None,
    ) -> list[tuple[int, float]]:
        """Return Top-K `(movie_id, rating_score)` pairs, applying MMR on `[0, 1]` scores if enabled."""
        self._require_fitted()
        assert self._components is not None
        if k <= 0:
            return []

        excluded = exclude_movie_ids or set()
        candidates = (
            list(dict.fromkeys(int(mid) for mid in candidate_movie_ids))
            if candidate_movie_ids is not None
            else self._catalog_movie_ids
        )
        scored_norm: list[tuple[int, float]] = []
        for mid in candidates:
            if mid in excluded:
                continue
            scored_norm.append((mid, self.predict_normalized(user_id, mid)))

        scored_norm.sort(key=lambda item: (-item[1], item[0]))
        if not self.use_mmr:
            return [(mid, _norm_to_rating(norm)) for mid, norm in scored_norm[:k]]

        pool_limit = max(int(k), self.mmr_pool_size)
        reranked = self._mmr_reranker.rerank(
            scored_norm[:pool_limit],
            self._components.tfidf_cb.movie_vectors,
            limit=k,
            lambda_rel=self.mmr_lambda_rel,
            primary_genres=self._primary_genres,
        )
        return [(mid, _norm_to_rating(norm)) for mid, norm in reranked]

    def get_hyperparams(self) -> dict[str, Any]:
        """Return pinned switching hybrid hyperparameters."""
        return {
            "cold_start_threshold": self.cold_start_threshold,
            "cold_weights": dict(self.cold_weights),
            "warm_weights": dict(self.warm_weights),
            "use_mmr": self.use_mmr,
            "mmr_lambda_rel": self.mmr_lambda_rel,
            "mmr_pool_size": self.mmr_pool_size,
            "seed": self.seed,
        }


class BordaHybridRecommender(BaseRecommender):
    """Borda Count Rank Aggregation between CF and CB branches (TDD §3.7)."""

    model_type: str = "borda_hybrid"

    def __init__(
        self,
        *,
        borda_m: int = 50,
        cf_weight: float = 0.6,
        cb_weight: float = 0.4,
        cold_start_threshold: int = 8,
        seed: int = 42,
    ) -> None:
        super().__init__()
        self.borda_m = _validate_positive_int(borda_m, "borda_m")
        self.cf_weight = _validate_non_negative_weight(cf_weight, "cf_weight")
        self.cb_weight = _validate_non_negative_weight(cb_weight, "cb_weight")
        if self.cf_weight + self.cb_weight <= 1e-12:
            raise ValueError("cf_weight + cb_weight must be strictly positive.")
        self.cold_start_threshold = _validate_positive_int(
            cold_start_threshold, "cold_start_threshold"
        )
        self.seed = _validate_positive_int(seed + 1, "seed + 1") - 1
        self._components: _HybridComponents | None = None

    @classmethod
    def from_config(
        cls,
        cfg: HybridConfig,
        *,
        seed: int = 42,
    ) -> BordaHybridRecommender:
        """Instantiate from a frozen `HybridConfig`."""
        return cls(
            borda_m=cfg.borda_m,
            cold_start_threshold=cfg.cold_start_threshold,
            seed=seed,
        )

    def fit(
        self,
        ratings_df: pd.DataFrame,
        movies_df: pd.DataFrame,
        *,
        baseline: BaselineBiasRecommender | None = None,
        funk_svd: FunkSvdBiasRecommender | None = None,
        item_knn: ItemKnnAdjustedCosineRecommender | None = None,
        user_knn: UserKnnPearsonRecommender | None = None,
        tfidf_cb: TfidfContentRecommender | None = None,
        watch_history_df: pd.DataFrame | None = None,
        watchlist_df: pd.DataFrame | None = None,
        users_df: pd.DataFrame | None = None,
        **kwargs: Any,
    ) -> Self:
        """Fit or reuse component models for Borda CF vs CB rank aggregation."""
        clean = prepare_clean_ratings(ratings_df)
        self._set_catalog_from_movies(movies_df)
        self._components = _resolve_components(
            clean,
            movies_df,
            baseline=baseline,
            funk_svd=funk_svd,
            item_knn=item_knn,
            user_knn=user_knn,
            tfidf_cb=tfidf_cb,
            watch_history_df=watch_history_df,
            watchlist_df=watchlist_df,
            users_df=users_df,
            seed=self.seed,
            need_cf=True,
        )
        self._is_fitted = True
        return self

    def _cf_and_cb_scores(self, user_id: int, movie_id: int) -> tuple[float, float]:
        assert self._components is not None
        assert self._components.funk_svd is not None
        assert self._components.item_knn is not None
        assert self._components.user_knn is not None

        uid = int(user_id)
        mid = int(movie_id)
        cb_score = self._components.tfidf_cb.predict_similarity(uid, mid)
        if self._components.baseline.user_counts.get(uid, 0) >= self.cold_start_threshold:
            s_svd = normalize_rating_score(self._components.funk_svd.predict_score(uid, mid))
            s_iknn = normalize_rating_score(self._components.item_knn.predict_score(uid, mid))
            s_uknn = normalize_rating_score(self._components.user_knn.predict_score(uid, mid))
            cf_score = (0.35 * s_svd + 0.25 * s_iknn + 0.15 * s_uknn) / 0.75
        else:
            bayes_rating = self._components.baseline.bayesian_avgs.get(
                mid, self._components.baseline.global_mean
            )
            cf_score = normalize_rating_score(bayes_rating)
        return _clamp01(cf_score), _clamp01(cb_score)

    def predict_score(self, user_id: int, movie_id: int) -> float:
        """Predict blended CF/CB score in `[0.5, 5.0]` for pointwise rating evaluation."""
        self._require_fitted()
        cf_score, cb_score = self._cf_and_cb_scores(user_id, movie_id)
        norm = (self.cf_weight * cf_score + self.cb_weight * cb_score) / (
            self.cf_weight + self.cb_weight
        )
        return _norm_to_rating(norm)

    def recommend_top_k(
        self,
        user_id: int,
        k: int,
        exclude_movie_ids: set[int] | None = None,
        candidate_movie_ids: Iterable[int] | None = None,
    ) -> list[tuple[int, float]]:
        """Rank candidates via Top-M Borda Count aggregation matching Node.js orchestrator."""
        self._require_fitted()
        if k <= 0:
            return []

        excluded = exclude_movie_ids or set()
        candidates = (
            list(dict.fromkeys(int(mid) for mid in candidate_movie_ids))
            if candidate_movie_ids is not None
            else self._catalog_movie_ids
        )
        evaluated: list[tuple[int, float, float]] = []
        for mid in candidates:
            if mid in excluded:
                continue
            cf_score, cb_score = self._cf_and_cb_scores(user_id, mid)
            evaluated.append((mid, cf_score, cb_score))

        if not evaluated:
            return []

        m = self.borda_m
        cf_order = sorted(evaluated, key=lambda row: (-row[1], row[0]))[:m]
        cb_order = sorted(evaluated, key=lambda row: (-row[2], row[0]))[:m]
        cf_ranks = {row[0]: idx for idx, row in enumerate(cf_order)}
        cb_ranks = {row[0]: idx for idx, row in enumerate(cb_order)}

        denom = m * (self.cf_weight + self.cb_weight)
        ranked: list[tuple[int, float]] = []
        for mid, _, _ in evaluated:
            r_cf = cf_ranks.get(mid)
            r_cb = cb_ranks.get(mid)
            cf_pts = max(0, m - r_cf) if r_cf is not None else 0
            cb_pts = max(0, m - r_cb) if r_cb is not None else 0
            borda_raw = self.cf_weight * cf_pts + self.cb_weight * cb_pts
            norm = _clamp01(borda_raw / denom) if denom > 0.0 else 0.0
            ranked.append((mid, _norm_to_rating(norm)))

        ranked.sort(key=lambda item: (-item[1], item[0]))
        return ranked[:k]

    def get_hyperparams(self) -> dict[str, Any]:
        """Return pinned Borda hybrid hyperparameters."""
        return {
            "borda_m": self.borda_m,
            "cf_weight": self.cf_weight,
            "cb_weight": self.cb_weight,
            "cold_start_threshold": self.cold_start_threshold,
            "seed": self.seed,
        }


__all__ = [
    "BordaHybridRecommender",
    "DEFAULT_COLD_WEIGHTS",
    "DEFAULT_WARM_WEIGHTS",
    "MmrReranker",
    "SwitchingHybridRecommender",
    "WeightedHybridRecommender",
    "extract_primary_genres",
    "tfidf_cosine_similarity",
]

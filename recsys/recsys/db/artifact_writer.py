"""Bulk COPY artifact writer and atomic Blue-Green swap for Domain B (TDD §2.2, schema §3.2)."""

from __future__ import annotations

import json
import math
from collections.abc import Callable, Sequence
from datetime import datetime, timezone
from typing import Any

from recsys.models.base import BaseRecommender
from recsys.models.baseline import BaselineBiasRecommender
from recsys.models.funk_svd import FunkSvdBiasRecommender
from recsys.models.item_knn import ItemKnnAdjustedCosineRecommender
from recsys.models.slope_one import WeightedSlopeOneRecommender
from recsys.models.tfidf_cb import TfidfContentRecommender
from recsys.models.user_knn import UserKnnPearsonRecommender

MODEL_TYPES: tuple[str, ...] = (
    "baseline_bias",
    "user_knn",
    "item_knn",
    "funk_svd",
    "slope_one",
    "tfidf_cb",
)

VALID_TFIDF_SOURCE_FIELDS: frozenset[str] = frozenset(
    {"synopsis", "genre", "tag", "title"}
)

_INSERT_MODEL_VERSION_SQL = """
INSERT INTO model_versions (
    model_type,
    version_tag,
    hyperparams,
    dataset_snapshot,
    is_active,
    training_duration_ms
)
VALUES (%s, %s, %s::jsonb, %s::jsonb, FALSE, %s)
RETURNING id
""".strip()

_DEACTIVATE_OLD_VERSIONS_SQL = """
UPDATE model_versions
SET is_active = FALSE
WHERE model_type = %s
  AND is_active = TRUE
  AND id <> %s
""".strip()

_ACTIVATE_NEW_VERSION_SQL = """
UPDATE model_versions
SET is_active = TRUE
WHERE id = %s
""".strip()

_INSERT_GLOBAL_STATS_SQL = """
INSERT INTO global_model_stats (
    model_version_id,
    global_mean,
    total_ratings,
    bayesian_m
)
VALUES (%s, %s, %s, %s)
""".strip()

_COPY_USER_FACTORS_SQL = (
    "COPY user_biases_and_factors "
    "(model_version_id, user_id, user_mean, user_bias, latent_factors, rating_count) "
    "FROM STDIN"
)

_COPY_ITEM_FACTORS_SQL = (
    "COPY item_biases_and_factors "
    "(model_version_id, movie_id, item_mean, item_bias, latent_factors, rating_count) "
    "FROM STDIN"
)

_COPY_USER_SIMILARITIES_SQL = (
    "COPY user_similarities "
    "(model_version_id, user_id, neighbor_user_id, similarity_score, co_rating_count, rank_order) "
    "FROM STDIN"
)

_COPY_ITEM_SIMILARITIES_SQL = (
    "COPY item_similarities "
    "(model_version_id, movie_id, neighbor_movie_id, similarity_score, co_rating_count, slope_one_dev, rank_order) "
    "FROM STDIN"
)

_COPY_TFIDF_TERMS_SQL = (
    "COPY movie_tfidf_terms "
    "(model_version_id, movie_id, term, tfidf_weight, source_field) "
    "FROM STDIN"
)

_UPDATE_MOVIES_BAYESIAN_SQL = """
UPDATE movies AS m
SET bayesian_avg = t.bayesian_avg,
    rating_count = t.rating_count,
    popularity_score = t.popularity_score,
    updated_at = NOW()
FROM unnest(%s::int[], %s::double precision[], %s::int[], %s::double precision[])
    AS t(movie_id, bayesian_avg, rating_count, popularity_score)
WHERE m.id = t.movie_id
""".strip()

_UPDATE_MOVIES_TFIDF_NORM_SQL = """
UPDATE movies AS m
SET tfidf_norm = t.tfidf_norm,
    updated_at = NOW()
FROM unnest(%s::int[], %s::double precision[])
    AS t(movie_id, tfidf_norm)
WHERE m.id = t.movie_id
""".strip()


def _validate_model_type(model_type: str) -> str:
    if model_type not in MODEL_TYPES:
        raise ValueError(
            f"Unsupported model_type {model_type!r}; expected one of {MODEL_TYPES}."
        )
    return model_type


def _require_finite_float(value: Any, name: str) -> float:
    if isinstance(value, bool):
        raise ValueError(f"{name} must be a finite float, got bool {value!r}.")
    val = float(value)
    if not math.isfinite(val):
        raise ValueError(f"{name} must be finite, got {value!r}.")
    return val


def _require_non_negative_int(value: Any, name: str) -> int:
    if isinstance(value, bool):
        raise ValueError(f"{name} must be an integer >= 0, got bool {value!r}.")
    val = int(value)
    if val < 0:
        raise ValueError(f"{name} must be >= 0, got {value!r}.")
    return val


def _require_smallint_rank(rank: int) -> int:
    val = int(rank)
    if val < 1 or val > 32767:
        raise ValueError(f"rank_order must be in [1, 32767], got {rank!r}.")
    return val


def _to_real_list(vec: Sequence[float] | Any, name: str) -> list[float]:
    raw_items = vec.tolist() if hasattr(vec, "tolist") else list(vec)
    if not raw_items:
        raise ValueError(f"{name} must not be empty.")
    return [_require_finite_float(item, f"{name}[]") for item in raw_items]


def _require_fitted_model(model: BaseRecommender) -> None:
    if not model.is_fitted:
        raise RuntimeError(
            f"{model.__class__.__name__} must be fitted before publishing artifacts."
        )


def generate_version_tag(
    model_type: str,
    *,
    now: datetime | None = None,
    suffix: str | None = None,
) -> str:
    """Build a globally unique UTC microsecond-precision `version_tag` for `model_versions`."""
    mt = _validate_model_type(model_type)
    if now is None:
        ts = datetime.now(timezone.utc)
    elif now.tzinfo is None:
        ts = now.replace(tzinfo=timezone.utc)
    else:
        ts = now.astimezone(timezone.utc)

    base = f"{mt}-{ts.strftime('%Y%m%dT%H%M%S')}_{ts.microsecond:06d}Z"
    if suffix is not None:
        cleaned_suffix = suffix.strip()
        if cleaned_suffix:
            return f"{base}-{cleaned_suffix}"
    return base


def execute_blue_green_swap(
    conn: Any,
    model_type: str,
    version_tag: str,
    hyperparams: dict[str, Any],
    dataset_snapshot: dict[str, Any],
    duration_ms: int,
    write_fn: Callable[[Any, int], Any],
) -> int:
    """Insert an inactive `model_versions` row, write artifacts, and swap active flags atomically."""
    mt = _validate_model_type(model_type)
    cleaned_tag = version_tag.strip() if isinstance(version_tag, str) else ""
    if not cleaned_tag:
        raise ValueError("version_tag must be a non-empty string.")
    dur_ms = _require_non_negative_int(duration_ms, "duration_ms")

    hyperparams_json = json.dumps(hyperparams, sort_keys=True)
    snapshot_json = json.dumps(dataset_snapshot, sort_keys=True)

    try:
        with conn.cursor() as cur:
            cur.execute(
                _INSERT_MODEL_VERSION_SQL,
                (mt, cleaned_tag, hyperparams_json, snapshot_json, dur_ms),
            )
            row = cur.fetchone()
            if row is None:
                raise RuntimeError("INSERT INTO model_versions did not return an id.")
            version_id = int(row[0])

            write_fn(cur, version_id)

            # Deactivate existing active version BEFORE activating the new row
            # to satisfy partial unique index `idx_model_versions_active_per_type`.
            cur.execute(_DEACTIVATE_OLD_VERSIONS_SQL, (mt, version_id))
            cur.execute(_ACTIVATE_NEW_VERSION_SQL, (version_id,))
        conn.commit()
        return version_id
    except Exception:
        conn.rollback()
        raise


def _copy_biases_and_factors(
    cur: Any,
    version_id: int,
    *,
    user_ids: Sequence[int],
    user_means: dict[int, float],
    user_biases: dict[int, float],
    user_counts: dict[int, int],
    user_factors: dict[int, Any] | None,
    item_ids: Sequence[int],
    item_means: dict[int, float],
    item_biases: dict[int, float],
    item_counts: dict[int, int],
    item_factors: dict[int, Any] | None,
) -> None:
    with cur.copy(_COPY_USER_FACTORS_SQL) as cp:
        for uid in user_ids:
            uid_int = int(uid)
            vec = user_factors.get(uid_int) if user_factors is not None else None
            factors_list = (
                _to_real_list(vec, f"user_factors[{uid_int}]")
                if vec is not None
                else None
            )
            cp.write_row(
                (
                    version_id,
                    uid_int,
                    _require_finite_float(user_means.get(uid_int, 0.0), "user_mean"),
                    _require_finite_float(user_biases.get(uid_int, 0.0), "user_bias"),
                    factors_list,
                    _require_non_negative_int(user_counts.get(uid_int, 0), "rating_count"),
                )
            )

    with cur.copy(_COPY_ITEM_FACTORS_SQL) as cp:
        for mid in item_ids:
            mid_int = int(mid)
            vec = item_factors.get(mid_int) if item_factors is not None else None
            factors_list = (
                _to_real_list(vec, f"item_factors[{mid_int}]")
                if vec is not None
                else None
            )
            cp.write_row(
                (
                    version_id,
                    mid_int,
                    _require_finite_float(item_means.get(mid_int, 0.0), "item_mean"),
                    _require_finite_float(item_biases.get(mid_int, 0.0), "item_bias"),
                    factors_list,
                    _require_non_negative_int(item_counts.get(mid_int, 0), "rating_count"),
                )
            )


class ArtifactWriter:
    """High-throughput PostgreSQL `COPY` publisher for all 6 Domain B recommender models."""

    def publish_model_artifacts(
        self,
        conn: Any,
        model_type: str,
        version_tag: str,
        hyperparams: dict[str, Any],
        dataset_snapshot: dict[str, Any],
        duration_ms: int,
        write_fn: Callable[[Any, int], Any],
    ) -> int:
        """Publish artifacts via an atomic Blue-Green swap transaction."""
        return execute_blue_green_swap(
            conn=conn,
            model_type=model_type,
            version_tag=version_tag,
            hyperparams=hyperparams,
            dataset_snapshot=dataset_snapshot,
            duration_ms=duration_ms,
            write_fn=write_fn,
        )

    def publish_baseline_bias(
        self,
        conn: Any,
        model: BaselineBiasRecommender,
        *,
        dataset_snapshot: dict[str, Any],
        duration_ms: int,
        version_tag: str | None = None,
    ) -> int:
        """Publish `baseline_bias` stats, user/item biases, and bulk `movies` aggregates."""
        _require_fitted_model(model)
        tag = version_tag or generate_version_tag("baseline_bias")

        def _write(cur: Any, version_id: int) -> None:
            cur.execute(
                _INSERT_GLOBAL_STATS_SQL,
                (
                    version_id,
                    _require_finite_float(model.global_mean, "global_mean"),
                    _require_non_negative_int(model.total_ratings, "total_ratings"),
                    _require_finite_float(model.bayesian_m, "bayesian_m"),
                ),
            )
            _copy_biases_and_factors(
                cur,
                version_id,
                user_ids=sorted(model.user_biases.keys()),
                user_means=model.user_means,
                user_biases=model.user_biases,
                user_counts=model.user_counts,
                user_factors=None,
                item_ids=sorted(model.item_biases.keys()),
                item_means=model.item_means,
                item_biases=model.item_biases,
                item_counts=model.item_counts,
                item_factors=None,
            )

            movie_ids = sorted(model.bayesian_avgs.keys())
            if movie_ids:
                mids_param = [int(mid) for mid in movie_ids]
                bayes_param = [
                    _require_finite_float(model.bayesian_avgs[mid], f"bayesian_avg[{mid}]")
                    for mid in movie_ids
                ]
                counts_param = [
                    _require_non_negative_int(model.item_counts.get(mid, 0), f"rating_count[{mid}]")
                    for mid in movie_ids
                ]
                pop_param = [
                    _require_finite_float(
                        model.popularity_scores.get(mid, 0.0), f"popularity_score[{mid}]"
                    )
                    for mid in movie_ids
                ]
                cur.execute(
                    _UPDATE_MOVIES_BAYESIAN_SQL,
                    (mids_param, bayes_param, counts_param, pop_param),
                )

        return self.publish_model_artifacts(
            conn=conn,
            model_type="baseline_bias",
            version_tag=tag,
            hyperparams=model.get_hyperparams(),
            dataset_snapshot=dataset_snapshot,
            duration_ms=duration_ms,
            write_fn=_write,
        )

    def publish_funk_svd(
        self,
        conn: Any,
        model: FunkSvdBiasRecommender,
        *,
        dataset_snapshot: dict[str, Any],
        duration_ms: int,
        bayesian_m: float = 10.0,
        version_tag: str | None = None,
    ) -> int:
        """Publish `funk_svd` global stats, biases, and native Python `REAL[]` latent vectors."""
        _require_fitted_model(model)
        tag = version_tag or generate_version_tag("funk_svd")
        bayes_m = _require_finite_float(bayesian_m, "bayesian_m")

        def _write(cur: Any, version_id: int) -> None:
            cur.execute(
                _INSERT_GLOBAL_STATS_SQL,
                (
                    version_id,
                    _require_finite_float(model.global_mean, "global_mean"),
                    _require_non_negative_int(model.total_ratings, "total_ratings"),
                    bayes_m,
                ),
            )
            _copy_biases_and_factors(
                cur,
                version_id,
                user_ids=sorted(model.user_biases.keys()),
                user_means=model.user_means,
                user_biases=model.user_biases,
                user_counts=model.user_counts,
                user_factors=model.user_factors,
                item_ids=sorted(model.item_biases.keys()),
                item_means=model.item_means,
                item_biases=model.item_biases,
                item_counts=model.item_counts,
                item_factors=model.item_factors,
            )

        return self.publish_model_artifacts(
            conn=conn,
            model_type="funk_svd",
            version_tag=tag,
            hyperparams=model.get_hyperparams(),
            dataset_snapshot=dataset_snapshot,
            duration_ms=duration_ms,
            write_fn=_write,
        )

    def publish_user_knn(
        self,
        conn: Any,
        model: UserKnnPearsonRecommender,
        *,
        dataset_snapshot: dict[str, Any],
        duration_ms: int,
        version_tag: str | None = None,
    ) -> int:
        """Publish `user_knn` Top-K Pearson neighbors into `user_similarities`."""
        _require_fitted_model(model)
        tag = version_tag or generate_version_tag("user_knn")

        def _write(cur: Any, version_id: int) -> None:
            with cur.copy(_COPY_USER_SIMILARITIES_SQL) as cp:
                for uid, neighbors in sorted(model.user_neighbors.items()):
                    uid_int = int(uid)
                    for rank, (nbr_uid, sim, co_cnt) in enumerate(neighbors, start=1):
                        nbr_int = int(nbr_uid)
                        if uid_int == nbr_int:
                            raise ValueError(
                                f"Self-edge detected in user_similarities for user_id={uid_int}."
                            )
                        cp.write_row(
                            (
                                version_id,
                                uid_int,
                                nbr_int,
                                _require_finite_float(sim, "similarity_score"),
                                _require_non_negative_int(co_cnt, "co_rating_count"),
                                _require_smallint_rank(rank),
                            )
                        )

        return self.publish_model_artifacts(
            conn=conn,
            model_type="user_knn",
            version_tag=tag,
            hyperparams=model.get_hyperparams(),
            dataset_snapshot=dataset_snapshot,
            duration_ms=duration_ms,
            write_fn=_write,
        )

    def publish_item_knn(
        self,
        conn: Any,
        model: ItemKnnAdjustedCosineRecommender,
        *,
        dataset_snapshot: dict[str, Any],
        duration_ms: int,
        version_tag: str | None = None,
    ) -> int:
        """Publish `item_knn` Top-K Adjusted Cosine neighbors into `item_similarities`."""
        _require_fitted_model(model)
        tag = version_tag or generate_version_tag("item_knn")

        def _write(cur: Any, version_id: int) -> None:
            with cur.copy(_COPY_ITEM_SIMILARITIES_SQL) as cp:
                for mid, neighbors in sorted(model.item_neighbors.items()):
                    mid_int = int(mid)
                    for rank, (nbr_mid, sim, co_cnt) in enumerate(neighbors, start=1):
                        nbr_int = int(nbr_mid)
                        if mid_int == nbr_int:
                            raise ValueError(
                                f"Self-edge detected in item_similarities for movie_id={mid_int}."
                            )
                        cp.write_row(
                            (
                                version_id,
                                mid_int,
                                nbr_int,
                                _require_finite_float(sim, "similarity_score"),
                                _require_non_negative_int(co_cnt, "co_rating_count"),
                                None,
                                _require_smallint_rank(rank),
                            )
                        )

        return self.publish_model_artifacts(
            conn=conn,
            model_type="item_knn",
            version_tag=tag,
            hyperparams=model.get_hyperparams(),
            dataset_snapshot=dataset_snapshot,
            duration_ms=duration_ms,
            write_fn=_write,
        )

    def publish_slope_one(
        self,
        conn: Any,
        model: WeightedSlopeOneRecommender,
        *,
        dataset_snapshot: dict[str, Any],
        duration_ms: int,
        version_tag: str | None = None,
    ) -> int:
        """Publish `slope_one` pairwise deviations into `item_similarities` (`similarity_score=0.0`)."""
        _require_fitted_model(model)
        tag = version_tag or generate_version_tag("slope_one")

        def _write(cur: Any, version_id: int) -> None:
            with cur.copy(_COPY_ITEM_SIMILARITIES_SQL) as cp:
                for mid, devs in sorted(model.pair_devs.items()):
                    mid_int = int(mid)
                    for rank, (nbr_mid, dev_ji, c_ji) in enumerate(devs, start=1):
                        nbr_int = int(nbr_mid)
                        if mid_int == nbr_int:
                            raise ValueError(
                                f"Self-edge detected in item_similarities (slope_one) for movie_id={mid_int}."
                            )
                        cp.write_row(
                            (
                                version_id,
                                mid_int,
                                nbr_int,
                                0.0,
                                _require_non_negative_int(c_ji, "co_rating_count"),
                                _require_finite_float(dev_ji, "slope_one_dev"),
                                _require_smallint_rank(rank),
                            )
                        )

        return self.publish_model_artifacts(
            conn=conn,
            model_type="slope_one",
            version_tag=tag,
            hyperparams=model.get_hyperparams(),
            dataset_snapshot=dataset_snapshot,
            duration_ms=duration_ms,
            write_fn=_write,
        )

    def publish_tfidf_cb(
        self,
        conn: Any,
        model: TfidfContentRecommender,
        *,
        dataset_snapshot: dict[str, Any],
        duration_ms: int,
        version_tag: str | None = None,
    ) -> int:
        """Publish `tfidf_cb` Top-40 movie terms and sync `movies.tfidf_norm`."""
        _require_fitted_model(model)
        tag = version_tag or generate_version_tag("tfidf_cb")

        def _write(cur: Any, version_id: int) -> None:
            with cur.copy(_COPY_TFIDF_TERMS_SQL) as cp:
                for mid, terms in sorted(model.movie_terms.items()):
                    mid_int = int(mid)
                    for term, weight, source_field in terms:
                        term_str = str(term)
                        if not term_str:
                            raise ValueError(
                                f"Empty term detected in movie_tfidf_terms for movie_id={mid_int}."
                            )
                        sf_str = str(source_field)
                        if sf_str not in VALID_TFIDF_SOURCE_FIELDS:
                            raise ValueError(
                                f"Invalid source_field {sf_str!r}; expected one of {sorted(VALID_TFIDF_SOURCE_FIELDS)}."
                            )
                        cp.write_row(
                            (
                                version_id,
                                mid_int,
                                term_str,
                                _require_finite_float(weight, "tfidf_weight"),
                                sf_str,
                            )
                        )

            movie_ids = sorted(model.movie_tfidf_norms.keys())
            if movie_ids:
                mids_param = [int(mid) for mid in movie_ids]
                norms_param = [
                    _require_finite_float(model.movie_tfidf_norms[mid], f"tfidf_norm[{mid}]")
                    for mid in movie_ids
                ]
                cur.execute(_UPDATE_MOVIES_TFIDF_NORM_SQL, (mids_param, norms_param))

        return self.publish_model_artifacts(
            conn=conn,
            model_type="tfidf_cb",
            version_tag=tag,
            hyperparams=model.get_hyperparams(),
            dataset_snapshot=dataset_snapshot,
            duration_ms=duration_ms,
            write_fn=_write,
        )

    def publish_model(
        self,
        conn: Any,
        model: BaseRecommender,
        *,
        dataset_snapshot: dict[str, Any],
        duration_ms: int,
        bayesian_m: float = 10.0,
        version_tag: str | None = None,
    ) -> int:
        """Dispatch a fitted recommender instance to the corresponding Domain B publisher."""
        if isinstance(model, BaselineBiasRecommender):
            return self.publish_baseline_bias(
                conn,
                model,
                dataset_snapshot=dataset_snapshot,
                duration_ms=duration_ms,
                version_tag=version_tag,
            )
        if isinstance(model, UserKnnPearsonRecommender):
            return self.publish_user_knn(
                conn,
                model,
                dataset_snapshot=dataset_snapshot,
                duration_ms=duration_ms,
                version_tag=version_tag,
            )
        if isinstance(model, ItemKnnAdjustedCosineRecommender):
            return self.publish_item_knn(
                conn,
                model,
                dataset_snapshot=dataset_snapshot,
                duration_ms=duration_ms,
                version_tag=version_tag,
            )
        if isinstance(model, FunkSvdBiasRecommender):
            return self.publish_funk_svd(
                conn,
                model,
                dataset_snapshot=dataset_snapshot,
                duration_ms=duration_ms,
                bayesian_m=bayesian_m,
                version_tag=version_tag,
            )
        if isinstance(model, WeightedSlopeOneRecommender):
            return self.publish_slope_one(
                conn,
                model,
                dataset_snapshot=dataset_snapshot,
                duration_ms=duration_ms,
                version_tag=version_tag,
            )
        if isinstance(model, TfidfContentRecommender):
            return self.publish_tfidf_cb(
                conn,
                model,
                dataset_snapshot=dataset_snapshot,
                duration_ms=duration_ms,
                version_tag=version_tag,
            )
        raise TypeError(
            f"Unsupported recommender class for Domain B publishing: {model.__class__.__name__}"
        )


__all__ = [
    "ArtifactWriter",
    "MODEL_TYPES",
    "VALID_TFIDF_SOURCE_FIELDS",
    "execute_blue_green_swap",
    "generate_version_tag",
]

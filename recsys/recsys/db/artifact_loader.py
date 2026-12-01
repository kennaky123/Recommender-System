"""Read-only Domain B active artifact loader mirroring Node.js ModelArtifactRepository."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

import numpy as np

from recsys.db.artifact_writer import MODEL_TYPES


class MissingActiveModelsError(RuntimeError):
    """Raised when Domain B lacks one or more active model_versions rows."""


@dataclass(frozen=True)
class GlobalStatsArtifact:
    """Global mean, rating count, and Bayesian prior constant from `global_model_stats`."""

    global_mean: float
    total_ratings: int
    bayesian_m: float


@dataclass(frozen=True)
class BiasFactorArtifact:
    """Per-user or per-item mean, bias, rating count, and optional float32 latent factors."""

    mean: float
    bias: float
    rating_count: int
    latent_factors: np.ndarray | None


@dataclass(frozen=True)
class SimilarityNeighbor:
    """Precomputed kNN neighbor entry from `item_similarities` or `user_similarities`."""

    neighbor_id: int
    similarity_score: float
    co_rating_count: int
    rank_order: int


@dataclass(frozen=True)
class SlopeOneNeighbor:
    """Precomputed pairwise deviation entry from `item_similarities` (`slope_one`)."""

    neighbor_movie_id: int
    dev: float
    co_rating_count: int
    rank_order: int


@dataclass(frozen=True)
class ActiveArtifactBundle:
    """Immutable snapshot of all currently active Domain B model artifacts."""

    active_versions: dict[str, str]
    active_version_ids: dict[str, int]
    global_stats: GlobalStatsArtifact | None
    svd_global_stats: GlobalStatsArtifact | None
    baseline_user_biases: dict[int, BiasFactorArtifact]
    baseline_item_biases: dict[int, BiasFactorArtifact]
    user_factors: dict[int, BiasFactorArtifact]
    item_factors: dict[int, BiasFactorArtifact]
    item_similarities: dict[int, list[SimilarityNeighbor]]
    slope_one_devs: dict[int, list[SlopeOneNeighbor]]
    user_similarities: dict[int, list[SimilarityNeighbor]]
    tfidf_terms: dict[int, dict[str, float]]


_ACTIVE_VERSIONS_SQL = """
SELECT id, model_type, version_tag
FROM model_versions
WHERE is_active = TRUE
""".strip()

_GLOBAL_STATS_SQL = """
SELECT model_version_id, global_mean, total_ratings, bayesian_m
FROM global_model_stats
WHERE model_version_id = ANY(%s)
""".strip()

_USER_FACTORS_SQL = """
SELECT model_version_id, user_id, user_mean, user_bias, latent_factors, rating_count
FROM user_biases_and_factors
WHERE model_version_id = ANY(%s)
""".strip()

_ITEM_FACTORS_SQL = """
SELECT model_version_id, movie_id, item_mean, item_bias, latent_factors, rating_count
FROM item_biases_and_factors
WHERE model_version_id = ANY(%s)
""".strip()

_ITEM_SIMILARITIES_SQL = """
SELECT model_version_id, movie_id, neighbor_movie_id, similarity_score, co_rating_count, slope_one_dev, rank_order
FROM item_similarities
WHERE model_version_id = ANY(%s)
ORDER BY rank_order ASC
""".strip()

_USER_SIMILARITIES_SQL = """
SELECT model_version_id, user_id, neighbor_user_id, similarity_score, co_rating_count, rank_order
FROM user_similarities
WHERE model_version_id = ANY(%s)
ORDER BY rank_order ASC
""".strip()

_TFIDF_TERMS_SQL = """
SELECT model_version_id, movie_id, term, tfidf_weight
FROM movie_tfidf_terms
WHERE model_version_id = ANY(%s)
""".strip()


def _to_float32_factors(raw: Any) -> np.ndarray | None:
    if raw is None:
        return None
    arr = np.asarray(raw, dtype=np.float32)
    if arr.ndim != 1 or arr.size == 0 or not np.all(np.isfinite(arr)):
        return None
    return arr


def _fetch_rows(conn: Any, sql: str, params: tuple[Any, ...] | None = None) -> list[tuple[Any, ...]]:
    with conn.cursor() as cur:
        cur.execute(sql, params)
        return list(cur.fetchall())


def load_active_artifacts(
    conn: Any,
    *,
    require_all_models: bool = True,
) -> ActiveArtifactBundle:
    """Load active Domain B artifacts, isolating shared-table models by `model_version_id`."""
    version_rows = _fetch_rows(conn, _ACTIVE_VERSIONS_SQL)

    active_versions: dict[str, str] = {}
    active_version_ids: dict[str, int] = {}
    version_type_by_id: dict[int, str] = {}

    valid_types = set(MODEL_TYPES)
    for row in version_rows:
        version_id = int(row[0])
        model_type = str(row[1])
        version_tag = str(row[2])
        if model_type not in valid_types or version_id <= 0:
            continue
        active_versions[model_type] = version_tag
        active_version_ids[model_type] = version_id
        version_type_by_id[version_id] = model_type

    missing = [mt for mt in MODEL_TYPES if mt not in active_versions]
    if require_all_models and missing:
        raise MissingActiveModelsError(
            "Missing active Domain B model_versions for: "
            f"{', '.join(missing)}. Run `python -m recsys.train --models all --seed 42` first."
        )

    stats_ids = [
        vid
        for mt in ("baseline_bias", "funk_svd")
        if (vid := active_version_ids.get(mt)) is not None
    ]
    item_sim_ids = [
        vid
        for mt in ("item_knn", "slope_one")
        if (vid := active_version_ids.get(mt)) is not None
    ]
    user_knn_ids = (
        [active_version_ids["user_knn"]] if "user_knn" in active_version_ids else []
    )
    tfidf_ids = (
        [active_version_ids["tfidf_cb"]] if "tfidf_cb" in active_version_ids else []
    )

    global_stats_rows = (
        _fetch_rows(conn, _GLOBAL_STATS_SQL, (stats_ids,)) if stats_ids else []
    )
    user_factor_rows = (
        _fetch_rows(conn, _USER_FACTORS_SQL, (stats_ids,)) if stats_ids else []
    )
    item_factor_rows = (
        _fetch_rows(conn, _ITEM_FACTORS_SQL, (stats_ids,)) if stats_ids else []
    )
    item_sim_rows = (
        _fetch_rows(conn, _ITEM_SIMILARITIES_SQL, (item_sim_ids,))
        if item_sim_ids
        else []
    )
    user_sim_rows = (
        _fetch_rows(conn, _USER_SIMILARITIES_SQL, (user_knn_ids,))
        if user_knn_ids
        else []
    )
    tfidf_rows = (
        _fetch_rows(conn, _TFIDF_TERMS_SQL, (tfidf_ids,)) if tfidf_ids else []
    )

    baseline_stats: GlobalStatsArtifact | None = None
    svd_global_stats: GlobalStatsArtifact | None = None
    for row in global_stats_rows:
        mtype = version_type_by_id.get(int(row[0]))
        if mtype not in ("baseline_bias", "funk_svd"):
            continue
        g_mean = float(row[1])
        if not math.isfinite(g_mean):
            continue
        record = GlobalStatsArtifact(
            global_mean=g_mean,
            total_ratings=max(0, int(row[2])),
            bayesian_m=float(row[3]),
        )
        if mtype == "baseline_bias":
            baseline_stats = record
        else:
            svd_global_stats = record

    global_stats = baseline_stats if baseline_stats is not None else svd_global_stats

    baseline_user_biases: dict[int, BiasFactorArtifact] = {}
    user_factors: dict[int, BiasFactorArtifact] = {}
    for row in user_factor_rows:
        mtype = version_type_by_id.get(int(row[0]))
        if mtype not in ("baseline_bias", "funk_svd"):
            continue
        uid = int(row[1])
        if uid <= 0:
            continue
        mean_val = float(row[2])
        bias_val = float(row[3])
        rcount = max(0, int(row[5]))
        if mtype == "baseline_bias":
            baseline_user_biases[uid] = BiasFactorArtifact(
                mean=mean_val,
                bias=bias_val,
                rating_count=rcount,
                latent_factors=None,
            )
        else:
            user_factors[uid] = BiasFactorArtifact(
                mean=mean_val,
                bias=bias_val,
                rating_count=rcount,
                latent_factors=_to_float32_factors(row[4]),
            )

    baseline_item_biases: dict[int, BiasFactorArtifact] = {}
    item_factors: dict[int, BiasFactorArtifact] = {}
    for row in item_factor_rows:
        mtype = version_type_by_id.get(int(row[0]))
        if mtype not in ("baseline_bias", "funk_svd"):
            continue
        mid = int(row[1])
        if mid <= 0:
            continue
        mean_val = float(row[2])
        bias_val = float(row[3])
        rcount = max(0, int(row[5]))
        if mtype == "baseline_bias":
            baseline_item_biases[mid] = BiasFactorArtifact(
                mean=mean_val,
                bias=bias_val,
                rating_count=rcount,
                latent_factors=None,
            )
        else:
            item_factors[mid] = BiasFactorArtifact(
                mean=mean_val,
                bias=bias_val,
                rating_count=rcount,
                latent_factors=_to_float32_factors(row[4]),
            )

    item_similarities: dict[int, list[SimilarityNeighbor]] = {}
    slope_one_devs: dict[int, list[SlopeOneNeighbor]] = {}
    for row in item_sim_rows:
        mtype = version_type_by_id.get(int(row[0]))
        if mtype not in ("item_knn", "slope_one"):
            continue
        mid = int(row[1])
        n_mid = int(row[2])
        if mid <= 0 or n_mid <= 0:
            continue
        co_count = max(0, int(row[4]))
        rank_order = int(row[6])
        if mtype == "item_knn":
            sim_score = float(row[3])
            if not math.isfinite(sim_score):
                continue
            item_similarities.setdefault(mid, []).append(
                SimilarityNeighbor(
                    neighbor_id=n_mid,
                    similarity_score=sim_score,
                    co_rating_count=co_count,
                    rank_order=rank_order,
                )
            )
        else:
            if row[5] is None:
                continue
            dev = float(row[5])
            if not math.isfinite(dev):
                continue
            slope_one_devs.setdefault(mid, []).append(
                SlopeOneNeighbor(
                    neighbor_movie_id=n_mid,
                    dev=dev,
                    co_rating_count=co_count,
                    rank_order=rank_order,
                )
            )

    for nbrs in item_similarities.values():
        nbrs.sort(key=lambda entry: entry.rank_order)
    for devs in slope_one_devs.values():
        devs.sort(key=lambda entry: entry.rank_order)

    user_similarities: dict[int, list[SimilarityNeighbor]] = {}
    for row in user_sim_rows:
        mtype = version_type_by_id.get(int(row[0]))
        if mtype != "user_knn":
            continue
        uid = int(row[1])
        n_uid = int(row[2])
        sim_score = float(row[3])
        if uid <= 0 or n_uid <= 0 or not math.isfinite(sim_score):
            continue
        user_similarities.setdefault(uid, []).append(
            SimilarityNeighbor(
                neighbor_id=n_uid,
                similarity_score=sim_score,
                co_rating_count=max(0, int(row[4])),
                rank_order=int(row[5]),
            )
        )

    for nbrs in user_similarities.values():
        nbrs.sort(key=lambda entry: entry.rank_order)

    tfidf_terms: dict[int, dict[str, float]] = {}
    for row in tfidf_rows:
        mtype = version_type_by_id.get(int(row[0]))
        if mtype != "tfidf_cb":
            continue
        mid = int(row[1])
        term = str(row[2]) if row[2] is not None else ""
        weight = float(row[3])
        if mid <= 0 or not term or not math.isfinite(weight):
            continue
        tfidf_terms.setdefault(mid, {})[term] = weight

    return ActiveArtifactBundle(
        active_versions=active_versions,
        active_version_ids=active_version_ids,
        global_stats=global_stats,
        svd_global_stats=svd_global_stats,
        baseline_user_biases=baseline_user_biases,
        baseline_item_biases=baseline_item_biases,
        user_factors=user_factors,
        item_factors=item_factors,
        item_similarities=item_similarities,
        slope_one_devs=slope_one_devs,
        user_similarities=user_similarities,
        tfidf_terms=tfidf_terms,
    )


__all__ = [
    "ActiveArtifactBundle",
    "BiasFactorArtifact",
    "GlobalStatsArtifact",
    "MissingActiveModelsError",
    "SimilarityNeighbor",
    "SlopeOneNeighbor",
    "load_active_artifacts",
]

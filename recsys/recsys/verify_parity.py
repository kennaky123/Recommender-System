"""Python Domain B artifact-based parity scorer, sampler, Node.js bridge, and latency benchmark."""

from __future__ import annotations

import argparse
import http.client
import json
import logging
import math
import os
import re
import subprocess
import time
import urllib.error
import urllib.request
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from tabulate import tabulate

from recsys.cli import configure_cli_logging
from recsys.config import REPO_ROOT, load_config
from recsys.db.artifact_loader import ActiveArtifactBundle, load_active_artifacts
from recsys.db.artifact_writer import MODEL_TYPES
from recsys.db.connection import db_connection, redact_database_url
from recsys.db.loader import DatasetBundle, filter_real_records, load_dataset_from_db
from recsys.models.base import RATING_MAX, RATING_MIN, clip_rating, normalize_rating_score
from recsys.models.tfidf_cb import tokenize_text

logger = logging.getLogger("recsys.verify_parity")

_DB_URL_IN_TEXT_RE = re.compile(r"postgres(?:ql)?://[^\s'\"<>]+", re.IGNORECASE)

PARITY_COMPONENTS: tuple[str, ...] = (
    "baseline_bias",
    "bayesian_prior",
    "funk_svd",
    "item_knn",
    "user_knn",
    "slope_one",
    "tfidf_cb",
    "context_aware",
    "hybrid",
)

COLD_START_THRESHOLD = 8
COLD_WEIGHTS = {"tfidf": 0.65, "bayesian": 0.25, "context": 0.10}
WARM_WEIGHTS = {
    "funk_svd": 0.35,
    "item_knn": 0.25,
    "user_knn": 0.15,
    "tfidf": 0.15,
    "context": 0.10,
}


def resolve_time_bucket(client_hour: int) -> str:
    """Map client hour [0..23] to timeBucket matching TypeScript `resolveTimeBucket()`."""
    hour = ((int(math.floor(client_hour)) % 24) + 24) % 24
    if 5 <= hour <= 11:
        return "morning"
    if 12 <= hour <= 17:
        return "afternoon"
    if 18 <= hour <= 21:
        return "evening"
    return "late_night"


@dataclass(frozen=True)
class ParityContext:
    """Deterministic request context pinned across Python and Node.js parity scoring."""

    client_hour: int = 20
    device: str = "CABIN DISPLAY 8K"
    mood: str = "all"

    @property
    def time_bucket(self) -> str:
        return resolve_time_bucket(self.client_hour)


@dataclass(frozen=True)
class PythonScoreRow:
    """Scored component breakdown for one `(user_id, movie_id)` pair from Domain B artifacts."""

    user_id: int
    movie_id: int
    tier: str
    user_ratings_count: int
    scores: dict[str, float]
    raw_ratings: dict[str, float]


@dataclass(frozen=True)
class _MovieMeta:
    movie_id: int
    title: str
    runtime_minutes: int
    resolution: str
    genres: tuple[str, ...]
    tags: tuple[str, ...]
    moods: tuple[str, ...]
    synopsis: str


@dataclass(frozen=True)
class _UserMeta:
    user_id: int
    preferred_genres: tuple[str, ...]
    preferred_moods: tuple[str, ...]


@dataclass(frozen=True)
class _WatchRecord:
    movie_id: int
    progress_percent: float
    completed: bool


def _coerce_str_tuple(val: Any) -> tuple[str, ...]:
    if val is None or (isinstance(val, float) and math.isnan(val)):
        return ()
    if isinstance(val, str):
        return (val,) if val else ()
    return tuple(str(x) for x in val if x is not None)


def _coerce_runtime_minutes(val: Any) -> int:
    if val is None or (isinstance(val, float) and math.isnan(val)):
        return 110
    try:
        parsed = int(float(val))
        return parsed if parsed > 0 else 110
    except (TypeError, ValueError):
        return 110


def _coerce_resolution(val: Any) -> str:
    if val is None or (isinstance(val, float) and math.isnan(val)):
        return "8K"
    text = str(val).strip()
    return text if text else "8K"


def _l2_normalize(vec: dict[str, float]) -> dict[str, float]:
    norm_sq = sum(w * w for w in vec.values())
    norm = math.sqrt(norm_sq)
    if norm <= 1e-12:
        return {}
    return {term: w / norm for term, w in vec.items() if abs(w) > 0.0}


def _cosine_similarity(a: dict[str, float], b: dict[str, float]) -> float:
    norm_a = sum(v * v for v in a.values())
    norm_b = sum(v * v for v in b.values())
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    smaller, larger = (a, b) if len(a) <= len(b) else (b, a)
    dot = 0.0
    for key, val_a in smaller.items():
        val_b = larger.get(key)
        if val_b is not None:
            dot += val_a * val_b
    return dot / (math.sqrt(norm_a) * math.sqrt(norm_b))


def _build_idf_map(tfidf_terms: dict[int, dict[str, float]]) -> dict[str, float]:
    n_movies = len(tfidf_terms)
    if n_movies == 0:
        return {}
    doc_freq: Counter[str] = Counter()
    for movie_terms in tfidf_terms.values():
        for term in movie_terms.keys():
            doc_freq[term] += 1
    if n_movies == 1:
        return {term: 1.0 for term in doc_freq.keys()}
    return {
        term: (0.0 if df >= n_movies else math.log((n_movies + 1.0) / (1.0 + df)))
        for term, df in doc_freq.items()
    }


def _count_tokens(values: Sequence[str]) -> Counter[str]:
    counts: Counter[str] = Counter()
    for val in values:
        counts.update(tokenize_text(val))
    return counts


def _build_runtime_movie_vector(
    movie: _MovieMeta,
    idf_map: dict[str, float],
) -> dict[str, float]:
    c_genre = _count_tokens(movie.genres)
    c_tag = _count_tokens(movie.tags)
    c_title = _count_tokens((movie.title,))
    c_synopsis = _count_tokens((movie.synopsis,))
    all_terms = set(c_genre) | set(c_tag) | set(c_title) | set(c_synopsis)

    raw: dict[str, float] = {}
    for term in all_terms:
        tf_weighted = (
            c_genre.get(term, 0) * 2.5
            + c_tag.get(term, 0) * 2.0
            + c_title.get(term, 0) * 2.0
            + c_synopsis.get(term, 0) * 1.0
        )
        if tf_weighted <= 0.0:
            continue
        idf = idf_map.get(term, 1.0)
        if idf <= 0.0:
            continue
        raw[term] = (1.0 + math.log(tf_weighted)) * idf

    full_norm = _l2_normalize(raw)
    if len(full_norm) <= 40:
        return full_norm

    top40 = sorted(full_norm.items(), key=lambda kv: (-kv[1], kv[0]))[:40]
    return _l2_normalize(dict(top40))


def _prepare_scoring_state(
    artifacts: ActiveArtifactBundle,
    dataset: DatasetBundle,
    caches: dict[str, Any],
) -> dict[str, Any]:
    if "_prepared" in caches:
        return caches

    _, real_ratings = filter_real_records(dataset.users_df, dataset.ratings_df)

    movies_by_id: dict[int, _MovieMeta] = {}
    if not dataset.movies_df.empty:
        for row in dataset.movies_df.itertuples(index=False):
            mid = int(getattr(row, "id"))
            title_raw = getattr(row, "title", "")
            synopsis_raw = getattr(row, "synopsis", "")
            movies_by_id[mid] = _MovieMeta(
                movie_id=mid,
                title="" if title_raw is None or (isinstance(title_raw, float) and math.isnan(title_raw)) else str(title_raw),
                runtime_minutes=_coerce_runtime_minutes(getattr(row, "runtime_minutes", 110)),
                resolution=_coerce_resolution(getattr(row, "resolution", "8K")),
                genres=_coerce_str_tuple(getattr(row, "genres", ())),
                tags=_coerce_str_tuple(getattr(row, "tags", ())),
                moods=_coerce_str_tuple(getattr(row, "moods", ())),
                synopsis="" if synopsis_raw is None or (isinstance(synopsis_raw, float) and math.isnan(synopsis_raw)) else str(synopsis_raw),
            )

    users_by_id: dict[int, _UserMeta] = {}
    if not dataset.users_df.empty:
        for row in dataset.users_df.itertuples(index=False):
            uid = int(getattr(row, "id"))
            users_by_id[uid] = _UserMeta(
                user_id=uid,
                preferred_genres=_coerce_str_tuple(getattr(row, "preferred_genres", ())),
                preferred_moods=_coerce_str_tuple(getattr(row, "preferred_moods", ())),
            )

    user_ratings_map: dict[int, dict[int, float]] = {}
    movie_ratings_map: dict[int, dict[int, float]] = {}
    user_sums: dict[int, float] = {}
    user_counts: dict[int, int] = {}
    total_sum = 0.0
    total_count = 0

    if not real_ratings.empty:
        for row in real_ratings.itertuples(index=False):
            uid = int(getattr(row, "user_id"))
            mid = int(getattr(row, "movie_id"))
            r = float(getattr(row, "rating"))
            user_ratings_map.setdefault(uid, {})[mid] = r
            movie_ratings_map.setdefault(mid, {})[uid] = r
            user_sums[uid] = user_sums.get(uid, 0.0) + r
            user_counts[uid] = user_counts.get(uid, 0) + 1
            total_sum += r
            total_count += 1

    user_means = {
        uid: user_sums[uid] / user_counts[uid] for uid in user_sums if user_counts[uid] > 0
    }
    global_mean_ratings = total_sum / total_count if total_count > 0 else 3.5

    watch_history_by_user: dict[int, list[_WatchRecord]] = {}
    if not dataset.watch_history_df.empty:
        for row in dataset.watch_history_df.itertuples(index=False):
            uid = int(getattr(row, "user_id"))
            mid = int(getattr(row, "movie_id"))
            prog_raw = getattr(row, "progress_percent", 0.0)
            prog = float(prog_raw) if prog_raw is not None and not (isinstance(prog_raw, float) and math.isnan(prog_raw)) else 0.0
            comp = bool(getattr(row, "completed", False))
            watch_history_by_user.setdefault(uid, []).append(
                _WatchRecord(movie_id=mid, progress_percent=prog, completed=comp)
            )

    watchlist_by_user: dict[int, list[int]] = {}
    if not dataset.watchlist_df.empty:
        for row in dataset.watchlist_df.itertuples(index=False):
            uid = int(getattr(row, "user_id"))
            mid = int(getattr(row, "movie_id"))
            watchlist_by_user.setdefault(uid, []).append(mid)

    caches["_prepared"] = True
    caches["movies_by_id"] = movies_by_id
    caches["users_by_id"] = users_by_id
    caches["user_ratings_map"] = user_ratings_map
    caches["movie_ratings_map"] = movie_ratings_map
    caches["user_means"] = user_means
    caches["global_mean_ratings"] = global_mean_ratings
    caches["watch_history_by_user"] = watch_history_by_user
    caches["watchlist_by_user"] = watchlist_by_user
    caches["idf_map"] = _build_idf_map(artifacts.tfidf_terms)
    caches["runtime_movie_vectors"] = {}
    caches["svd_folded_users"] = {}
    caches["tfidf_user_profiles"] = {}
    return caches


def _get_movie_vector(
    movie_id: int,
    artifacts: ActiveArtifactBundle,
    state: dict[str, Any],
) -> dict[str, float]:
    if len(artifacts.tfidf_terms) > 0:
        precomputed = artifacts.tfidf_terms.get(movie_id)
        if precomputed:
            return precomputed
    cached = state["runtime_movie_vectors"].get(movie_id)
    if cached is not None:
        return cached
    movie = state["movies_by_id"].get(movie_id)
    if movie is None:
        return {}
    vec = _build_runtime_movie_vector(movie, state["idf_map"])
    state["runtime_movie_vectors"][movie_id] = vec
    return vec


def _resolve_tfidf_user_profile(
    user_id: int,
    user_ratings: dict[int, float],
    artifacts: ActiveArtifactBundle,
    state: dict[str, Any],
) -> dict[str, float]:
    cached = state["tfidf_user_profiles"].get(user_id)
    if cached is not None:
        return cached

    raw_profile: dict[str, float] = {}

    def add_scaled(vec: dict[str, float], scale: float) -> None:
        if abs(scale) <= 1e-12:
            return
        for term, w in vec.items():
            raw_profile[term] = raw_profile.get(term, 0.0) + scale * w

    for mid, rating in user_ratings.items():
        weight = rating - 3.0
        if abs(weight) <= 1e-12:
            continue
        vec = _get_movie_vector(mid, artifacts, state)
        if vec:
            add_scaled(vec, weight)

    for rec in state["watch_history_by_user"].get(user_id, ()):
        if rec.completed or (math.isfinite(rec.progress_percent) and rec.progress_percent >= 50.0):
            vec = _get_movie_vector(rec.movie_id, artifacts, state)
            if vec:
                add_scaled(vec, 1.2)

    for mid in state["watchlist_by_user"].get(user_id, ()):
        vec = _get_movie_vector(mid, artifacts, state)
        if vec:
            add_scaled(vec, 1.0)

    if len(user_ratings) < 5:
        user_meta: _UserMeta | None = state["users_by_id"].get(user_id)
        if user_meta is not None:
            tokens: list[str] = []
            for genre in user_meta.preferred_genres:
                tokens.extend(tokenize_text(genre))
            for mood in user_meta.preferred_moods:
                tokens.extend(tokenize_text(mood))
            idf_map: dict[str, float] = state["idf_map"]
            for term in tokens:
                idf = idf_map.get(term, 1.0)
                if idf > 0.0:
                    raw_profile[term] = raw_profile.get(term, 0.0) + 1.5 * idf

    normalized = _l2_normalize(raw_profile)
    state["tfidf_user_profiles"][user_id] = normalized
    return normalized


def _resolve_svd_user_state(
    user_id: int,
    mu: float,
    user_ratings: dict[int, float],
    artifacts: ActiveArtifactBundle,
    state: dict[str, Any],
) -> tuple[float, np.ndarray]:
    cached = state["svd_folded_users"].get(user_id)
    if cached is not None:
        return cached

    stored = artifacts.user_factors.get(user_id)
    if (
        stored is not None
        and stored.latent_factors is not None
        and stored.rating_count == len(user_ratings)
    ):
        result = (float(stored.bias), stored.latent_factors)
        state["svd_folded_users"][user_id] = result
        return result

    rated_with_factors: list[tuple[int, float]] = []
    for mid, rating in user_ratings.items():
        item = artifacts.item_factors.get(mid)
        if item is not None and item.latent_factors is not None and item.latent_factors.size > 0:
            rated_with_factors.append((mid, float(rating)))

    if not rated_with_factors:
        fallback = (
            float(stored.bias) if stored is not None else 0.0,
            stored.latent_factors
            if stored is not None and stored.latent_factors is not None
            else np.zeros(0, dtype=np.float32),
        )
        state["svd_folded_users"][user_id] = fallback
        return fallback

    rated_with_factors.sort(key=lambda pair: pair[0])

    first_factors = artifacts.item_factors[rated_with_factors[0][0]].latent_factors
    assert first_factors is not None
    k = (
        int(stored.latent_factors.size)
        if stored is not None and stored.latent_factors is not None
        else int(first_factors.size)
    )
    bu = float(stored.bias) if stored is not None else 0.0
    pu = (
        np.array(stored.latent_factors, dtype=np.float64)
        if stored is not None and stored.latent_factors is not None
        else np.zeros(k, dtype=np.float64)
    )

    lr = 0.005
    reg = 0.02
    for _ in range(5):
        for mid, rating in rated_with_factors:
            item = artifacts.item_factors[mid]
            qi = item.latent_factors
            assert qi is not None
            length = min(k, int(qi.size))
            qi_f64 = qi[:length].astype(np.float64)
            dot = float(np.dot(pu[:length], qi_f64))
            err = rating - (mu + bu + item.bias + dot)
            if not math.isfinite(err):
                continue
            bu += lr * (err - reg * bu)
            pu[:length] += lr * (err * qi_f64 - reg * pu[:length])

    folded = (bu, pu.astype(np.float32))
    state["svd_folded_users"][user_id] = folded
    return folded


def score_pair_from_artifacts(
    user_id: int,
    movie_id: int,
    *,
    artifacts: ActiveArtifactBundle,
    dataset: DatasetBundle,
    context: ParityContext,
    caches: dict[str, Any] | None = None,
) -> PythonScoreRow:
    """Score all 9 normalized parity components for `(user_id, movie_id)` from Domain B artifacts."""
    state = _prepare_scoring_state(artifacts, dataset, caches if caches is not None else {})

    movie: _MovieMeta | None = state["movies_by_id"].get(movie_id)
    if movie is None:
        raise KeyError(f"Movie {movie_id} not found in DatasetBundle.movies_df")

    user_ratings: dict[int, float] = state["user_ratings_map"].get(user_id, {})
    global_mean_fallback: float = state["global_mean_ratings"]
    baseline_mu = (
        artifacts.global_stats.global_mean
        if artifacts.global_stats is not None
        else global_mean_fallback
    )

    def predict_baseline_raw(uid: int, mid: int) -> float:
        bu_entry = artifacts.baseline_user_biases.get(uid)
        bi_entry = artifacts.baseline_item_biases.get(mid)
        bu = bu_entry.bias if bu_entry is not None else 0.0
        bi = bi_entry.bias if bi_entry is not None else 0.0
        return baseline_mu + bu + bi

    # 1. baseline_bias
    raw_baseline = clip_rating(predict_baseline_raw(user_id, movie_id))
    score_baseline = normalize_rating_score(raw_baseline)

    # 2. bayesian_prior
    if artifacts.global_stats is not None:
        mu_prior = artifacts.global_stats.global_mean
        m_prior = artifacts.global_stats.bayesian_m
        item_entry = artifacts.baseline_item_biases.get(movie_id)
        v_count = item_entry.rating_count if item_entry is not None else 0
        item_mean = item_entry.mean if item_entry is not None else mu_prior
        denom = v_count + m_prior
        raw_prior_unclipped = (
            (v_count * item_mean + m_prior * mu_prior) / denom
            if denom > 0.0
            else mu_prior
        )
    else:
        raw_prior_unclipped = global_mean_fallback
    raw_bayesian = clip_rating(raw_prior_unclipped)
    score_bayesian = normalize_rating_score(raw_bayesian)

    # 3. funk_svd
    if len(artifacts.item_factors) == 0:
        raw_svd = raw_baseline
        score_svd = score_baseline
    else:
        svd_mu = (
            artifacts.svd_global_stats.global_mean
            if artifacts.svd_global_stats is not None
            else baseline_mu
        )
        bu_svd, pu_svd = _resolve_svd_user_state(
            user_id, svd_mu, user_ratings, artifacts, state
        )
        item_svd = artifacts.item_factors.get(movie_id)
        dot_val = 0.0
        if (
            item_svd is not None
            and item_svd.latent_factors is not None
            and pu_svd.size > 0
            and item_svd.latent_factors.size > 0
        ):
            length = min(int(pu_svd.size), int(item_svd.latent_factors.size))
            dot_val = float(
                np.dot(
                    pu_svd[:length].astype(np.float64),
                    item_svd.latent_factors[:length].astype(np.float64),
                )
            )
        raw_svd = clip_rating(
            svd_mu + bu_svd + (item_svd.bias if item_svd is not None else 0.0) + dot_val
        )
        score_svd = normalize_rating_score(raw_svd)

    # 4. item_knn
    item_neighbors = artifacts.item_similarities.get(movie_id)
    if not item_neighbors or not user_ratings:
        raw_iknn = raw_baseline
    else:
        b_ui = predict_baseline_raw(user_id, movie_id)
        numer = 0.0
        denom = 0.0
        for nbr in item_neighbors:
            r_uj = user_ratings.get(nbr.neighbor_id)
            if r_uj is None:
                continue
            b_uj = predict_baseline_raw(user_id, nbr.neighbor_id)
            numer += nbr.similarity_score * (r_uj - b_uj)
            denom += abs(nbr.similarity_score)
        raw_iknn = (
            raw_baseline if denom <= 1e-12 else clip_rating(b_ui + numer / denom)
        )
    score_iknn = normalize_rating_score(raw_iknn)

    # 5. user_knn
    u_bias_entry = artifacts.baseline_user_biases.get(user_id)
    user_mean = (
        u_bias_entry.mean
        if u_bias_entry is not None
        else state["user_means"].get(user_id)
    )
    user_neighbors = artifacts.user_similarities.get(user_id)
    movie_raters = state["movie_ratings_map"].get(movie_id)
    if user_mean is None or not user_neighbors or not movie_raters:
        raw_uknn = raw_baseline
    else:
        numer = 0.0
        denom = 0.0
        for nbr in user_neighbors:
            r_vi = movie_raters.get(nbr.neighbor_id)
            if r_vi is None:
                continue
            nbr_bias_entry = artifacts.baseline_user_biases.get(nbr.neighbor_id)
            nbr_mean = (
                nbr_bias_entry.mean
                if nbr_bias_entry is not None
                else state["user_means"].get(nbr.neighbor_id)
            )
            if nbr_mean is None:
                continue
            numer += nbr.similarity_score * (r_vi - nbr_mean)
            denom += abs(nbr.similarity_score)
        raw_uknn = (
            raw_baseline if denom <= 1e-12 else clip_rating(user_mean + numer / denom)
        )
    score_uknn = normalize_rating_score(raw_uknn)

    # 6. slope_one
    s1_devs = artifacts.slope_one_devs.get(movie_id)
    if not s1_devs or not user_ratings:
        raw_s1 = raw_baseline
    else:
        numer = 0.0
        denom_int = 0
        for entry in s1_devs:
            if entry.co_rating_count <= 0:
                continue
            r_uj = user_ratings.get(entry.neighbor_movie_id)
            if r_uj is None:
                continue
            numer += (r_uj - entry.dev) * entry.co_rating_count
            denom_int += entry.co_rating_count
        raw_s1 = raw_baseline if denom_int <= 0 else clip_rating(numer / denom_int)
    score_s1 = normalize_rating_score(raw_s1)

    # 7. tfidf_cb
    user_profile = _resolve_tfidf_user_profile(user_id, user_ratings, artifacts, state)
    movie_vec = _get_movie_vector(movie_id, artifacts, state)
    if user_profile and movie_vec:
        cos = max(-1.0, min(1.0, _cosine_similarity(user_profile, movie_vec)))
        score_tfidf = max(0.0, min(1.0, (cos + 1.0) / 2.0))
    else:
        score_tfidf = 0.5
    raw_tfidf = clip_rating(RATING_MIN + (RATING_MAX - RATING_MIN) * score_tfidf)

    # 8. context_aware
    score_context = 0.5
    prefer_compact = (
        context.time_bucket == "late_night" or context.device == "CREW TABLET"
    )
    if prefer_compact:
        if movie.runtime_minutes <= 115:
            score_context += 0.08
        elif movie.runtime_minutes > 150:
            score_context -= 0.05

    if context.device == "CABIN DISPLAY 8K" and (
        movie.resolution == "8K" or "epic" in movie.moods
    ):
        score_context += 0.06

    if context.mood != "all" and any(
        m.lower() == context.mood.lower() for m in movie.moods
    ):
        score_context += 0.12

    score_context = max(0.0, min(1.0, score_context))

    # 9. hybrid
    rating_count = len(user_ratings)
    tier = "cold" if rating_count < COLD_START_THRESHOLD else "warm"
    if tier == "warm":
        score_hybrid = (
            WARM_WEIGHTS["funk_svd"] * score_svd
            + WARM_WEIGHTS["item_knn"] * score_iknn
            + WARM_WEIGHTS["user_knn"] * score_uknn
            + WARM_WEIGHTS["tfidf"] * score_tfidf
            + WARM_WEIGHTS["context"] * score_context
        )
    else:
        score_hybrid = (
            COLD_WEIGHTS["tfidf"] * score_tfidf
            + COLD_WEIGHTS["bayesian"] * score_bayesian
            + COLD_WEIGHTS["context"] * score_context
        )
    score_hybrid = max(0.0, min(1.0, score_hybrid))
    raw_hybrid = clip_rating(RATING_MIN + (RATING_MAX - RATING_MIN) * score_hybrid)

    return PythonScoreRow(
        user_id=user_id,
        movie_id=movie_id,
        tier=tier,
        user_ratings_count=rating_count,
        scores={
            "baseline_bias": score_baseline,
            "bayesian_prior": score_bayesian,
            "funk_svd": score_svd,
            "item_knn": score_iknn,
            "user_knn": score_uknn,
            "slope_one": score_s1,
            "tfidf_cb": score_tfidf,
            "context_aware": score_context,
            "hybrid": score_hybrid,
        },
        raw_ratings={
            "baseline_bias": raw_baseline,
            "bayesian_prior": raw_bayesian,
            "funk_svd": raw_svd,
            "item_knn": raw_iknn,
            "user_knn": raw_uknn,
            "slope_one": raw_s1,
            "tfidf_cb": raw_tfidf,
            "hybrid": raw_hybrid,
        },
    )


def score_pairs_from_artifacts(
    pairs: Sequence[tuple[int, int]],
    *,
    artifacts: ActiveArtifactBundle,
    dataset: DatasetBundle,
    context: ParityContext,
) -> list[PythonScoreRow]:
    """Score a sequence of `(user_id, movie_id)` pairs reusing prepared lookups and caches."""
    caches: dict[str, Any] = {}
    return [
        score_pair_from_artifacts(
            int(uid),
            int(mid),
            artifacts=artifacts,
            dataset=dataset,
            context=context,
            caches=caches,
        )
        for uid, mid in pairs
    ]


@dataclass(frozen=True)
class SampledParityPairs:
    """Stratified cold/warm `(user_id, movie_id)` test pairs sampled from real users."""

    pairs: tuple[tuple[int, int], ...]
    cold_pairs: tuple[tuple[int, int], ...]
    warm_pairs: tuple[tuple[int, int], ...]
    cold_user_pool_size: int
    warm_user_pool_size: int


@dataclass(frozen=True)
class ComponentParitySummary:
    """Per-component Train/Serve parity summary across all evaluated pairs."""

    component: str
    max_abs_diff: float
    mean_abs_diff: float
    worst_pair: tuple[int, int] | None
    passed: bool


@dataclass(frozen=True)
class ParityReport:
    """Complete Train/Serve parity verification report."""

    passed: bool
    tolerance: float
    pair_count: int
    cold_pair_count: int
    warm_pair_count: int
    active_versions: dict[str, str]
    components: tuple[ComponentParitySummary, ...]
    overall_max_abs_diff: float
    failure_reasons: tuple[str, ...]


@dataclass(frozen=True)
class LatencyBenchmarkReport:
    """Sequential HTTP latency benchmark report for `GET /api/recommendations`."""

    url: str
    warmup_requests: int
    measured_requests: int
    failed_requests: int
    min_ms: float
    mean_ms: float
    p50_ms: float
    p95_ms: float
    p99_ms: float
    max_ms: float
    p95_limit_ms: float
    p99_limit_ms: float
    passed: bool
    failure_reasons: tuple[str, ...]


def _redact_text_secrets(text: str) -> str:
    return _DB_URL_IN_TEXT_RE.sub(lambda m: redact_database_url(m.group(0)), text)


def _sample_pool_pairs(
    user_pool: list[int],
    target_count: int,
    *,
    catalog_ids: list[int],
    rated_by_user: dict[int, set[int]],
    used_pairs: set[tuple[int, int]],
    rng: np.random.Generator,
) -> list[tuple[int, int]]:
    if target_count <= 0 or not user_pool or not catalog_ids:
        return []

    shuffled_users = list(user_pool)
    rng.shuffle(shuffled_users)

    candidate_queues: dict[int, list[int]] = {}
    for uid in shuffled_users:
        rated = rated_by_user.get(uid, set())
        unrated = [mid for mid in catalog_ids if mid not in rated]
        already_rated = [mid for mid in catalog_ids if mid in rated]
        rng.shuffle(unrated)
        rng.shuffle(already_rated)
        candidate_queues[uid] = unrated + already_rated

    cursor_idx: dict[int, int] = {uid: 0 for uid in shuffled_users}
    sampled: list[tuple[int, int]] = []

    while len(sampled) < target_count:
        progressed = False
        for uid in shuffled_users:
            if len(sampled) >= target_count:
                break
            queue = candidate_queues[uid]
            idx = cursor_idx[uid]
            while idx < len(queue):
                mid = queue[idx]
                idx += 1
                pair = (uid, mid)
                if pair not in used_pairs:
                    used_pairs.add(pair)
                    sampled.append(pair)
                    progressed = True
                    break
            cursor_idx[uid] = idx
        if not progressed:
            break

    return sampled


def sample_parity_pairs(
    dataset: DatasetBundle,
    *,
    n_cold: int = 10,
    n_warm: int = 10,
    cold_threshold: int = COLD_START_THRESHOLD,
    seed: int = 42,
    require_cold: bool = False,
) -> SampledParityPairs:
    """Sample stratified cold (<8 ratings) and warm (>=8 ratings) pairs from real users."""
    real_users, real_ratings = filter_real_records(dataset.users_df, dataset.ratings_df)

    if real_users.empty or "id" not in real_users.columns:
        raise ValueError("No real users available for parity sampling.")
    if dataset.movies_df.empty or "id" not in dataset.movies_df.columns:
        raise ValueError("No movies available in catalog for parity sampling.")

    catalog_ids = list(dict.fromkeys(int(mid) for mid in dataset.movies_df["id"].tolist()))
    real_user_ids = list(dict.fromkeys(int(uid) for uid in real_users["id"].tolist()))

    rated_by_user: dict[int, set[int]] = {}
    if not real_ratings.empty:
        for row in real_ratings.itertuples(index=False):
            uid = int(getattr(row, "user_id"))
            mid = int(getattr(row, "movie_id"))
            rated_by_user.setdefault(uid, set()).add(mid)

    cold_users = [uid for uid in real_user_ids if len(rated_by_user.get(uid, ())) < cold_threshold]
    warm_users = [uid for uid in real_user_ids if len(rated_by_user.get(uid, ())) >= cold_threshold]

    if not cold_users:
        if require_cold:
            raise ValueError(
                f"No real cold-start users (< {cold_threshold} ratings) found in dataset."
            )
        logger.warning(
            "No real cold-start users (< %d ratings) found; backfilling parity sample from warm users.",
            cold_threshold,
        )

    rng = np.random.default_rng(seed)
    used_pairs: set[tuple[int, int]] = set()

    cold_pairs = _sample_pool_pairs(
        cold_users,
        n_cold,
        catalog_ids=catalog_ids,
        rated_by_user=rated_by_user,
        used_pairs=used_pairs,
        rng=rng,
    )

    warm_target = n_warm + max(0, n_cold - len(cold_pairs))
    warm_pairs = _sample_pool_pairs(
        warm_users,
        warm_target,
        catalog_ids=catalog_ids,
        rated_by_user=rated_by_user,
        used_pairs=used_pairs,
        rng=rng,
    )

    all_pairs = tuple(cold_pairs + warm_pairs)
    if not all_pairs:
        raise ValueError("Unable to sample any parity pairs from dataset.")

    return SampledParityPairs(
        pairs=all_pairs,
        cold_pairs=tuple(cold_pairs),
        warm_pairs=tuple(warm_pairs),
        cold_user_pool_size=len(cold_users),
        warm_user_pool_size=len(warm_users),
    )


def invoke_ts_parity_probe(
    pairs: Sequence[tuple[int, int]],
    context: ParityContext,
    *,
    database_url: str | None = None,
    server_dir: Path | None = None,
    timeout_seconds: float = 60.0,
) -> dict[str, Any]:
    """Invoke `server/src/scripts/scoreParityProbe.ts` directly without `shell=True`."""
    if not pairs:
        raise ValueError("pairs must not be empty when invoking TypeScript parity probe.")

    target_dir = server_dir if server_dir is not None else (REPO_ROOT / "server")
    payload = {
        "context": {
            "clientHour": int(context.client_hour),
            "device": context.device,
            "mood": context.mood,
        },
        "pairs": [{"userId": int(uid), "movieId": int(mid)} for uid, mid in pairs],
    }

    child_env = os.environ.copy()
    if database_url is not None and database_url.strip():
        child_env["DATABASE_URL"] = database_url.strip()

    cmd = ["node", "--import", "tsx", "src/scripts/scoreParityProbe.ts"]
    proc = subprocess.run(
        cmd,
        input=json.dumps(payload),
        text=True,
        encoding="utf-8",
        capture_output=True,
        cwd=str(target_dir),
        env=child_env,
        timeout=timeout_seconds,
        check=False,
    )

    if proc.returncode != 0:
        err_preview = _redact_text_secrets((proc.stderr or "").strip())
        if len(err_preview) > 1000:
            err_preview = err_preview[:1000] + "...[truncated]"
        raise RuntimeError(
            f"TypeScript parity probe exited with code {proc.returncode}: {err_preview or '<no stderr>'}"
        )

    stdout_text = (proc.stdout or "").strip()
    try:
        parsed = json.loads(stdout_text)
    except json.JSONDecodeError as exc:
        preview = _redact_text_secrets(stdout_text[:400])
        raise RuntimeError(
            f"TypeScript parity probe returned invalid JSON on stdout ({exc}): {preview}"
        ) from exc

    if not isinstance(parsed, dict) or "results" not in parsed:
        raise RuntimeError("TypeScript parity probe JSON missing required 'results' field.")

    return parsed


def compare_parity_scores(
    py_rows: Sequence[PythonScoreRow],
    ts_payload: Mapping[str, Any],
    *,
    expected_active_versions: Mapping[str, str] | None = None,
    tolerance: float = 1e-3,
) -> ParityReport:
    """Compare Python and Node.js component scores, enforcing version, tier, finiteness, and tolerance."""
    failure_reasons: list[str] = []

    ts_versions_raw = ts_payload.get("activeVersions")
    ts_versions: dict[str, str] = (
        {str(k): str(v) for k, v in ts_versions_raw.items() if v is not None}
        if isinstance(ts_versions_raw, Mapping)
        else {}
    )

    if expected_active_versions is not None:
        if not isinstance(ts_versions_raw, Mapping):
            failure_reasons.append("activeVersions missing or invalid in Node.js probe response.")
        else:
            for mt in MODEL_TYPES:
                exp_tag = expected_active_versions.get(mt)
                got_tag = ts_versions.get(mt)
                if exp_tag != got_tag:
                    failure_reasons.append(
                        f"activeVersions mismatch for '{mt}': python={exp_tag!r}, ts={got_tag!r}"
                    )

    py_map: dict[tuple[int, int], PythonScoreRow] = {}
    for row in py_rows:
        key = (int(row.user_id), int(row.movie_id))
        if key in py_map:
            failure_reasons.append(f"Duplicate pair in Python results: {key}")
        py_map[key] = row

    ts_results_raw = ts_payload.get("results")
    ts_map: dict[tuple[int, int], Mapping[str, Any]] = {}
    if not isinstance(ts_results_raw, Sequence) or isinstance(ts_results_raw, (str, bytes)):
        failure_reasons.append("Node.js probe response 'results' is not a sequence.")
    else:
        for item in ts_results_raw:
            if not isinstance(item, Mapping):
                failure_reasons.append("Node.js probe result item is not an object.")
                continue
            key = (int(item["userId"]), int(item["movieId"]))
            if key in ts_map:
                failure_reasons.append(f"Duplicate pair in Node.js results: {key}")
            ts_map[key] = item

    missing_in_ts = sorted(set(py_map) - set(ts_map))
    extra_in_ts = sorted(set(ts_map) - set(py_map))
    if missing_in_ts:
        failure_reasons.append(f"Pairs missing from Node.js response: {missing_in_ts[:5]}")
    if extra_in_ts:
        failure_reasons.append(f"Unexpected extra pairs in Node.js response: {extra_in_ts[:5]}")

    common_keys = [key for key in py_map if key in ts_map]
    for key in common_keys:
        py_tier = py_map[key].tier
        ts_tier = ts_map[key].get("tier")
        if py_tier != ts_tier:
            failure_reasons.append(
                f"Tier mismatch for pair {key}: python={py_tier!r}, ts={ts_tier!r}"
            )

    component_summaries: list[ComponentParitySummary] = []
    overall_max = 0.0

    for comp in PARITY_COMPONENTS:
        max_diff = 0.0
        sum_diff = 0.0
        valid_count = 0
        worst_pair: tuple[int, int] | None = None
        comp_non_finite = False

        for key in common_keys:
            py_val = py_map[key].scores.get(comp, float("nan"))
            ts_scores = ts_map[key].get("scores")
            ts_raw = ts_scores.get(comp) if isinstance(ts_scores, Mapping) else None
            ts_val = float(ts_raw) if ts_raw is not None else float("nan")

            if not (math.isfinite(float(py_val)) and math.isfinite(ts_val)):
                comp_non_finite = True
                worst_pair = key
                failure_reasons.append(
                    f"Non-finite score for component '{comp}' at pair {key}: py={py_val!r}, ts={ts_raw!r}"
                )
                continue

            diff = abs(float(py_val) - ts_val)
            valid_count += 1
            sum_diff += diff
            if diff >= max_diff:
                if diff > max_diff or worst_pair is None:
                    max_diff = diff
                    worst_pair = key

        mean_diff = sum_diff / valid_count if valid_count > 0 else float("nan")
        if comp_non_finite:
            max_diff = float("nan")
            comp_passed = False
        else:
            comp_passed = bool(common_keys) and (max_diff < tolerance)
            overall_max = max(overall_max, max_diff)
            if not comp_passed and common_keys:
                failure_reasons.append(
                    f"Component '{comp}' exceeded tolerance {tolerance}: max_abs_diff={max_diff:.6e} at {worst_pair}"
                )

        component_summaries.append(
            ComponentParitySummary(
                component=comp,
                max_abs_diff=max_diff,
                mean_abs_diff=mean_diff,
                worst_pair=worst_pair,
                passed=comp_passed,
            )
        )

    cold_count = sum(1 for r in py_rows if r.tier == "cold")
    warm_count = sum(1 for r in py_rows if r.tier == "warm")
    passed = (
        len(failure_reasons) == 0
        and len(common_keys) > 0
        and all(summary.passed for summary in component_summaries)
    )

    return ParityReport(
        passed=passed,
        tolerance=tolerance,
        pair_count=len(py_rows),
        cold_pair_count=cold_count,
        warm_pair_count=warm_count,
        active_versions=ts_versions or (dict(expected_active_versions) if expected_active_versions else {}),
        components=tuple(component_summaries),
        overall_max_abs_diff=overall_max,
        failure_reasons=tuple(failure_reasons),
    )


def compute_nearest_rank_percentile(
    sorted_values: Sequence[float],
    percentile: float,
) -> float:
    """Compute exact nearest-rank percentile on an already-sorted non-empty sequence."""
    n = len(sorted_values)
    if n == 0:
        raise ValueError("Cannot compute percentile of an empty sequence.")
    if percentile <= 0.0:
        return float(sorted_values[0])
    if percentile >= 100.0:
        return float(sorted_values[-1])
    rank = max(1, min(n, math.ceil((percentile / 100.0) * n)))
    return float(sorted_values[rank - 1])


def _send_benchmark_get(url: str, timeout_seconds: float) -> tuple[bool, float, str | None]:
    req = urllib.request.Request(url, method="GET")
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout_seconds) as resp:
            status = getattr(resp, "status", None)
            if status is None:
                status = resp.getcode()
            resp.read()
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            if int(status) != 200:
                return False, elapsed_ms, f"HTTP {status}"
            return True, elapsed_ms, None
    except urllib.error.HTTPError as exc:
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        code = int(exc.code)
        exc.close()
        return False, elapsed_ms, f"HTTP {code}"
    except (urllib.error.URLError, http.client.HTTPException, OSError, ValueError) as exc:
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return False, elapsed_ms, str(exc)


def run_latency_benchmark(
    url: str,
    *,
    num_requests: int = 50,
    warmup_requests: int = 3,
    p95_limit_ms: float = 250.0,
    p99_limit_ms: float = 500.0,
    timeout_seconds: float = 10.0,
) -> LatencyBenchmarkReport:
    """Run sequential warmup + measured HTTP GET requests and validate p95/p99 SLA."""
    if num_requests <= 0:
        raise ValueError("num_requests must be positive.")

    failure_reasons: list[str] = []

    for _ in range(max(0, warmup_requests)):
        ok, _, err = _send_benchmark_get(url, timeout_seconds)
        if not ok and err:
            logger.warning("Warmup request failed for %s: %s", url, err)

    latencies_ms: list[float] = []
    failed_requests = 0
    for idx in range(num_requests):
        ok, elapsed_ms, err = _send_benchmark_get(url, timeout_seconds)
        latencies_ms.append(elapsed_ms)
        if not ok:
            failed_requests += 1
            if len(failure_reasons) < 5:
                failure_reasons.append(f"Request #{idx + 1} failed: {err}")

    sorted_lat = sorted(latencies_ms)
    min_ms = float(sorted_lat[0])
    max_ms = float(sorted_lat[-1])
    mean_ms = float(sum(sorted_lat) / len(sorted_lat))
    p50_ms = compute_nearest_rank_percentile(sorted_lat, 50.0)
    p95_ms = compute_nearest_rank_percentile(sorted_lat, 95.0)
    p99_ms = compute_nearest_rank_percentile(sorted_lat, 99.0)

    if p95_ms >= p95_limit_ms:
        failure_reasons.append(f"p95 latency {p95_ms:.2f}ms >= limit {p95_limit_ms:.2f}ms")
    if p99_ms >= p99_limit_ms:
        failure_reasons.append(f"p99 latency {p99_ms:.2f}ms >= limit {p99_limit_ms:.2f}ms")

    passed = (
        failed_requests == 0
        and p95_ms < p95_limit_ms
        and p99_ms < p99_limit_ms
    )

    return LatencyBenchmarkReport(
        url=url,
        warmup_requests=warmup_requests,
        measured_requests=num_requests,
        failed_requests=failed_requests,
        min_ms=min_ms,
        mean_ms=mean_ms,
        p50_ms=p50_ms,
        p95_ms=p95_ms,
        p99_ms=p99_ms,
        max_ms=max_ms,
        p95_limit_ms=p95_limit_ms,
        p99_limit_ms=p99_limit_ms,
        passed=passed,
        failure_reasons=tuple(failure_reasons),
    )


def run_parity_verification(
    *,
    database_url: str | None = None,
    seed: int = 42,
    n_cold: int = 10,
    n_warm: int = 10,
    tolerance: float = 1e-3,
    context: ParityContext | None = None,
    require_cold: bool = False,
) -> ParityReport:
    """End-to-end Train/Serve parity check against PostgreSQL Domain A + Domain B and Node.js."""
    cfg = load_config()
    effective_db_url = database_url if database_url else cfg.database_url
    ctx = context if context is not None else ParityContext()

    with db_connection(effective_db_url) as conn:
        artifacts = load_active_artifacts(conn, require_all_models=True)
        dataset = load_dataset_from_db(conn, exclude_synthetic=True)

    sampled = sample_parity_pairs(
        dataset,
        n_cold=n_cold,
        n_warm=n_warm,
        cold_threshold=COLD_START_THRESHOLD,
        seed=seed,
        require_cold=require_cold,
    )
    py_rows = score_pairs_from_artifacts(
        sampled.pairs,
        artifacts=artifacts,
        dataset=dataset,
        context=ctx,
    )
    ts_payload = invoke_ts_parity_probe(
        sampled.pairs,
        ctx,
        database_url=effective_db_url,
    )
    return compare_parity_scores(
        py_rows,
        ts_payload,
        expected_active_versions=artifacts.active_versions,
        tolerance=tolerance,
    )


def _format_parity_report(report: ParityReport) -> str:
    rows = [
        [
            comp.component,
            f"{comp.max_abs_diff:.6e}" if math.isfinite(comp.max_abs_diff) else "NaN",
            f"{comp.mean_abs_diff:.6e}" if math.isfinite(comp.mean_abs_diff) else "NaN",
            str(comp.worst_pair) if comp.worst_pair is not None else "-",
            "PASS" if comp.passed else "FAIL",
        ]
        for comp in report.components
    ]
    table = tabulate(
        rows,
        headers=["Component", "Max Abs Diff", "Mean Abs Diff", "Worst Pair", "Status"],
        tablefmt="github",
    )
    header = (
        f"Train/Serve Parity Report — pairs={report.pair_count} "
        f"(cold={report.cold_pair_count}, warm={report.warm_pair_count}), "
        f"tolerance={report.tolerance:.1e}, overall_max={report.overall_max_abs_diff:.6e}, "
        f"status={'PASS' if report.passed else 'FAIL'}"
    )
    lines = [header, table]
    if report.failure_reasons:
        lines.append("Failure reasons:")
        lines.extend(f"  - {reason}" for reason in report.failure_reasons)
    return "\n".join(lines)


def _format_latency_report(report: LatencyBenchmarkReport) -> str:
    summary = (
        f"Serving Latency Benchmark ({report.url}) — "
        f"warmup={report.warmup_requests}, measured={report.measured_requests}, "
        f"failed={report.failed_requests}, status={'PASS' if report.passed else 'FAIL'}\n"
        f"  min={report.min_ms:.2f}ms | mean={report.mean_ms:.2f}ms | "
        f"p50={report.p50_ms:.2f}ms | p95={report.p95_ms:.2f}ms (< {report.p95_limit_ms:.1f}ms) | "
        f"p99={report.p99_ms:.2f}ms (< {report.p99_limit_ms:.1f}ms) | max={report.max_ms:.2f}ms"
    )
    if report.failure_reasons:
        reasons = "\n".join(f"  - {r}" for r in report.failure_reasons)
        return f"{summary}\nFailure reasons:\n{reasons}"
    return summary


def build_parity_parser() -> argparse.ArgumentParser:
    """Create CLI argument parser for `python -m recsys.verify_parity`."""
    parser = argparse.ArgumentParser(
        prog="python -m recsys.verify_parity",
        description="Verify Train/Serve mathematical parity (<1e-3) and optional serving latency SLA.",
    )
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--n-cold", type=int, default=10)
    parser.add_argument("--n-warm", type=int, default=10)
    parser.add_argument("--require-cold", action="store_true")
    parser.add_argument("--tolerance", type=float, default=1e-3)
    parser.add_argument("--client-hour", type=int, default=20)
    parser.add_argument("--device", type=str, default="CABIN DISPLAY 8K")
    parser.add_argument("--mood", type=str, default="all")
    parser.add_argument("--database-url", type=str, default=None)
    parser.add_argument("--benchmark-url", type=str, default=None)
    parser.add_argument("--benchmark-requests", type=int, default=50)
    parser.add_argument("--warmup-requests", type=int, default=3)
    parser.add_argument("--p95-limit-ms", type=float, default=250.0)
    parser.add_argument("--p99-limit-ms", type=float, default=500.0)
    parser.add_argument("--json-out", type=Path, default=None)
    parser.add_argument("--verbose", action="store_true")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """CLI entrypoint for `python -m recsys.verify_parity`."""
    parser = build_parity_parser()
    args = parser.parse_args(argv)
    configure_cli_logging(args.verbose)

    ctx = ParityContext(
        client_hour=args.client_hour,
        device=args.device,
        mood=args.mood,
    )

    parity_report: ParityReport | None = None
    latency_report: LatencyBenchmarkReport | None = None

    try:
        parity_report = run_parity_verification(
            database_url=args.database_url,
            seed=args.seed,
            n_cold=args.n_cold,
            n_warm=args.n_warm,
            tolerance=args.tolerance,
            context=ctx,
            require_cold=args.require_cold,
        )
        print(_format_parity_report(parity_report))
    except Exception as exc:
        logger.error("Train/Serve parity verification failed: %s", _redact_text_secrets(str(exc)))
        return 1

    if args.benchmark_url:
        latency_report = run_latency_benchmark(
            args.benchmark_url,
            num_requests=args.benchmark_requests,
            warmup_requests=args.warmup_requests,
            p95_limit_ms=args.p95_limit_ms,
            p99_limit_ms=args.p99_limit_ms,
        )
        print()
        print(_format_latency_report(latency_report))

    if args.json_out is not None:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        payload: dict[str, Any] = {
            "parity": asdict(parity_report),
            "latency": asdict(latency_report) if latency_report is not None else None,
        }
        args.json_out.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    if not parity_report.passed:
        return 1
    if latency_report is not None and not latency_report.passed:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

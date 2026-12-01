"""Python Domain B artifact-based parity scorer, sampler, Node.js bridge, and latency benchmark."""

from __future__ import annotations

import math
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np
import pandas as pd

from recsys.db.artifact_loader import ActiveArtifactBundle
from recsys.db.loader import DatasetBundle, filter_real_records
from recsys.models.base import RATING_MAX, RATING_MIN, clip_rating, normalize_rating_score
from recsys.models.tfidf_cb import tokenize_text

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

"""Content-Based TF-IDF recommender with 4-signal user profile (TDD §3.6)."""

from __future__ import annotations

import math
import re
from collections import Counter
from collections.abc import Iterable
from typing import Any, Self

import numpy as np
import pandas as pd

from recsys.config import TfidfConfig
from recsys.models.base import RATING_MAX, RATING_MIN, BaseRecommender, clip_rating
from recsys.models.baseline import prepare_clean_ratings

ENGLISH_STOP_WORDS: frozenset[str] = frozenset(
    {
        "a",
        "about",
        "above",
        "after",
        "again",
        "against",
        "all",
        "am",
        "an",
        "and",
        "any",
        "are",
        "as",
        "at",
        "be",
        "because",
        "been",
        "before",
        "being",
        "below",
        "between",
        "both",
        "but",
        "by",
        "can",
        "could",
        "did",
        "do",
        "does",
        "doing",
        "down",
        "during",
        "each",
        "few",
        "for",
        "from",
        "further",
        "had",
        "has",
        "have",
        "having",
        "he",
        "her",
        "here",
        "hers",
        "herself",
        "him",
        "himself",
        "his",
        "how",
        "i",
        "if",
        "in",
        "into",
        "is",
        "it",
        "its",
        "itself",
        "just",
        "me",
        "more",
        "most",
        "my",
        "myself",
        "no",
        "nor",
        "not",
        "now",
        "of",
        "off",
        "on",
        "once",
        "only",
        "or",
        "other",
        "our",
        "ours",
        "ourselves",
        "out",
        "over",
        "own",
        "same",
        "she",
        "should",
        "so",
        "some",
        "such",
        "than",
        "that",
        "the",
        "their",
        "theirs",
        "them",
        "themselves",
        "then",
        "there",
        "these",
        "they",
        "this",
        "those",
        "through",
        "to",
        "too",
        "under",
        "until",
        "up",
        "very",
        "was",
        "we",
        "were",
        "what",
        "when",
        "where",
        "which",
        "while",
        "who",
        "whom",
        "why",
        "will",
        "with",
        "would",
        "you",
        "your",
        "yours",
        "yourself",
        "yourselves",
    }
)

_TOKEN_RE = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
_SOURCE_PRIORITY: dict[str, int] = {
    "genre": 4,
    "tag": 3,
    "title": 2,
    "synopsis": 1,
}


def tokenize_text(text: str) -> list[str]:
    """Lowercase and tokenize English text, keeping hyphenated terms and dropping stop words."""
    if not isinstance(text, str) or not text:
        return []
    return [
        tok
        for tok in _TOKEN_RE.findall(text.lower())
        if len(tok) >= 2 and tok not in ENGLISH_STOP_WORDS
    ]


def _is_scalar_missing(val: Any) -> bool:
    if val is None or val is pd.NA:
        return True
    if isinstance(val, (float, np.floating)):
        return math.isnan(float(val))
    return False


def _extract_tokens(val: Any) -> list[str]:
    """Safely extract tokens from scalar strings, None/NaN, or list/ndarray metadata fields."""
    if isinstance(val, str):
        return tokenize_text(val)
    if isinstance(val, (bytes, bytearray, dict)):
        return []
    if isinstance(val, Iterable):
        tokens: list[str] = []
        for item in val:
            if isinstance(item, str):
                tokens.extend(tokenize_text(item))
            elif not _is_scalar_missing(item):
                tokens.extend(tokenize_text(str(item)))
        return tokens
    if _is_scalar_missing(val):
        return []
    return tokenize_text(str(val))


def _parse_optional_int(val: Any) -> int | None:
    if isinstance(val, bool) or _is_scalar_missing(val):
        return None
    try:
        return int(val)
    except (TypeError, ValueError):
        return None


def _parse_optional_float(val: Any) -> float:
    if isinstance(val, bool) or _is_scalar_missing(val):
        return math.nan
    try:
        return float(val)
    except (TypeError, ValueError):
        return math.nan


def _parse_optional_bool(val: Any) -> bool:
    if _is_scalar_missing(val):
        return False
    if isinstance(val, (bool, np.bool_)):
        return bool(val)
    if isinstance(val, str):
        return val.strip().lower() in {"1", "true", "yes"}
    return bool(val)


def _validate_positive_int(value: int, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise ValueError(f"{name} must be an integer >= 1, got {value!r}.")
    return int(value)


def _validate_non_negative_finite(value: float, name: str) -> float:
    if isinstance(value, bool):
        raise ValueError(f"{name} must be finite and >= 0.0, got {value!r}.")
    val = float(value)
    if not math.isfinite(val) or val < 0.0:
        raise ValueError(f"{name} must be finite and >= 0.0, got {value!r}.")
    return val


def _add_scaled_vector(
    target: dict[str, float],
    source: dict[str, float],
    scale: float,
) -> None:
    if abs(scale) <= 1e-12:
        return
    for term, weight in source.items():
        target[term] = target.get(term, 0.0) + scale * weight


class TfidfContentRecommender(BaseRecommender):
    """Content-Based TF-IDF recommender with Top-40 L2 movie vectors and 4-signal user profiles."""

    model_type: str = "tfidf_cb"

    def __init__(
        self,
        top_terms: int = 40,
        genre_weight: float = 2.5,
        tag_weight: float = 2.0,
        title_weight: float = 2.0,
        synopsis_weight: float = 1.0,
        watch_history_weight: float = 1.2,
        watchlist_weight: float = 1.0,
        onboarding_weight: float = 1.5,
        onboarding_max_ratings: int = 5,
    ) -> None:
        super().__init__()
        self.top_terms = _validate_positive_int(top_terms, "top_terms")
        self.genre_weight = _validate_non_negative_finite(genre_weight, "genre_weight")
        self.tag_weight = _validate_non_negative_finite(tag_weight, "tag_weight")
        self.title_weight = _validate_non_negative_finite(title_weight, "title_weight")
        self.synopsis_weight = _validate_non_negative_finite(synopsis_weight, "synopsis_weight")
        self.watch_history_weight = _validate_non_negative_finite(
            watch_history_weight, "watch_history_weight"
        )
        self.watchlist_weight = _validate_non_negative_finite(
            watchlist_weight, "watchlist_weight"
        )
        self.onboarding_weight = _validate_non_negative_finite(
            onboarding_weight, "onboarding_weight"
        )
        self.onboarding_max_ratings = _validate_positive_int(
            onboarding_max_ratings, "onboarding_max_ratings"
        )

        self.movie_terms: dict[int, list[tuple[str, float, str]]] = {}
        self.movie_vectors: dict[int, dict[str, float]] = {}
        self.movie_tfidf_norms: dict[int, float] = {}
        self.user_profiles: dict[int, dict[str, float]] = {}
        self.idf_weights: dict[str, float] = {}

    @classmethod
    def from_config(cls, cfg: TfidfConfig) -> TfidfContentRecommender:
        """Instantiate from a frozen `TfidfConfig`."""
        return cls(
            top_terms=cfg.top_terms,
            genre_weight=cfg.genre_weight,
            tag_weight=cfg.tag_weight,
            title_weight=cfg.title_weight,
            synopsis_weight=cfg.synopsis_weight,
            watch_history_weight=cfg.watch_history_weight,
            watchlist_weight=cfg.watchlist_weight,
            onboarding_weight=cfg.onboarding_weight,
            onboarding_max_ratings=cfg.onboarding_max_ratings,
        )

    def _reset_state(self) -> None:
        self.movie_terms = {}
        self.movie_vectors = {}
        self.movie_tfidf_norms = {}
        self.user_profiles = {}
        self.idf_weights = {}

    def _build_movie_tfidf(self, movies_df: pd.DataFrame) -> None:
        if movies_df.empty or "id" not in movies_df.columns:
            return

        n_rows = len(movies_df)
        ids_col = movies_df["id"].tolist()
        genres_col = movies_df["genres"].tolist() if "genres" in movies_df.columns else [None] * n_rows
        tags_col = movies_df["tags"].tolist() if "tags" in movies_df.columns else [None] * n_rows
        titles_col = movies_df["title"].tolist() if "title" in movies_df.columns else [None] * n_rows
        synopses_col = (
            movies_df["synopsis"].tolist() if "synopsis" in movies_df.columns else [None] * n_rows
        )

        # Deduplicate by movie_id before computing document frequencies.
        movie_tf_weighted: dict[int, dict[str, float]] = {}
        movie_source_fields: dict[int, dict[str, str]] = {}

        for raw_id, raw_genres, raw_tags, raw_title, raw_synopsis in zip(
            ids_col, genres_col, tags_col, titles_col, synopses_col
        ):
            mid = _parse_optional_int(raw_id)
            if mid is None:
                continue

            c_genre = Counter(_extract_tokens(raw_genres))
            c_tag = Counter(_extract_tokens(raw_tags))
            c_title = Counter(_extract_tokens(raw_title))
            c_synopsis = Counter(_extract_tokens(raw_synopsis))

            all_terms = set(c_genre) | set(c_tag) | set(c_title) | set(c_synopsis)
            tf_map: dict[str, float] = {}
            sf_map: dict[str, str] = {}

            for term in all_terms:
                g_contrib = c_genre.get(term, 0) * self.genre_weight
                t_contrib = c_tag.get(term, 0) * self.tag_weight
                ti_contrib = c_title.get(term, 0) * self.title_weight
                s_contrib = c_synopsis.get(term, 0) * self.synopsis_weight
                tf_w = g_contrib + t_contrib + ti_contrib + s_contrib
                if tf_w <= 0.0:
                    continue

                candidates = [
                    (g_contrib, _SOURCE_PRIORITY["genre"], "genre"),
                    (t_contrib, _SOURCE_PRIORITY["tag"], "tag"),
                    (ti_contrib, _SOURCE_PRIORITY["title"], "title"),
                    (s_contrib, _SOURCE_PRIORITY["synopsis"], "synopsis"),
                ]
                _, _, best_field = max(candidates)
                tf_map[term] = float(tf_w)
                sf_map[term] = best_field

            movie_tf_weighted[mid] = tf_map
            movie_source_fields[mid] = sf_map

        n_movies = len(movie_tf_weighted)
        if n_movies == 0:
            return

        doc_freq: Counter[str] = Counter()
        for tf_map in movie_tf_weighted.values():
            for term in tf_map:
                doc_freq[term] += 1

        if n_movies == 1:
            self.idf_weights = {term: 1.0 for term in doc_freq}
        else:
            self.idf_weights = {
                term: (0.0 if df >= n_movies else math.log((n_movies + 1.0) / (1.0 + df)))
                for term, df in doc_freq.items()
            }

        for mid, tf_map in movie_tf_weighted.items():
            raw_weights: dict[str, float] = {}
            for term, tf_w in tf_map.items():
                idf = self.idf_weights.get(term, 0.0)
                if idf <= 0.0 or tf_w <= 0.0:
                    continue
                raw_weights[term] = (1.0 + math.log(tf_w)) * idf

            if not raw_weights:
                self.movie_terms[mid] = []
                self.movie_vectors[mid] = {}
                self.movie_tfidf_norms[mid] = 0.0
                continue

            full_norm = math.sqrt(sum(w * w for w in raw_weights.values()))
            if full_norm <= 1e-12:
                self.movie_terms[mid] = []
                self.movie_vectors[mid] = {}
                self.movie_tfidf_norms[mid] = 0.0
                continue

            normalized_items = [
                (term, weight / full_norm) for term, weight in raw_weights.items()
            ]
            normalized_items.sort(key=lambda item: (-item[1], item[0]))
            top_items = normalized_items[: self.top_terms]

            top_norm = math.sqrt(sum(w * w for _, w in top_items))
            if top_norm <= 1e-12:
                self.movie_terms[mid] = []
                self.movie_vectors[mid] = {}
                self.movie_tfidf_norms[mid] = 0.0
                continue

            sf_map = movie_source_fields[mid]
            final_terms: list[tuple[str, float, str]] = []
            final_vec: dict[str, float] = {}
            for term, weight in top_items:
                l2_w = float(weight / top_norm)
                final_terms.append((term, l2_w, sf_map[term]))
                final_vec[term] = l2_w

            self.movie_terms[mid] = final_terms
            self.movie_vectors[mid] = final_vec
            self.movie_tfidf_norms[mid] = 1.0

    def _build_user_profiles(
        self,
        clean_ratings: pd.DataFrame,
        watch_history_df: pd.DataFrame | None,
        watchlist_df: pd.DataFrame | None,
        users_df: pd.DataFrame | None,
    ) -> None:
        raw_profiles: dict[int, dict[str, float]] = {}
        explicit_counts: dict[int, int] = {}

        # 1. Explicit ratings: w = r_ui - 3.0 (supports negative feedback for r < 3.0).
        if not clean_ratings.empty:
            for uid, mid, rating in zip(
                clean_ratings["user_id"].tolist(),
                clean_ratings["movie_id"].tolist(),
                clean_ratings["rating"].tolist(),
            ):
                uid_int = int(uid)
                mid_int = int(mid)
                explicit_counts[uid_int] = explicit_counts.get(uid_int, 0) + 1
                m_vec = self.movie_vectors.get(mid_int)
                if not m_vec:
                    continue
                profile = raw_profiles.setdefault(uid_int, {})
                _add_scaled_vector(profile, m_vec, float(rating) - 3.0)

        # 2. Implicit watch history: completed == True OR progress_percent >= 50.0.
        if (
            watch_history_df is not None
            and not watch_history_df.empty
            and "user_id" in watch_history_df.columns
            and "movie_id" in watch_history_df.columns
        ):
            n_wh = len(watch_history_df)
            wh_uids = watch_history_df["user_id"].tolist()
            wh_mids = watch_history_df["movie_id"].tolist()
            wh_comp = (
                watch_history_df["completed"].tolist()
                if "completed" in watch_history_df.columns
                else [False] * n_wh
            )
            wh_prog = (
                watch_history_df["progress_percent"].tolist()
                if "progress_percent" in watch_history_df.columns
                else [0.0] * n_wh
            )
            for raw_uid, raw_mid, raw_c, raw_p in zip(wh_uids, wh_mids, wh_comp, wh_prog):
                uid = _parse_optional_int(raw_uid)
                mid = _parse_optional_int(raw_mid)
                if uid is None or mid is None:
                    continue
                completed = _parse_optional_bool(raw_c)
                progress = _parse_optional_float(raw_p)
                if not (completed or (math.isfinite(progress) and progress >= 50.0)):
                    continue
                m_vec = self.movie_vectors.get(mid)
                if not m_vec:
                    continue
                profile = raw_profiles.setdefault(uid, {})
                _add_scaled_vector(profile, m_vec, self.watch_history_weight)

        # 3. Watchlist ("My List"): +watchlist_weight.
        if (
            watchlist_df is not None
            and not watchlist_df.empty
            and "user_id" in watchlist_df.columns
            and "movie_id" in watchlist_df.columns
        ):
            for raw_uid, raw_mid in zip(
                watchlist_df["user_id"].tolist(), watchlist_df["movie_id"].tolist()
            ):
                uid = _parse_optional_int(raw_uid)
                mid = _parse_optional_int(raw_mid)
                if uid is None or mid is None:
                    continue
                m_vec = self.movie_vectors.get(mid)
                if not m_vec:
                    continue
                profile = raw_profiles.setdefault(uid, {})
                _add_scaled_vector(profile, m_vec, self.watchlist_weight)

        # 4. Cold-start onboarding preferences: only when explicit_rating_count < onboarding_max_ratings.
        if (
            users_df is not None
            and not users_df.empty
            and "id" in users_df.columns
        ):
            n_u = len(users_df)
            u_ids = users_df["id"].tolist()
            pref_genres = (
                users_df["preferred_genres"].tolist()
                if "preferred_genres" in users_df.columns
                else [None] * n_u
            )
            pref_moods = (
                users_df["preferred_moods"].tolist()
                if "preferred_moods" in users_df.columns
                else [None] * n_u
            )
            for raw_uid, raw_pg, raw_pm in zip(u_ids, pref_genres, pref_moods):
                uid = _parse_optional_int(raw_uid)
                if uid is None:
                    continue
                if explicit_counts.get(uid, 0) >= self.onboarding_max_ratings:
                    continue
                tokens = _extract_tokens(raw_pg) + _extract_tokens(raw_pm)
                if not tokens:
                    continue
                profile = raw_profiles.setdefault(uid, {})
                for term in tokens:
                    idf = self.idf_weights.get(term, 1.0)
                    if idf > 0.0:
                        profile[term] = profile.get(term, 0.0) + self.onboarding_weight * idf

        for uid, raw_vec in raw_profiles.items():
            norm = math.sqrt(sum(w * w for w in raw_vec.values()))
            if norm > 1e-12:
                self.user_profiles[uid] = {
                    term: float(w / norm)
                    for term, w in raw_vec.items()
                    if abs(w) > 0.0
                }

    def fit(
        self,
        ratings_df: pd.DataFrame,
        movies_df: pd.DataFrame,
        *,
        watch_history_df: pd.DataFrame | None = None,
        watchlist_df: pd.DataFrame | None = None,
        users_df: pd.DataFrame | None = None,
        **kwargs: Any,
    ) -> Self:
        """Build Top-40 L2 movie TF-IDF vectors and 4-signal L2 user content profiles."""
        clean_ratings = prepare_clean_ratings(ratings_df)
        self._set_catalog_from_movies(movies_df)
        self._reset_state()

        self._build_movie_tfidf(movies_df)
        self._build_user_profiles(
            clean_ratings,
            watch_history_df=watch_history_df,
            watchlist_df=watchlist_df,
            users_df=users_df,
        )

        self._is_fitted = True
        return self

    def compute_item_similarity(self, movie_id_a: int, movie_id_b: int) -> float:
        """Return cosine similarity in `[0.0, 1.0]` between two movies' TF-IDF vectors."""
        self._require_fitted()
        a = int(movie_id_a)
        b = int(movie_id_b)
        va = self.movie_vectors.get(a)
        vb = self.movie_vectors.get(b)
        if not va or not vb:
            return 0.0
        if a == b:
            return 1.0
        if len(va) > len(vb):
            va, vb = vb, va
        dot = sum(w * vb[t] for t, w in va.items() if t in vb)
        return float(max(0.0, min(1.0, dot)))

    def predict_similarity(self, user_id: int, movie_id: int) -> float:
        """Return normalized content similarity `(cos + 1) / 2` in `[0.0, 1.0]` (neutral `0.5`)."""
        self._require_fitted()
        vu = self.user_profiles.get(int(user_id))
        vm = self.movie_vectors.get(int(movie_id))
        if not vu or not vm:
            return 0.5
        cos = sum(w * vu[t] for t, w in vm.items() if t in vu)
        cos = max(-1.0, min(1.0, cos))
        return float(max(0.0, min(1.0, (cos + 1.0) / 2.0)))

    def predict_score(self, user_id: int, movie_id: int) -> float:
        """Map normalized content similarity `[0.0, 1.0]` linearly onto `[0.5, 5.0]`."""
        sim = self.predict_similarity(user_id, movie_id)
        return clip_rating(RATING_MIN + (RATING_MAX - RATING_MIN) * sim)

    def get_hyperparams(self) -> dict[str, Any]:
        """Return pinned TF-IDF hyperparameters matching `TfidfConfig`."""
        return {
            "top_terms": self.top_terms,
            "genre_weight": self.genre_weight,
            "tag_weight": self.tag_weight,
            "title_weight": self.title_weight,
            "synopsis_weight": self.synopsis_weight,
            "watch_history_weight": self.watch_history_weight,
            "watchlist_weight": self.watchlist_weight,
            "onboarding_weight": self.onboarding_weight,
            "onboarding_max_ratings": self.onboarding_max_ratings,
        }


__all__ = [
    "ENGLISH_STOP_WORDS",
    "TfidfContentRecommender",
    "tokenize_text",
]

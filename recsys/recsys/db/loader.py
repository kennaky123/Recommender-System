"""Synthetic-isolated PostgreSQL Domain A loader and MovieLens CSV fallback."""

from __future__ import annotations

import math
import re
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

USERS_COLUMNS = [
    "id",
    "name",
    "role",
    "onboarding_completed",
    "preferred_genres",
    "preferred_moods",
    "is_synthetic",
    "created_at",
]

MOVIES_COLUMNS = [
    "id",
    "movielens_id",
    "tmdb_id",
    "imdb_id",
    "media_type",
    "title",
    "release_year",
    "runtime_minutes",
    "age_rating",
    "resolution",
    "genres",
    "tags",
    "moods",
    "synopsis",
    "popularity_score",
    "bayesian_avg",
    "rating_count",
    "tfidf_norm",
]

RATINGS_COLUMNS = ["user_id", "movie_id", "rating", "rated_at", "source"]

WATCH_HISTORY_COLUMNS = [
    "user_id",
    "movie_id",
    "progress_seconds",
    "duration_seconds",
    "progress_percent",
    "watch_count",
    "completed",
    "last_device",
    "last_time_bucket",
    "updated_at",
]

WATCHLIST_COLUMNS = ["user_id", "movie_id", "added_at"]

USERS_REAL_SQL = """
SELECT id, name, role, onboarding_completed, preferred_genres, preferred_moods, is_synthetic, created_at
FROM users
WHERE is_synthetic = FALSE
ORDER BY id ASC
""".strip()

USERS_ALL_SQL = """
SELECT id, name, role, onboarding_completed, preferred_genres, preferred_moods, is_synthetic, created_at
FROM users
ORDER BY id ASC
""".strip()

MOVIES_SQL = """
SELECT id, movielens_id, tmdb_id, imdb_id, media_type, title,
       release_year, runtime_minutes, age_rating, resolution,
       genres, tags, moods, synopsis,
       popularity_score, bayesian_avg, rating_count, tfidf_norm
FROM movies
ORDER BY id ASC
""".strip()

RATINGS_REAL_SQL = """
SELECT r.user_id, r.movie_id, r.rating, r.rated_at, r.source
FROM ratings r
JOIN users u ON u.id = r.user_id
WHERE u.is_synthetic = FALSE
  AND r.source <> 'persona_sim'
ORDER BY r.rated_at ASC, r.user_id ASC, r.movie_id ASC
""".strip()

RATINGS_ALL_SQL = """
SELECT r.user_id, r.movie_id, r.rating, r.rated_at, r.source
FROM ratings r
ORDER BY r.rated_at ASC, r.user_id ASC, r.movie_id ASC
""".strip()

WATCH_HISTORY_REAL_SQL = """
SELECT wh.user_id, wh.movie_id, wh.progress_seconds, wh.duration_seconds,
       wh.progress_percent, wh.watch_count, wh.completed,
       wh.last_device, wh.last_time_bucket, wh.updated_at
FROM watch_history wh
JOIN users u ON u.id = wh.user_id
WHERE u.is_synthetic = FALSE
ORDER BY wh.updated_at ASC, wh.user_id ASC, wh.movie_id ASC
""".strip()

WATCH_HISTORY_ALL_SQL = """
SELECT wh.user_id, wh.movie_id, wh.progress_seconds, wh.duration_seconds,
       wh.progress_percent, wh.watch_count, wh.completed,
       wh.last_device, wh.last_time_bucket, wh.updated_at
FROM watch_history wh
ORDER BY wh.updated_at ASC, wh.user_id ASC, wh.movie_id ASC
""".strip()

WATCHLIST_REAL_SQL = """
SELECT wl.user_id, wl.movie_id, wl.added_at
FROM user_watchlist wl
JOIN users u ON u.id = wl.user_id
WHERE u.is_synthetic = FALSE
ORDER BY wl.added_at ASC, wl.user_id ASC, wl.movie_id ASC
""".strip()

WATCHLIST_ALL_SQL = """
SELECT wl.user_id, wl.movie_id, wl.added_at
FROM user_watchlist wl
ORDER BY wl.added_at ASC, wl.user_id ASC, wl.movie_id ASC
""".strip()

_TITLE_YEAR_RE = re.compile(r"^(.*)\((\d{4})\)\s*$")


@dataclass(frozen=True)
class DatasetBundle:
    """Container holding coerced Domain A tables for offline training and evaluation."""

    movies_df: pd.DataFrame
    ratings_df: pd.DataFrame
    watch_history_df: pd.DataFrame
    watchlist_df: pd.DataFrame
    users_df: pd.DataFrame

    def snapshot_metadata(self, seed: int = 42) -> dict[str, Any]:
        """Build dataset_snapshot JSONB payload matching backend_schema.md §3.2."""
        user_count = (
            int(self.users_df["id"].nunique())
            if not self.users_df.empty and "id" in self.users_df.columns
            else 0
        )
        movie_count = (
            int(self.movies_df["id"].nunique())
            if not self.movies_df.empty and "id" in self.movies_df.columns
            else 0
        )
        rating_count = int(len(self.ratings_df))

        max_rated_at: str | None = None
        if not self.ratings_df.empty and "rated_at" in self.ratings_df.columns:
            non_null = self.ratings_df["rated_at"].dropna()
            if not non_null.empty:
                ts = pd.Timestamp(non_null.max())
                if ts.tzinfo is None:
                    ts = ts.tz_localize("UTC")
                else:
                    ts = ts.tz_convert("UTC")
                max_rated_at = ts.isoformat()

        return {
            "userCount": user_count,
            "movieCount": movie_count,
            "ratingCount": rating_count,
            "maxRatedAt": max_rated_at,
            "seed": int(seed),
        }


def filter_real_records(
    users_df: pd.DataFrame,
    ratings_df: pd.DataFrame,
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Filter out synthetic users (`is_synthetic=True`) and `persona_sim` ratings."""
    users = users_df.copy()
    ratings = ratings_df.copy()

    if not users.empty and "is_synthetic" in users.columns:
        is_synth = users["is_synthetic"].fillna(False).astype(bool)
        users = users.loc[~is_synth].reset_index(drop=True)
    else:
        users = users.reset_index(drop=True)

    if ratings.empty:
        return users, ratings.reset_index(drop=True)

    mask = pd.Series(True, index=ratings.index, dtype=bool)
    if "user_id" in ratings.columns and "id" in users.columns:
        real_user_ids = set(users["id"].astype(int).tolist()) if not users.empty else set()
        mask &= ratings["user_id"].isin(real_user_ids)
    if "source" in ratings.columns:
        mask &= ratings["source"].fillna("").astype(str) != "persona_sim"

    return users, ratings.loc[mask].reset_index(drop=True)


def _coerce_str_list(val: Any) -> list[str]:
    if val is None:
        return []
    if isinstance(val, (float, np.floating)) and math.isnan(float(val)):
        return []
    if isinstance(val, str):
        return [val] if val else []
    if isinstance(val, Iterable):
        return [str(item) for item in val if item is not None]
    return []


def _coerce_float_series(series: pd.Series) -> pd.Series:
    if series.empty:
        return pd.Series(dtype=np.float64, index=series.index)
    return pd.to_numeric(series, errors="raise").astype(np.float64)


def _coerce_utc_series(series: pd.Series) -> pd.Series:
    if series.empty:
        return pd.Series(dtype="datetime64[ns, UTC]", index=series.index)
    return pd.to_datetime(series, utc=True)


def _fetch_dataframe(
    conn: Any,
    sql: str,
    expected_columns: list[str],
) -> pd.DataFrame:
    with conn.cursor() as cur:
        cur.execute(sql)
        rows = cur.fetchall()
        cols = [desc.name for desc in (cur.description or [])] or expected_columns
    if not rows:
        return pd.DataFrame(columns=cols)
    return pd.DataFrame.from_records(rows, columns=cols)


def _sort_ratings_deterministically(ratings_df: pd.DataFrame) -> pd.DataFrame:
    if ratings_df.empty:
        return ratings_df.reset_index(drop=True)
    sort_cols = [c for c in ("rated_at", "user_id", "movie_id") if c in ratings_df.columns]
    if not sort_cols:
        return ratings_df.reset_index(drop=True)
    return ratings_df.sort_values(by=sort_cols, kind="mergesort").reset_index(drop=True)


def load_dataset_from_db(
    conn: Any,
    exclude_synthetic: bool = True,
) -> DatasetBundle:
    """Load Domain A tables from PostgreSQL with type coercion and synthetic isolation."""
    users_df = _fetch_dataframe(
        conn,
        USERS_REAL_SQL if exclude_synthetic else USERS_ALL_SQL,
        USERS_COLUMNS,
    )
    movies_df = _fetch_dataframe(conn, MOVIES_SQL, MOVIES_COLUMNS)
    ratings_df = _fetch_dataframe(
        conn,
        RATINGS_REAL_SQL if exclude_synthetic else RATINGS_ALL_SQL,
        RATINGS_COLUMNS,
    )
    watch_history_df = _fetch_dataframe(
        conn,
        WATCH_HISTORY_REAL_SQL if exclude_synthetic else WATCH_HISTORY_ALL_SQL,
        WATCH_HISTORY_COLUMNS,
    )
    watchlist_df = _fetch_dataframe(
        conn,
        WATCHLIST_REAL_SQL if exclude_synthetic else WATCHLIST_ALL_SQL,
        WATCHLIST_COLUMNS,
    )

    for col in ("preferred_genres", "preferred_moods"):
        if col in users_df.columns:
            users_df[col] = users_df[col].map(_coerce_str_list)
    if "created_at" in users_df.columns:
        users_df["created_at"] = _coerce_utc_series(users_df["created_at"])

    for col in ("genres", "tags", "moods"):
        if col in movies_df.columns:
            movies_df[col] = movies_df[col].map(_coerce_str_list)
    for col in ("popularity_score", "bayesian_avg", "tfidf_norm"):
        if col in movies_df.columns:
            movies_df[col] = _coerce_float_series(movies_df[col])

    if "rating" in ratings_df.columns:
        ratings_df["rating"] = _coerce_float_series(ratings_df["rating"])
    if "rated_at" in ratings_df.columns:
        ratings_df["rated_at"] = _coerce_utc_series(ratings_df["rated_at"])

    if "progress_percent" in watch_history_df.columns:
        watch_history_df["progress_percent"] = _coerce_float_series(
            watch_history_df["progress_percent"]
        )
    if "updated_at" in watch_history_df.columns:
        watch_history_df["updated_at"] = _coerce_utc_series(watch_history_df["updated_at"])

    if "added_at" in watchlist_df.columns:
        watchlist_df["added_at"] = _coerce_utc_series(watchlist_df["added_at"])

    if exclude_synthetic:
        users_df, ratings_df = filter_real_records(users_df, ratings_df)
        real_user_ids = (
            set(users_df["id"].astype(int).tolist())
            if not users_df.empty and "id" in users_df.columns
            else set()
        )
        if not watch_history_df.empty and "user_id" in watch_history_df.columns:
            watch_history_df = watch_history_df.loc[
                watch_history_df["user_id"].isin(real_user_ids)
            ].reset_index(drop=True)
        if not watchlist_df.empty and "user_id" in watchlist_df.columns:
            watchlist_df = watchlist_df.loc[
                watchlist_df["user_id"].isin(real_user_ids)
            ].reset_index(drop=True)

    ratings_df = _sort_ratings_deterministically(ratings_df)

    return DatasetBundle(
        movies_df=movies_df,
        ratings_df=ratings_df,
        watch_history_df=watch_history_df,
        watchlist_df=watchlist_df,
        users_df=users_df,
    )


def _infer_moods(genres: list[str]) -> list[str]:
    """Infer mood tags identically to `server/src/db/seedMovielens.ts::inferMoods`."""
    upper_genres = {g.upper() for g in genres}
    moods: list[str] = []
    if "SCI-FI" in upper_genres or "MYSTERY" in upper_genres:
        moods.append("mind-bending")
    if "ACTION" in upper_genres or "THRILLER" in upper_genres or "CRIME" in upper_genres:
        moods.append("intense")
    if "DRAMA" in upper_genres or "ROMANCE" in upper_genres or "WAR" in upper_genres:
        moods.append("dramatic")
    if "COMEDY" in upper_genres or "ANIMATION" in upper_genres or "MUSICAL" in upper_genres:
        moods.append("fun")
    if "ADVENTURE" in upper_genres or "FANTASY" in upper_genres:
        moods.append("epic")
    if "DOCUMENTARY" in upper_genres or not moods:
        moods.append("calm")
    return moods


def _parse_title_year(raw_title: str) -> tuple[str, int]:
    match = _TITLE_YEAR_RE.match(raw_title)
    if match:
        return match.group(1).strip().upper(), int(match.group(2))
    return raw_title.strip().upper(), 2000


def _parse_genres(raw_genres: Any) -> list[str]:
    if not isinstance(raw_genres, str):
        return []
    return [
        g.strip()
        for g in raw_genres.split("|")
        if g.strip() and g.strip().lower() != "(no genres listed)"
    ]


def load_dataset_from_csv(data_dir: Path | str) -> DatasetBundle:
    """Load MovieLens CSV files into a DatasetBundle without requiring PostgreSQL."""
    root = Path(data_dir)
    movies_path = root / "movies.csv"
    ratings_path = root / "ratings.csv"
    if not movies_path.is_file():
        raise FileNotFoundError(f"Missing required CSV file: {movies_path}")
    if not ratings_path.is_file():
        raise FileNotFoundError(f"Missing required CSV file: {ratings_path}")

    raw_movies = pd.read_csv(movies_path)
    raw_ratings = pd.read_csv(ratings_path)

    tags_by_movie: dict[int, list[str]] = {}
    tags_path = root / "tags.csv"
    if tags_path.is_file():
        raw_tags = pd.read_csv(tags_path, dtype={"tag": "string"})
        for row in raw_tags.itertuples(index=False):
            tag_val = getattr(row, "tag", None)
            if tag_val is None or pd.isna(tag_val):
                continue
            cleaned = str(tag_val).strip().lower()
            if not cleaned:
                continue
            movie_id = int(getattr(row, "movieId"))
            bucket = tags_by_movie.setdefault(movie_id, [])
            if cleaned not in bucket:
                bucket.append(cleaned)

    links_by_movie: dict[int, tuple[str | None, int | None]] = {}
    links_path = root / "links.csv"
    if links_path.is_file():
        raw_links = pd.read_csv(
            links_path,
            dtype={"imdbId": "string", "tmdbId": "string"},
        )
        for row in raw_links.itertuples(index=False):
            movie_id = int(getattr(row, "movieId"))
            imdb_raw = getattr(row, "imdbId", None)
            imdb_id = (
                str(imdb_raw).strip()
                if imdb_raw is not None and not pd.isna(imdb_raw) and str(imdb_raw).strip()
                else None
            )
            tmdb_raw = getattr(row, "tmdbId", None)
            tmdb_id: int | None = None
            if tmdb_raw is not None and not pd.isna(tmdb_raw):
                tmdb_str = str(tmdb_raw).strip()
                if tmdb_str:
                    try:
                        parsed = int(float(tmdb_str))
                        if parsed > 0:
                            tmdb_id = parsed
                    except ValueError:
                        tmdb_id = None
            links_by_movie[movie_id] = (imdb_id, tmdb_id)

    movie_records: list[dict[str, Any]] = []
    for row in raw_movies.itertuples(index=False):
        movie_id = int(getattr(row, "movieId"))
        title, release_year = _parse_title_year(str(getattr(row, "title", "")))
        genres = _parse_genres(getattr(row, "genres", ""))
        tags = tags_by_movie.get(movie_id, [])
        moods = _infer_moods(genres)
        imdb_id, tmdb_id = links_by_movie.get(movie_id, (None, None))
        genre_summary = ", ".join(genres) or "Cinema"
        tag_summary = f" • Tags: {', '.join(tags[:4])}" if tags else ""
        synopsis = f"MovieLens archive feature ({release_year}) — {genre_summary}{tag_summary}."

        movie_records.append(
            {
                "id": movie_id,
                "movielens_id": movie_id,
                "tmdb_id": tmdb_id,
                "imdb_id": imdb_id,
                "media_type": "movie",
                "title": title,
                "release_year": release_year,
                "runtime_minutes": 112,
                "age_rating": "15",
                "resolution": "4K",
                "genres": genres,
                "tags": tags,
                "moods": moods,
                "synopsis": synopsis,
                "popularity_score": 0.0,
                "bayesian_avg": 0.0,
                "rating_count": 0,
                "tfidf_norm": 0.0,
            }
        )

    movies_df = (
        pd.DataFrame(movie_records, columns=MOVIES_COLUMNS)
        .sort_values(by=["id"], kind="mergesort")
        .reset_index(drop=True)
    )

    ratings_df = pd.DataFrame(
        {
            "user_id": raw_ratings["userId"].astype(np.int64),
            "movie_id": raw_ratings["movieId"].astype(np.int64),
            "rating": raw_ratings["rating"].astype(np.float64),
            "rated_at": pd.to_datetime(raw_ratings["timestamp"], unit="s", utc=True),
            "source": "movielens",
        }
    )
    ratings_df = _sort_ratings_deterministically(ratings_df)

    if ratings_df.empty:
        users_df = pd.DataFrame(columns=USERS_COLUMNS)
        users_df["created_at"] = _coerce_utc_series(users_df["created_at"])
    else:
        first_seen = ratings_df.groupby("user_id", sort=True)["rated_at"].min()
        users_df = pd.DataFrame(
            {
                "id": first_seen.index.astype(np.int64),
                "name": [f"MOVIELENS USER {int(uid)}" for uid in first_seen.index],
                "role": "user",
                "onboarding_completed": True,
                "preferred_genres": [[] for _ in range(len(first_seen))],
                "preferred_moods": [[] for _ in range(len(first_seen))],
                "is_synthetic": False,
                "created_at": first_seen.values,
            },
            columns=USERS_COLUMNS,
        )
        users_df["created_at"] = _coerce_utc_series(users_df["created_at"])

    watch_history_df = pd.DataFrame(columns=WATCH_HISTORY_COLUMNS)
    watch_history_df["progress_percent"] = _coerce_float_series(
        watch_history_df["progress_percent"]
    )
    watch_history_df["updated_at"] = _coerce_utc_series(watch_history_df["updated_at"])

    watchlist_df = pd.DataFrame(columns=WATCHLIST_COLUMNS)
    watchlist_df["added_at"] = _coerce_utc_series(watchlist_df["added_at"])

    return DatasetBundle(
        movies_df=movies_df,
        ratings_df=ratings_df,
        watch_history_df=watch_history_df,
        watchlist_df=watchlist_df,
        users_df=users_df,
    )


__all__ = [
    "DatasetBundle",
    "MOVIES_COLUMNS",
    "MOVIES_SQL",
    "RATINGS_ALL_SQL",
    "RATINGS_COLUMNS",
    "RATINGS_REAL_SQL",
    "USERS_ALL_SQL",
    "USERS_COLUMNS",
    "USERS_REAL_SQL",
    "WATCHLIST_ALL_SQL",
    "WATCHLIST_COLUMNS",
    "WATCHLIST_REAL_SQL",
    "WATCH_HISTORY_ALL_SQL",
    "WATCH_HISTORY_COLUMNS",
    "WATCH_HISTORY_REAL_SQL",
    "filter_real_records",
    "load_dataset_from_csv",
    "load_dataset_from_db",
]

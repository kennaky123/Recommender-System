# recsys/tests/test_loader.py
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pandas as pd
import pytest

from recsys.db.loader import (
    DatasetBundle,
    RATINGS_REAL_SQL,
    USERS_REAL_SQL,
    WATCH_HISTORY_REAL_SQL,
    WATCHLIST_REAL_SQL,
    filter_real_records,
    load_dataset_from_csv,
    load_dataset_from_db,
)


def test_filter_real_records_excludes_synthetic_users_and_persona_sim():
    users = pd.DataFrame([
        {"id": 1, "is_synthetic": False},
        {"id": 999, "is_synthetic": True},
    ])
    ratings = pd.DataFrame([
        {"user_id": 1, "movie_id": 10, "rating": 4.5, "source": "movielens"},
        {"user_id": 1, "movie_id": 11, "rating": 5.0, "source": "persona_sim"},
        {"user_id": 999, "movie_id": 10, "rating": 5.0, "source": "explicit_ui"},
    ])
    clean_users, clean_ratings = filter_real_records(users, ratings)
    assert list(clean_users["id"]) == [1]
    assert len(clean_ratings) == 1
    assert int(clean_ratings.iloc[0]["movie_id"]) == 10


def test_filter_real_records_handles_empty_dataframes_without_key_error():
    empty_users = pd.DataFrame(columns=["id", "is_synthetic"])
    empty_ratings = pd.DataFrame(columns=["user_id", "movie_id", "rating", "source"])
    clean_users, clean_ratings = filter_real_records(empty_users, empty_ratings)
    assert clean_users.empty
    assert clean_ratings.empty
    assert list(clean_ratings.columns) == ["user_id", "movie_id", "rating", "source"]


def test_sql_queries_enforce_synthetic_isolation_across_domain_a():
    assert "is_synthetic = FALSE" in USERS_REAL_SQL
    assert "is_synthetic = FALSE" in RATINGS_REAL_SQL
    assert "source <> 'persona_sim'" in RATINGS_REAL_SQL
    assert "ORDER BY r.rated_at ASC, r.user_id ASC, r.movie_id ASC" in RATINGS_REAL_SQL
    assert "is_synthetic = FALSE" in WATCH_HISTORY_REAL_SQL
    assert "is_synthetic = FALSE" in WATCHLIST_REAL_SQL


class _FakeCursor:
    def __init__(self, responses: list[tuple[list[str], list[tuple]]]):
        self._responses = list(responses)
        self.executed_sql: list[str] = []
        self.description: list[SimpleNamespace] = []
        self._rows: list[tuple] = []

    def execute(self, sql: str, params=None):
        self.executed_sql.append(sql)
        cols, rows = self._responses.pop(0)
        self.description = [SimpleNamespace(name=c) for c in cols]
        self._rows = rows

    def fetchall(self):
        return self._rows

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class _FakeConn:
    def __init__(self, responses):
        self.cur = _FakeCursor(responses)

    def cursor(self):
        return self.cur


def test_load_dataset_from_db_coerces_decimals_arrays_utc_and_filters_synthetic():
    t1 = datetime(2025, 1, 1, 10, 0, tzinfo=timezone.utc)
    t2 = datetime(2025, 1, 2, 10, 0, tzinfo=timezone.utc)
    conn = _FakeConn([
        # 1. users
        (
            ["id", "name", "role", "onboarding_completed", "preferred_genres", "preferred_moods", "is_synthetic", "created_at"],
            [
                (1, "CLAUDE", "user", True, ["Sci-Fi"], None, False, t1),
                (999, "SYNTH", "user", True, None, None, True, t1),
            ],
        ),
        # 2. movies
        (
            [
                "id", "movielens_id", "tmdb_id", "imdb_id", "media_type", "title",
                "release_year", "runtime_minutes", "age_rating", "resolution",
                "genres", "tags", "moods", "synopsis",
                "popularity_score", "bayesian_avg", "rating_count", "tfidf_norm",
            ],
            [
                (10, 1, 862, "0114709", "movie", "TOY STORY", 1995, 81, "PG", "8K", ["Animation"], None, ["fun"], "Toys live", 12.5, 4.1, 200, 1.0),
            ],
        ),
        # 3. ratings (contains Decimal + unsorted timestamps + leaked synthetic row to test defense-in-depth)
        (
            ["user_id", "movie_id", "rating", "rated_at", "source"],
            [
                (1, 10, Decimal("4.5"), t2, "explicit_ui"),
                (1, 10, Decimal("5.0"), t1, "persona_sim"),
                (999, 10, Decimal("5.0"), t1, "explicit_ui"),
            ],
        ),
        # 4. watch_history (contains Decimal progress_percent)
        (
            ["user_id", "movie_id", "progress_seconds", "duration_seconds", "progress_percent", "watch_count", "completed", "last_device", "last_time_bucket", "updated_at"],
            [
                (1, 10, 3000, 6000, Decimal("50.25"), 1, True, "CREW TABLET", "late_night", t2),
            ],
        ),
        # 5. user_watchlist
        (
            ["user_id", "movie_id", "added_at"],
            [(1, 10, t2)],
        ),
    ])

    bundle = load_dataset_from_db(conn, exclude_synthetic=True)
    assert isinstance(bundle, DatasetBundle)
    assert list(bundle.users_df["id"]) == [1]
    assert bundle.users_df.iloc[0]["preferred_moods"] == []
    assert bundle.movies_df.iloc[0]["tags"] == []
    assert len(bundle.ratings_df) == 1
    assert bundle.ratings_df["rating"].dtype == np.float64
    assert bundle.ratings_df.iloc[0]["rating"] == 4.5
    assert bundle.ratings_df["rated_at"].dt.tz is not None
    assert bundle.watch_history_df["progress_percent"].dtype == np.float64
    assert bundle.watch_history_df.iloc[0]["progress_percent"] == 50.25

    snap = bundle.snapshot_metadata(seed=42)
    assert snap["userCount"] == 1
    assert snap["movieCount"] == 1
    assert snap["ratingCount"] == 1
    assert snap["seed"] == 42
    assert snap["maxRatedAt"] == "2025-01-02T10:00:00+00:00"


def test_load_dataset_from_csv_parses_movielens_schema_and_sorts_temporally(tmp_path: Path):
    (tmp_path / "movies.csv").write_text(
        "movieId,title,genres\n"
        "1,Toy Story (1995),Adventure|Animation|Comedy\n"
        "2,Untitled Film,(no genres listed)\n",
        encoding="utf-8",
    )
    (tmp_path / "ratings.csv").write_text(
        "userId,movieId,rating,timestamp\n"
        "2,1,4.5,1700000200\n"
        "1,1,4.0,1700000100\n"
        "1,2,3.0,1700000100\n",
        encoding="utf-8",
    )
    (tmp_path / "tags.csv").write_text(
        "userId,movieId,tag,timestamp\n"
        "1,1,pixar,1700000150\n"
        "2,1,pixar,1700000250\n"
        "2,1,fun,1700000260\n",
        encoding="utf-8",
    )
    (tmp_path / "links.csv").write_text(
        "movieId,imdbId,tmdbId\n"
        "1,0114709,862\n"
        "2,0000002,\n",
        encoding="utf-8",
    )

    bundle = load_dataset_from_csv(tmp_path)
    assert list(bundle.movies_df["id"]) == [1, 2]
    assert bundle.movies_df.iloc[0]["title"] == "TOY STORY"
    assert int(bundle.movies_df.iloc[0]["release_year"]) == 1995
    assert bundle.movies_df.iloc[0]["genres"] == ["Adventure", "Animation", "Comedy"]
    assert set(bundle.movies_df.iloc[0]["tags"]) == {"pixar", "fun"}
    assert bundle.movies_df.iloc[1]["genres"] == []
    assert bundle.movies_df.iloc[1]["moods"] == ["calm"]

    # Temporal ordering: rated_at ASC, user_id ASC, movie_id ASC
    assert list(bundle.ratings_df["user_id"]) == [1, 1, 2]
    assert list(bundle.ratings_df["movie_id"]) == [1, 2, 1]
    assert bundle.ratings_df["rating"].dtype == np.float64
    assert list(bundle.ratings_df["source"]) == ["movielens", "movielens", "movielens"]
    assert list(bundle.users_df["id"]) == [1, 2]
    assert all(bundle.users_df["is_synthetic"] == False)  # noqa: E712
    assert bundle.watch_history_df.empty
    assert bundle.watchlist_df.empty


def test_load_dataset_from_csv_raises_clear_error_when_missing_files(tmp_path: Path):
    with pytest.raises(FileNotFoundError, match="movies.csv"):
        load_dataset_from_csv(tmp_path)


def test_load_dataset_from_csv_smoke_real_movielens_small():
    ml_dir = Path(__file__).resolve().parents[2] / "server" / "data" / "ml-latest-small"
    if not (ml_dir / "movies.csv").exists():
        pytest.skip("ml-latest-small CSV not present locally")
    bundle = load_dataset_from_csv(ml_dir)
    assert len(bundle.movies_df) >= 9700
    assert len(bundle.ratings_df) == 100836
    assert bundle.ratings_df["rated_at"].is_monotonic_increasing

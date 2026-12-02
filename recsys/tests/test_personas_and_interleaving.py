from __future__ import annotations

from pathlib import Path
from typing import Any

import pandas as pd

from recsys.config import FunkSvdConfig, RecSysConfig
from recsys.db.loader import DatasetBundle, filter_real_records
from recsys.simulation.personas import (
    PERSONA_KEYS,
    compute_context_score,
    run_persona_suite,
    sync_synthetic_personas_to_db,
)


def _make_persona_catalog_bundle() -> DatasetBundle:
    movies_rows: list[dict[str, Any]] = []
    mid = 1
    # 18 pure Sci-Fi / mind-bending (non-Comedy, runtime 118..135)
    for idx in range(18):
        movies_rows.append({
            "id": mid,
            "title": f"NEBULA PROTOCOL {idx}",
            "release_year": 2012 + (idx % 10),
            "runtime_minutes": 118 + (idx % 15),
            "age_rating": "15",
            "resolution": "8K",
            "genres": ["Sci-Fi", "Mystery"],
            "tags": ["space", "quantum", "wormhole"],
            "moods": ["mind-bending"],
            "synopsis": f"Quantum explorers unravel a deep space paradox {idx}.",
        })
        mid += 1
    # 16 short commuter films (< 95 min, Thriller/Action/Adventure)
    for idx in range(16):
        movies_rows.append({
            "id": mid,
            "title": f"QUICK EXPRESS {idx}",
            "release_year": 2016 + (idx % 6),
            "runtime_minutes": 82 + (idx % 12),
            "age_rating": "12",
            "resolution": "4K",
            "genres": ["Action", "Thriller"],
            "tags": ["fast-paced", "commute", "heist"],
            "moods": ["intense"],
            "synopsis": f"Tight fast-paced mission completed under ninety minutes {idx}.",
        })
        mid += 1
    # 16 classic Dramas (< 2005, runtime 125..140)
    for idx in range(16):
        movies_rows.append({
            "id": mid,
            "title": f"AUTUMN CHRONICLE {idx}",
            "release_year": 1978 + idx,
            "runtime_minutes": 125 + (idx % 15),
            "age_rating": "15",
            "resolution": "4K",
            "genres": ["Drama"],
            "tags": ["classic", "criterion", "character-study"],
            "moods": ["dramatic"],
            "synopsis": f"Acclaimed classic dramatic character portrait from cinema history {idx}.",
        })
        mid += 1
    # 16 family/animation comedies (MovieLens uses 'Children', mild age_rating)
    for idx in range(16):
        movies_rows.append({
            "id": mid,
            "title": f"SUNNY TOON {idx}",
            "release_year": 2008 + (idx % 12),
            "runtime_minutes": 92 + (idx % 10),
            "age_rating": "G",
            "resolution": "4K",
            "genres": ["Animation", "Comedy", "Children"],
            "tags": ["wholesome", "family", "pixar"],
            "moods": ["fun"],
            "synopsis": f"Heartwarming animated comedy adventure for the whole family {idx}.",
        })
        mid += 1
    # 10 Horror / 18+ films (must NEVER appear in family_comedy Top-10)
    for idx in range(10):
        movies_rows.append({
            "id": mid,
            "title": f"MIDNIGHT TERROR {idx}",
            "release_year": 2010 + (idx % 10),
            "runtime_minutes": 165,
            "age_rating": "18+",
            "resolution": "4K",
            "genres": ["Horror", "Romance"],
            "tags": ["gore", "slasher"],
            "moods": ["intense"],
            "synopsis": f"Gruesome haunted slasher nightmare {idx}.",
        })
        mid += 1

    # Real community users with clear genre clusters so CF + SVD + TF-IDF all work cleanly
    base_ts = pd.Timestamp("2022-01-01", tz="UTC")
    rating_rows: list[dict[str, Any]] = []
    users_rows: list[dict[str, Any]] = []
    cluster_ranges = [
        range(1, 19),
        range(19, 35),
        range(35, 51),
        range(51, 67),
        range(67, 77),
    ]
    uid = 1
    for c_idx, fav_range in enumerate(cluster_ranges):
        for rep in range(5):
            users_rows.append({
                "id": uid,
                "name": f"RealUser {uid}",
                "is_synthetic": False,
                "preferred_genres": [],
                "preferred_moods": [],
            })
            for m_id in fav_range:
                rating_rows.append({
                    "user_id": uid,
                    "movie_id": m_id,
                    "rating": 4.5 if (m_id + rep) % 2 == 0 else 5.0,
                    "rated_at": base_ts + pd.Timedelta(days=uid + m_id),
                    "source": "movielens",
                })
            # Cross-cluster lower ratings for variance
            other_range = cluster_ranges[(c_idx + 1) % len(cluster_ranges)]
            for m_id in list(other_range)[:6]:
                rating_rows.append({
                    "user_id": uid,
                    "movie_id": m_id,
                    "rating": 2.0,
                    "rated_at": base_ts + pd.Timedelta(days=200 + uid + m_id),
                    "source": "movielens",
                })
            uid += 1

    return DatasetBundle(
        movies_df=pd.DataFrame(movies_rows),
        ratings_df=pd.DataFrame(rating_rows),
        watch_history_df=pd.DataFrame(columns=["user_id", "movie_id", "progress_percent", "completed", "updated_at"]),
        watchlist_df=pd.DataFrame(columns=["user_id", "movie_id", "added_at"]),
        users_df=pd.DataFrame(users_rows),
    )


def test_compute_context_score_matches_tdd_section_3_9() -> None:
    short_movie = {"runtime_minutes": 95, "resolution": "4K", "moods": ["intense"]}
    long_movie = {"runtime_minutes": 165, "resolution": "8K", "moods": ["epic"]}
    assert abs(compute_context_score(short_movie, time_bucket="late_night", device="CREW TABLET") - 0.58) < 1e-9
    assert abs(compute_context_score(long_movie, time_bucket="late_night", device="CREW TABLET") - 0.45) < 1e-9
    assert abs(compute_context_score(long_movie, time_bucket="evening", device="CABIN DISPLAY 8K", mood="epic") - 0.68) < 1e-9


def test_run_persona_suite_passes_all_5_personas_and_isolates_synthetic_data(tmp_path: Path) -> None:
    bundle = _make_persona_catalog_bundle()
    cfg = RecSysConfig(funk_svd=FunkSvdConfig(k=8, epochs=12, patience=3))

    report = run_persona_suite(
        conn=None,
        dataset=bundle,
        cfg=cfg,
        seed=42,
        output_dir=tmp_path,
    )
    assert report.all_passed is True
    assert tuple(r.persona_key for r in report.results) == PERSONA_KEYS
    by_key = {r.persona_key: r for r in report.results}

    assert by_key["scifi_purist"].metrics["scifiOrMindBendingShare"] >= 0.70
    assert by_key["scifi_purist"].metrics["comedyCount"] == 0
    assert by_key["short_commuter"].metrics["shortRuntimeShare"] >= 0.70
    assert by_key["classic_drama_critic"].user_bias < 0.0
    assert by_key["classic_drama_critic"].mean_predicted_score < 4.95
    assert by_key["classic_drama_critic"].metrics["classicDramaShare"] >= 0.60
    assert by_key["family_comedy"].metrics["horrorOrAdultCount"] == 0
    assert by_key["cold_start_newcomer"].tier == "cold"
    assert by_key["cold_start_newcomer"].metrics["actionOrThrillerShare"] >= 0.75
    assert report.report_path is not None and report.report_path.exists()

    # Deterministic repeat run produces identical top_movie_ids
    report_repeat = run_persona_suite(conn=None, dataset=bundle, cfg=cfg, seed=42, output_dir=tmp_path)
    assert [r.top_movie_ids for r in report.results] == [r.top_movie_ids for r in report_repeat.results]


def test_sync_synthetic_personas_to_db_marks_is_synthetic_and_persona_sim() -> None:
    executed: list[tuple[str, Any]] = []

    class FakeCursor:
        def __init__(self) -> None:
            self._next_uid = 9001

        def execute(self, sql: str, params: Any = None) -> None:
            executed.append((" ".join(sql.split()), params))

        def fetchone(self) -> tuple[int]:
            uid = self._next_uid
            self._next_uid += 1
            return (uid,)

        def __enter__(self) -> FakeCursor:
            return self

        def __exit__(self, *args: object) -> bool:
            return False

    class FakeConn:
        def __init__(self) -> None:
            self.committed = False
            self.cur = FakeCursor()

        def cursor(self) -> FakeCursor:
            return self.cur

        def commit(self) -> None:
            self.committed = True

        def rollback(self) -> None:
            pass

    from recsys.simulation.personas import DEFAULT_PERSONA_SPECS

    conn = FakeConn()
    id_map = sync_synthetic_personas_to_db(
        conn,
        DEFAULT_PERSONA_SPECS,
        {"scifi_purist": [(1, 5.0), (2, 1.5)], "cold_start_newcomer": []},
    )
    assert conn.committed is True
    assert set(id_map.keys()) == set(PERSONA_KEYS)
    assert any("is_synthetic" in sql and "TRUE" in sql for sql, _ in executed)
    assert any("'persona_sim'" in sql for sql, _ in executed)

    # Confirm filter_real_records strips synthetic users & persona_sim ratings
    users_df = pd.DataFrame([
        {"id": 1, "is_synthetic": False},
        {"id": id_map["scifi_purist"], "is_synthetic": True},
    ])
    ratings_df = pd.DataFrame([
        {"user_id": 1, "movie_id": 1, "rating": 4.0, "source": "movielens"},
        {"user_id": id_map["scifi_purist"], "movie_id": 1, "rating": 5.0, "source": "persona_sim"},
    ])
    clean_u, clean_r = filter_real_records(users_df, ratings_df)
    assert list(clean_u["id"]) == [1]
    assert len(clean_r) == 1

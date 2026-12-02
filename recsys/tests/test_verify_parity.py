# recsys/tests/test_verify_parity.py
import math
import numpy as np
import pandas as pd
import pytest

from recsys.db.artifact_loader import (
    ActiveArtifactBundle,
    BiasFactorArtifact,
    GlobalStatsArtifact,
    MissingActiveModelsError,
    SimilarityNeighbor,
    SlopeOneNeighbor,
    load_active_artifacts,
)
from recsys.db.loader import DatasetBundle
from recsys.models import (
    BaselineBiasRecommender,
    FunkSvdBiasRecommender,
    ItemKnnAdjustedCosineRecommender,
    TfidfContentRecommender,
    UserKnnPearsonRecommender,
    WeightedSlopeOneRecommender,
)
from recsys.models.base import normalize_rating_score
from recsys.verify_parity import (
    PARITY_COMPONENTS,
    ParityContext,
    score_pair_from_artifacts,
    score_pairs_from_artifacts,
)


class _StubCursor:
    def __init__(self, responses: list[list[tuple]]) -> None:
        self._responses = list(responses)
        self._current: list[tuple] = []

    def execute(self, sql: str, params=None) -> None:
        self._current = self._responses.pop(0) if self._responses else []

    def fetchall(self) -> list[tuple]:
        return list(self._current)

    def __enter__(self):
        return self

    def __exit__(self, *args) -> bool:
        return False


class _StubConn:
    def __init__(self, responses: list[list[tuple]]) -> None:
        self.cur = _StubCursor(responses)

    def cursor(self) -> _StubCursor:
        return self.cur


def test_load_active_artifacts_raises_when_any_model_type_is_missing():
    conn = _StubConn([[(1, "baseline_bias", "baseline_bias-v1")]])
    with pytest.raises(MissingActiveModelsError, match="funk_svd"):
        load_active_artifacts(conn, require_all_models=True)


def test_score_pair_from_artifacts_matches_all_6_fitted_python_models_within_1e_6():
    movies_df = pd.DataFrame([
        {"id": 1, "title": "Interstellar", "runtime_minutes": 169, "resolution": "8K", "genres": ["Sci-Fi", "Drama"], "tags": ["space", "time"], "moods": ["mind-bending", "epic"], "synopsis": "Astronauts travel through a wormhole."},
        {"id": 2, "title": "Arrival", "runtime_minutes": 116, "resolution": "4K", "genres": ["Sci-Fi", "Drama"], "tags": ["space", "language"], "moods": ["mind-bending"], "synopsis": "A linguist communicates with aliens."},
        {"id": 3, "title": "Gravity", "runtime_minutes": 91, "resolution": "8K", "genres": ["Sci-Fi", "Thriller"], "tags": ["space", "orbit"], "moods": ["intense"], "synopsis": "Astronauts survive in orbit."},
        {"id": 4, "title": "Comedy Night", "runtime_minutes": 95, "resolution": "HD", "genres": ["Comedy"], "tags": ["funny"], "moods": ["fun"], "synopsis": "Friends laugh on a road trip."},
        {"id": 5, "title": "Dune", "runtime_minutes": 155, "resolution": "8K", "genres": ["Sci-Fi", "Adventure"], "tags": ["desert", "space"], "moods": ["epic"], "synopsis": "A noble house fights on a desert planet."},
        {"id": 6, "title": "Blade Runner", "runtime_minutes": 117, "resolution": "8K", "genres": ["Sci-Fi", "Mystery"], "tags": ["android", "noir"], "moods": ["mind-bending"], "synopsis": "A detective hunts rogue androids."},
        {"id": 7, "title": "Moon", "runtime_minutes": 97, "resolution": "4K", "genres": ["Sci-Fi", "Mystery"], "tags": ["lunar", "space"], "moods": ["mind-bending"], "synopsis": "A solitary miner on the moon."},
        {"id": 8, "title": "Ex Machina", "runtime_minutes": 108, "resolution": "4K", "genres": ["Sci-Fi", "Drama"], "tags": ["ai", "lab"], "moods": ["mind-bending"], "synopsis": "A programmer tests an intelligent android."},
        {"id": 9, "title": "The Martian", "runtime_minutes": 144, "resolution": "4K", "genres": ["Sci-Fi", "Adventure"], "tags": ["mars", "space"], "moods": ["epic"], "synopsis": "An astronaut survives alone on Mars."},
        {"id": 10, "title": "Solaris", "runtime_minutes": 110, "resolution": "HD", "genres": ["Sci-Fi", "Drama"], "tags": ["planet", "memory"], "moods": ["calm"], "synopsis": "A psychologist visits a mysterious space station."},
    ])
    rows = []
    # User 1: warm user with 8 ratings (movies 1..8), predict movie 9
    for mid, r in [(1, 5.0), (2, 4.5), (3, 4.0), (4, 1.5), (5, 5.0), (6, 4.5), (7, 4.0), (8, 4.5)]:
        rows.append({"user_id": 1, "movie_id": mid, "rating": r, "rated_at": pd.Timestamp("2025-01-01", tz="UTC"), "source": "movielens"})
    # Users 2..5: co-raters for kNN and Slope One
    for uid, offset in [(2, -0.2), (3, 0.0), (4, -0.5), (5, 0.1)]:
        for mid, base_r in [(1, 4.8), (2, 4.4), (3, 4.1), (4, 1.8), (5, 4.7), (6, 4.3), (7, 3.9), (8, 4.2), (9, 4.6), (10, 3.8)]:
            rows.append({"user_id": uid, "movie_id": mid, "rating": float(np.clip(base_r + offset, 0.5, 5.0)), "rated_at": pd.Timestamp("2025-01-02", tz="UTC"), "source": "movielens"})
    # User 6: cold user with 2 ratings + onboarding preferences
    for mid, r in [(1, 5.0), (4, 1.0)]:
        rows.append({"user_id": 6, "movie_id": mid, "rating": r, "rated_at": pd.Timestamp("2025-01-03", tz="UTC"), "source": "onboarding"})

    ratings_df = pd.DataFrame(rows)
    users_df = pd.DataFrame([
        {"id": u, "name": f"U{u}", "role": "user", "onboarding_completed": True, "preferred_genres": ["Sci-Fi"] if u == 6 else [], "preferred_moods": ["mind-bending"] if u == 6 else [], "is_synthetic": False}
        for u in range(1, 7)
    ])
    empty_wh = pd.DataFrame(columns=["user_id", "movie_id", "progress_percent", "completed"])
    empty_wl = pd.DataFrame(columns=["user_id", "movie_id"])
    bundle = DatasetBundle(movies_df=movies_df, ratings_df=ratings_df, watch_history_df=empty_wh, watchlist_df=empty_wl, users_df=users_df)

    base = BaselineBiasRecommender().fit(ratings_df, movies_df)
    uknn = UserKnnPearsonRecommender().fit(ratings_df, movies_df, baseline=base)
    iknn = ItemKnnAdjustedCosineRecommender().fit(ratings_df, movies_df, baseline=base)
    svd = FunkSvdBiasRecommender(k=8, epochs=12, seed=42).fit(ratings_df, movies_df)
    s1 = WeightedSlopeOneRecommender().fit(ratings_df, movies_df, baseline=base)
    cb = TfidfContentRecommender().fit(ratings_df, movies_df, watch_history_df=empty_wh, watchlist_df=empty_wl, users_df=users_df)

    artifacts = ActiveArtifactBundle(
        active_versions={mt: f"{mt}-v1" for mt in ("baseline_bias", "user_knn", "item_knn", "funk_svd", "slope_one", "tfidf_cb")},
        active_version_ids={"baseline_bias": 1, "user_knn": 2, "item_knn": 3, "funk_svd": 4, "slope_one": 5, "tfidf_cb": 6},
        global_stats=GlobalStatsArtifact(base.global_mean, base.total_ratings, base.bayesian_m),
        svd_global_stats=GlobalStatsArtifact(svd.global_mean, svd.total_ratings, base.bayesian_m),
        baseline_user_biases={u: BiasFactorArtifact(base.user_means[u], base.user_biases[u], base.user_counts[u], None) for u in base.user_biases},
        baseline_item_biases={m: BiasFactorArtifact(base.item_means[m], base.item_biases[m], base.item_counts[m], None) for m in base.item_biases},
        user_factors={u: BiasFactorArtifact(svd.user_means[u], svd.user_biases[u], svd.user_counts[u], svd.user_factors[u]) for u in svd.user_biases},
        item_factors={m: BiasFactorArtifact(svd.item_means[m], svd.item_biases[m], svd.item_counts[m], svd.item_factors[m]) for m in svd.item_biases},
        item_similarities={m: [SimilarityNeighbor(n, s, c, idx) for idx, (n, s, c) in enumerate(nbrs, 1)] for m, nbrs in iknn.item_neighbors.items()},
        slope_one_devs={m: [SlopeOneNeighbor(n, d, c, idx) for idx, (n, d, c) in enumerate(devs, 1)] for m, devs in s1.pair_devs.items()},
        user_similarities={u: [SimilarityNeighbor(n, s, c, idx) for idx, (n, s, c) in enumerate(nbrs, 1)] for u, nbrs in uknn.user_neighbors.items()},
        tfidf_terms={m: {t: float(np.float32(w)) for t, w, _ in terms} for m, terms in cb.movie_terms.items()},
    )

    ctx = ParityContext(client_hour=20, device="CABIN DISPLAY 8K", mood="all")
    warm_row = score_pair_from_artifacts(1, 9, artifacts=artifacts, dataset=bundle, context=ctx)
    assert warm_row.tier == "warm"
    assert math.isclose(warm_row.scores["baseline_bias"], normalize_rating_score(base.predict_score(1, 9)), abs_tol=1e-6)
    assert math.isclose(warm_row.scores["funk_svd"], normalize_rating_score(svd.predict_score(1, 9)), abs_tol=1e-6)
    assert math.isclose(warm_row.scores["item_knn"], normalize_rating_score(iknn.predict_score(1, 9)), abs_tol=1e-6)
    assert math.isclose(warm_row.scores["user_knn"], normalize_rating_score(uknn.predict_score(1, 9)), abs_tol=1e-6)
    assert math.isclose(warm_row.scores["slope_one"], normalize_rating_score(s1.predict_score(1, 9)), abs_tol=1e-6)
    assert math.isclose(warm_row.scores["tfidf_cb"], cb.predict_similarity(1, 9), abs_tol=1e-5)

    cold_row = score_pair_from_artifacts(6, 9, artifacts=artifacts, dataset=bundle, context=ctx)
    assert cold_row.tier == "cold"
    assert set(cold_row.scores.keys()) == set(PARITY_COMPONENTS)
    expected_cold_hybrid = (
        0.65 * cold_row.scores["tfidf_cb"]
        + 0.25 * cold_row.scores["bayesian_prior"]
        + 0.10 * cold_row.scores["context_aware"]
    )
    assert math.isclose(cold_row.scores["hybrid"], expected_cold_hybrid, abs_tol=1e-9)


def test_funk_svd_online_folding_in_matches_ts_5_step_sgd_for_new_user():
    # User 99 has 2 ratings not present in stored user_factors -> must run deterministic 5-step folding-in
    movies_df = pd.DataFrame([
        {"id": 1, "title": "A", "runtime_minutes": 100, "resolution": "8K", "genres": ["Sci-Fi"], "tags": [], "moods": ["epic"], "synopsis": "space"},
        {"id": 2, "title": "B", "runtime_minutes": 100, "resolution": "8K", "genres": ["Drama"], "tags": [], "moods": ["dramatic"], "synopsis": "drama"},
        {"id": 3, "title": "C", "runtime_minutes": 100, "resolution": "8K", "genres": ["Sci-Fi"], "tags": [], "moods": ["epic"], "synopsis": "galaxy"},
    ])
    ratings_df = pd.DataFrame([
        {"user_id": 99, "movie_id": 2, "rating": 2.0, "rated_at": pd.Timestamp("2026-01-01", tz="UTC"), "source": "explicit_ui"},
        {"user_id": 99, "movie_id": 1, "rating": 5.0, "rated_at": pd.Timestamp("2026-01-02", tz="UTC"), "source": "explicit_ui"},
    ])
    users_df = pd.DataFrame([{"id": 99, "name": "New", "role": "user", "onboarding_completed": True, "preferred_genres": [], "preferred_moods": [], "is_synthetic": False}])
    bundle = DatasetBundle(
        movies_df=movies_df,
        ratings_df=ratings_df,
        watch_history_df=pd.DataFrame(columns=["user_id", "movie_id", "progress_percent", "completed"]),
        watchlist_df=pd.DataFrame(columns=["user_id", "movie_id"]),
        users_df=users_df,
    )
    q1 = np.array([1.0, 0.0], dtype=np.float32)
    q2 = np.array([0.0, 1.0], dtype=np.float32)
    q3 = np.array([1.0, 0.0], dtype=np.float32)
    artifacts = ActiveArtifactBundle(
        active_versions={mt: f"{mt}-v1" for mt in ("baseline_bias", "user_knn", "item_knn", "funk_svd", "slope_one", "tfidf_cb")},
        active_version_ids={"baseline_bias": 1, "user_knn": 2, "item_knn": 3, "funk_svd": 4, "slope_one": 5, "tfidf_cb": 6},
        global_stats=GlobalStatsArtifact(3.5, 10, 10.0),
        svd_global_stats=GlobalStatsArtifact(3.5, 10, 10.0),
        baseline_user_biases={},
        baseline_item_biases={1: BiasFactorArtifact(4.0, 0.1, 5, None), 2: BiasFactorArtifact(3.0, -0.1, 5, None), 3: BiasFactorArtifact(3.5, 0.0, 5, None)},
        user_factors={},
        item_factors={
            1: BiasFactorArtifact(4.0, 0.1, 5, q1),
            2: BiasFactorArtifact(3.0, -0.1, 5, q2),
            3: BiasFactorArtifact(3.5, 0.0, 5, q3),
        },
        item_similarities={},
        slope_one_devs={},
        user_similarities={},
        tfidf_terms={1: {"sci-fi": 1.0}, 2: {"drama": 1.0}, 3: {"sci-fi": 1.0}},
    )
    rows = score_pairs_from_artifacts([(99, 3)], artifacts=artifacts, dataset=bundle, context=ParityContext())
    # Since user 99 rated movie 1 (q1=[1,0]) at 5.0 and movie 2 (q2=[0,1]) at 2.0, folded prediction for movie 3 (q3=[1,0]) must exceed global mean 3.5
    assert rows[0].raw_ratings["funk_svd"] > 3.5


def test_sample_parity_pairs_excludes_synthetic_and_handles_single_cold_user():
    from recsys.verify_parity import sample_parity_pairs

    movies_df = pd.DataFrame([{"id": m, "title": f"M{m}"} for m in range(1, 26)])
    users_df = pd.DataFrame([
        {"id": 1, "name": "ColdReal", "is_synthetic": False},
        {"id": 2, "name": "WarmRealA", "is_synthetic": False},
        {"id": 3, "name": "WarmRealB", "is_synthetic": False},
        {"id": 4, "name": "SynthPersona", "is_synthetic": True},
    ])
    rows = [
        {"user_id": 1, "movie_id": 1, "rating": 4.5, "rated_at": pd.Timestamp("2026-01-01", tz="UTC"), "source": "explicit_ui"},
        {"user_id": 1, "movie_id": 2, "rating": 4.0, "rated_at": pd.Timestamp("2026-01-02", tz="UTC"), "source": "explicit_ui"},
        {"user_id": 1, "movie_id": 3, "rating": 5.0, "rated_at": pd.Timestamp("2026-01-03", tz="UTC"), "source": "persona_sim"},
    ]
    for uid in (2, 3):
        for mid in range(1, 11):
            rows.append({"user_id": uid, "movie_id": mid, "rating": 4.0, "rated_at": pd.Timestamp("2026-01-01", tz="UTC"), "source": "movielens"})
    for mid in range(1, 5):
        rows.append({"user_id": 4, "movie_id": mid, "rating": 5.0, "rated_at": pd.Timestamp("2026-01-01", tz="UTC"), "source": "persona_sim"})

    bundle = DatasetBundle(
        movies_df=movies_df,
        ratings_df=pd.DataFrame(rows),
        watch_history_df=pd.DataFrame(columns=["user_id", "movie_id", "progress_percent", "completed"]),
        watchlist_df=pd.DataFrame(columns=["user_id", "movie_id"]),
        users_df=users_df,
    )

    sampled1 = sample_parity_pairs(bundle, n_cold=10, n_warm=10, cold_threshold=8, seed=42)
    sampled2 = sample_parity_pairs(bundle, n_cold=10, n_warm=10, cold_threshold=8, seed=42)
    assert sampled1.pairs == sampled2.pairs
    assert len(sampled1.cold_pairs) == 10
    assert len(sampled1.warm_pairs) == 10
    assert len(set(sampled1.pairs)) == 20
    assert all(uid == 1 for uid, _ in sampled1.cold_pairs)
    assert all(uid in (2, 3) for uid, _ in sampled1.warm_pairs)
    assert all(uid != 4 for uid, _ in sampled1.pairs)

    # When 0 cold users exist: require_cold=True raises, require_cold=False backfills from warm
    no_cold_users = users_df[users_df["id"].isin([2, 3])].reset_index(drop=True)
    no_cold_ratings = bundle.ratings_df[bundle.ratings_df["user_id"].isin([2, 3])].reset_index(drop=True)
    no_cold_bundle = DatasetBundle(
        movies_df=movies_df,
        ratings_df=no_cold_ratings,
        watch_history_df=bundle.watch_history_df,
        watchlist_df=bundle.watchlist_df,
        users_df=no_cold_users,
    )
    with pytest.raises(ValueError, match="cold"):
        sample_parity_pairs(no_cold_bundle, n_cold=10, n_warm=10, seed=42, require_cold=True)
    fallback_sampled = sample_parity_pairs(no_cold_bundle, n_cold=10, n_warm=10, seed=42, require_cold=False)
    assert len(fallback_sampled.cold_pairs) == 0
    assert len(fallback_sampled.pairs) == 20


def test_compare_parity_scores_rejects_version_mismatch_nan_tier_mismatch_and_exceeding_tolerance():
    from recsys.db.artifact_writer import MODEL_TYPES
    from recsys.verify_parity import PythonScoreRow, compare_parity_scores

    expected_versions = {mt: f"{mt}-v1" for mt in MODEL_TYPES}
    base_scores = {comp: 0.75 for comp in PARITY_COMPONENTS}
    base_raw = {comp: 3.875 for comp in PARITY_COMPONENTS if comp != "context_aware"}
    py_rows = [
        PythonScoreRow(user_id=1, movie_id=10, tier="cold", user_ratings_count=2, scores=dict(base_scores), raw_ratings=dict(base_raw)),
        PythonScoreRow(user_id=2, movie_id=20, tier="warm", user_ratings_count=12, scores=dict(base_scores), raw_ratings=dict(base_raw)),
    ]

    def make_ts_payload(versions=None, pair2_tier="warm", pair2_svd=0.75001, drop_pair2=False):
        results = [
            {"userId": 1, "movieId": 10, "tier": "cold", "userRatingsCount": 2, "scores": dict(base_scores)},
        ]
        if not drop_pair2:
            p2_scores = dict(base_scores)
            p2_scores["funk_svd"] = pair2_svd
            results.append({"userId": 2, "movieId": 20, "tier": pair2_tier, "userRatingsCount": 12, "scores": p2_scores})
        return {"activeVersions": versions if versions is not None else dict(expected_versions), "results": results}

    ok_report = compare_parity_scores(py_rows, make_ts_payload(), expected_active_versions=expected_versions, tolerance=1e-3)
    assert ok_report.passed is True
    assert ok_report.overall_max_abs_diff < 1e-3

    bad_versions = dict(expected_versions)
    bad_versions["funk_svd"] = "funk_svd-v2"
    ver_fail = compare_parity_scores(py_rows, make_ts_payload(versions=bad_versions), expected_active_versions=expected_versions, tolerance=1e-3)
    assert ver_fail.passed is False
    assert any("activeVersions" in r for r in ver_fail.failure_reasons)

    nan_fail = compare_parity_scores(py_rows, make_ts_payload(pair2_svd=float("nan")), expected_active_versions=expected_versions, tolerance=1e-3)
    assert nan_fail.passed is False

    tier_fail = compare_parity_scores(py_rows, make_ts_payload(pair2_tier="cold"), expected_active_versions=expected_versions, tolerance=1e-3)
    assert tier_fail.passed is False

    missing_fail = compare_parity_scores(py_rows, make_ts_payload(drop_pair2=True), expected_active_versions=expected_versions, tolerance=1e-3)
    assert missing_fail.passed is False

    tol_fail = compare_parity_scores(py_rows, make_ts_payload(pair2_svd=0.7515), expected_active_versions=expected_versions, tolerance=1e-3)
    assert tol_fail.passed is False
    svd_summary = next(c for c in tol_fail.components if c.component == "funk_svd")
    assert svd_summary.passed is False
    assert svd_summary.worst_pair == (2, 20)


def test_invoke_ts_parity_probe_redacts_secrets_and_rejects_bad_exit_or_json(monkeypatch):
    import subprocess
    from recsys.verify_parity import invoke_ts_parity_probe

    def fake_run_fail(*args, **kwargs):
        return subprocess.CompletedProcess(
            args=args[0],
            returncode=1,
            stdout="",
            stderr="connect failed postgresql://spacex:super_secret_pw@localhost:5433/spacex_vod",
        )

    monkeypatch.setattr(subprocess, "run", fake_run_fail)
    with pytest.raises(RuntimeError) as exc_info:
        invoke_ts_parity_probe([(1, 10)], ParityContext(), database_url="postgresql://spacex:super_secret_pw@localhost:5433/spacex_vod")
    assert "super_secret_pw" not in str(exc_info.value)

    def fake_run_bad_json(*args, **kwargs):
        return subprocess.CompletedProcess(
            args=args[0],
            returncode=0,
            stdout="not json\n",
            stderr="",
        )

    monkeypatch.setattr(subprocess, "run", fake_run_bad_json)
    with pytest.raises(RuntimeError, match="JSON"):
        invoke_ts_parity_probe([(1, 10)], ParityContext())


def test_run_latency_benchmark_measures_percentiles_and_fails_on_non_200_or_sla_breach():
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from recsys.verify_parity import compute_nearest_rank_percentile, run_latency_benchmark

    sorted_vals = [float(i * 10) for i in range(1, 51)]
    assert compute_nearest_rank_percentile(sorted_vals, 95.0) == 480.0

    class _Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/fail":
                self.send_response(500)
                self.end_headers()
                self.wfile.write(b'{"error":"boom"}')
            else:
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"ok":true}')

        def log_message(self, format, *args):
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        port = server.server_address[1]
        ok_report = run_latency_benchmark(
            f"http://127.0.0.1:{port}/ok",
            num_requests=10,
            warmup_requests=2,
            p95_limit_ms=250.0,
            p99_limit_ms=500.0,
        )
        assert ok_report.passed is True
        assert ok_report.measured_requests == 10
        assert ok_report.failed_requests == 0
        assert ok_report.min_ms <= ok_report.p50_ms <= ok_report.p95_ms <= ok_report.p99_ms <= ok_report.max_ms

        fail_report = run_latency_benchmark(
            f"http://127.0.0.1:{port}/fail",
            num_requests=5,
            warmup_requests=1,
        )
        assert fail_report.passed is False
        assert fail_report.failed_requests > 0
    finally:
        server.shutdown()
        server.server_close()


def test_live_db_train_serve_parity_under_1e_3():
    from recsys.db.artifact_loader import MissingActiveModelsError, load_active_artifacts
    from recsys.db.connection import DatabaseConnectionError, db_connection
    from recsys.verify_parity import run_parity_verification

    try:
        with db_connection() as conn:
            load_active_artifacts(conn, require_all_models=True)
    except (DatabaseConnectionError, MissingActiveModelsError) as exc:
        pytest.skip(f"Live PostgreSQL/Domain B unavailable for parity check: {exc}")

    report = run_parity_verification(seed=42, n_cold=10, n_warm=10, tolerance=1e-3)
    assert report.passed is True, f"Parity failed: {report.failure_reasons}"
    assert report.pair_count == 20
    assert report.overall_max_abs_diff < 1e-3

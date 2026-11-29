# recsys/tests/test_svd_and_tfidf.py
import math
import numpy as np
import pandas as pd
import pytest

from recsys.config import load_config
from recsys.models.base import normalize_rating_score
from recsys.models.funk_svd import FunkSvdBiasRecommender
from recsys.models.tfidf_cb import TfidfContentRecommender, tokenize_text


def test_funk_svd_deterministic_and_converges():
    rng = np.random.default_rng(42)
    rows = [
        {
            "user_id": u,
            "movie_id": m,
            "rating": float(
                np.clip(
                    3.0 + (u % 2) * 1.5 - (m % 2) * 0.8 + rng.normal(0, 0.1),
                    0.5,
                    5.0,
                )
            ),
        }
        for u in range(1, 21)
        for m in range(1, 16)
    ]
    ratings = pd.DataFrame(rows)
    movies = pd.DataFrame([{"id": m} for m in range(1, 16)])

    m1 = FunkSvdBiasRecommender(k=8, epochs=15, seed=42).fit(ratings, movies)
    m2 = FunkSvdBiasRecommender(k=8, epochs=15, seed=42).fit(ratings, movies)

    assert np.allclose(m1.user_factors[1], m2.user_factors[1])
    assert np.allclose(m1.item_factors[1], m2.item_factors[1])
    assert m1.user_factors[1].dtype == np.float32
    assert m1.user_factors[1].shape == (8,)
    assert m1.item_factors[1].dtype == np.float32
    assert m1.item_factors[1].shape == (8,)
    assert m1.train_rmse_history[-1] < m1.train_rmse_history[0]
    assert 0.5 <= m1.predict_score(1, 1) <= 5.0

    cfg = load_config(env={}, load_dotenv_files=False)
    default_model = FunkSvdBiasRecommender.from_config(cfg.funk_svd, seed=cfg.seed)
    assert default_model.model_type == "funk_svd"
    assert default_model.get_hyperparams() == cfg.get_model_hyperparams("funk_svd")


def test_funk_svd_single_step_matches_exact_tdd_sgd_equations():
    ratings = pd.DataFrame([
        {"user_id": 1, "movie_id": 10, "rating": 5.0},
        {"user_id": 1, "movie_id": 20, "rating": 2.0},
        {"user_id": 2, "movie_id": 10, "rating": 3.0},
    ])
    movies = pd.DataFrame([{"id": 10}, {"id": 20}])

    lr, reg, k, init_std, seed = 0.01, 0.02, 4, 0.05, 7
    model = FunkSvdBiasRecommender(
        k=k,
        lr=lr,
        reg=reg,
        epochs=1,
        patience=3,
        val_ratio=0.0,
        init_std=init_std,
        seed=seed,
        batch_size=1,
    ).fit(ratings, movies)

    # Exact reproduction of TDD §3.4 initialization and SGD order
    ref_rng = np.random.default_rng(seed)
    p_ref = ref_rng.normal(0.0, init_std, size=(2, k)).astype(np.float64)
    q_ref = ref_rng.normal(0.0, init_std, size=(2, k)).astype(np.float64)
    bu_ref = np.zeros(2, dtype=np.float64)
    bi_ref = np.zeros(2, dtype=np.float64)
    mu = (5.0 + 2.0 + 3.0) / 3.0
    order = ref_rng.permutation(3)
    samples = [(0, 0, 5.0), (0, 1, 2.0), (1, 0, 3.0)]

    for idx in order:
        ui, mi, r = samples[int(idx)]
        pred = mu + bu_ref[ui] + bi_ref[mi] + float(np.dot(p_ref[ui], q_ref[mi]))
        err = r - pred
        bu_ref[ui] += lr * (err - reg * bu_ref[ui])
        bi_ref[mi] += lr * (err - reg * bi_ref[mi])
        p_old = p_ref[ui].copy()
        p_ref[ui] += lr * (err * q_ref[mi] - reg * p_old)
        q_ref[mi] += lr * (err * p_old - reg * q_ref[mi])

    assert math.isclose(model.global_mean, mu, abs_tol=1e-9)
    assert math.isclose(model.user_biases[1], float(bu_ref[0]), abs_tol=1e-9)
    assert math.isclose(model.user_biases[2], float(bu_ref[1]), abs_tol=1e-9)
    assert math.isclose(model.item_biases[10], float(bi_ref[0]), abs_tol=1e-9)
    assert math.isclose(model.item_biases[20], float(bi_ref[1]), abs_tol=1e-9)
    assert np.allclose(model.user_factors[1], p_ref[0].astype(np.float32), atol=1e-6)
    assert np.allclose(model.item_factors[10], q_ref[0].astype(np.float32), atol=1e-6)


def test_funk_svd_early_stopping_val_only_zeroing_and_edge_cases():
    unfitted = FunkSvdBiasRecommender()
    with pytest.raises(RuntimeError, match="must be fitted"):
        unfitted.predict_score(1, 1)

    with pytest.raises(ValueError):
        FunkSvdBiasRecommender(k=0)
    with pytest.raises(ValueError):
        FunkSvdBiasRecommender(lr=0.0)
    with pytest.raises(ValueError):
        FunkSvdBiasRecommender(reg=-0.1)
    with pytest.raises(ValueError):
        FunkSvdBiasRecommender(val_ratio=1.0)
    with pytest.raises(ValueError):
        FunkSvdBiasRecommender(patience=0)
    with pytest.raises(ValueError):
        FunkSvdBiasRecommender(batch_size=0)

    empty_ratings = pd.DataFrame(columns=["user_id", "movie_id", "rating"])
    empty_model = FunkSvdBiasRecommender(k=4).fit(empty_ratings, pd.DataFrame([{"id": 1}]))
    assert empty_model.total_ratings == 0
    assert empty_model.global_mean == 3.0
    assert empty_model.predict_score(1, 1) == 3.0

    # Duplicate (user_id, movie_id) keeps last rating
    dup_ratings = pd.DataFrame([
        {"user_id": 1, "movie_id": 1, "rating": 1.0},
        {"user_id": 1, "movie_id": 1, "rating": 5.0},
    ])
    dup_model = FunkSvdBiasRecommender(k=4, epochs=2, val_ratio=0.1).fit(
        dup_ratings, pd.DataFrame([{"id": 1}])
    )
    assert dup_model.total_ratings == 1
    assert dup_model.global_mean == 5.0

    # User 99 has 1 rating that lands in validation split -> must be zeroed (no init noise)
    base_rows = [
        {"user_id": u, "movie_id": m, "rating": 4.0 if (u + m) % 2 == 0 else 2.5}
        for u in range(1, 6)
        for m in range(1, 5)
    ]
    base_rows.append({"user_id": 99, "movie_id": 99, "rating": 4.5})
    # Pick seed where index 20 (user 99, movie 99) lands in first 2 validation positions
    found_val_only = False
    for probe_seed in range(100):
        perm = np.random.default_rng(probe_seed).permutation(len(base_rows))
        if 20 in perm[:2]:
            found_val_only = True
            val_model = FunkSvdBiasRecommender(
                k=4, epochs=5, patience=1, val_ratio=0.10, seed=probe_seed, batch_size=4
            ).fit(
                pd.DataFrame(base_rows),
                pd.DataFrame([{"id": m} for m in list(range(1, 5)) + [99]]),
            )
            assert val_model.user_biases[99] == 0.0
            assert np.allclose(val_model.user_factors[99], np.zeros(4, dtype=np.float32))
            assert val_model.item_biases[99] == 0.0
            assert np.allclose(val_model.item_factors[99], np.zeros(4, dtype=np.float32))
            break
    assert found_val_only

    # Unseen user / item fallback & finite explosion guard
    assert math.isclose(
        val_model.predict_score(8888, 8888), val_model.global_mean, abs_tol=1e-6
    )

    with pytest.raises(ValueError, match="non-finite"):
        FunkSvdBiasRecommender(k=4, lr=1e6, epochs=5, val_ratio=0.0, batch_size=1).fit(
            pd.DataFrame(base_rows),
            pd.DataFrame([{"id": m} for m in range(1, 5)]),
        )



def test_tfidf_cb_top40_l2_normalized_and_negative_feedback():
    movies = pd.DataFrame([
        {
            "id": 1,
            "title": "Interstellar",
            "genres": ["Sci-Fi", "Drama"],
            "tags": ["space", "time"],
            "synopsis": "Astronauts travel through a wormhole in space.",
        },
        {
            "id": 2,
            "title": "Arrival",
            "genres": ["Sci-Fi"],
            "tags": ["linguistics", "space"],
            "synopsis": "A linguist communicates with alien spacecraft.",
        },
        {
            "id": 3,
            "title": "Dumb Comedy",
            "genres": ["Comedy"],
            "tags": ["slapstick"],
            "synopsis": "Funny friends on a chaotic road trip.",
        },
    ])
    ratings = pd.DataFrame([
        {"user_id": 1, "movie_id": 1, "rating": 5.0},
        {"user_id": 1, "movie_id": 3, "rating": 1.0},
    ])
    cb = TfidfContentRecommender(top_terms=40).fit(ratings, movies)

    norm_1 = math.sqrt(sum(w * w for _, w, _ in cb.movie_terms[1]))
    assert math.isclose(norm_1, 1.0, rel_tol=1e-4)
    assert math.isclose(cb.movie_tfidf_norms[1], 1.0, rel_tol=1e-4)
    assert len(cb.movie_terms[1]) <= 40
    assert all(
        sf in {"genre", "tag", "title", "synopsis"}
        for _, _, sf in cb.movie_terms[1]
    )
    assert cb.compute_item_similarity(1, 2) > 0.0
    assert cb.predict_similarity(1, 2) > 0.5 > cb.predict_similarity(1, 3)
    assert math.isclose(
        normalize_rating_score(cb.predict_score(1, 2)),
        cb.predict_similarity(1, 2),
        abs_tol=1e-9,
    )


def test_tfidf_cb_field_weights_source_field_priority_top_k_and_ubiquitous_filter():
    tokens = tokenize_text("Sci-Fi: A Mind-Bending 2001 Odyssey!")
    assert tokens == ["sci-fi", "mind-bending", "2001", "odyssey"]

    # 3 movies: "common" appears in all 3 (df=N -> idf=0); movie 1 has >50 unique terms
    extra_words = " ".join(f"uniqueterm{i:02d}" for i in range(55))
    movies = pd.DataFrame([
        {
            "id": 1,
            "title": "Starlight",
            "genres": ["Action", "Starlight"],
            "tags": ["starlight"],
            "synopsis": f"common {extra_words}",
        },
        {
            "id": 2,
            "title": "Comedy Hour",
            "genres": ["Comedy"],
            "tags": ["funny"],
            "synopsis": "common lighthearted laughs",
        },
        {
            "id": 3,
            "title": "Drama Story",
            "genres": ["Drama"],
            "tags": ["emotional"],
            "synopsis": "common quiet reflection",
        },
    ])
    ratings = pd.DataFrame([{"user_id": 1, "movie_id": 1, "rating": 5.0}])
    cb = TfidfContentRecommender(top_terms=40).fit(ratings, movies)

    terms_1 = cb.movie_terms[1]
    term_names_1 = [t for t, _, _ in terms_1]
    assert len(terms_1) == 40
    assert len(set(term_names_1)) == 40
    assert "common" not in term_names_1
    assert math.isclose(
        math.sqrt(sum(w * w for _, w, _ in terms_1)), 1.0, rel_tol=1e-4
    )

    # "starlight" appears in genre (2.5), tag (2.0), title (2.0) -> source_field='genre'
    sf_by_term = {t: sf for t, _, sf in terms_1}
    assert sf_by_term["starlight"] == "genre"

    # Exact smoothed IDF = log((3 + 1) / (1 + 1)) = log(2) for unique terms in movie 1
    assert math.isclose(cb.idf_weights["starlight"], math.log(4.0 / 2.0), abs_tol=1e-9)
    assert cb.idf_weights["common"] == 0.0


def test_tfidf_cb_all_four_user_signals_onboarding_threshold_and_missing_metadata():
    movies = pd.DataFrame([
        {"id": 1, "title": "Orbital", "genres": ["Sci-Fi"], "moods": ["mind-bending"]},
        {"id": 2, "title": "Cosmos", "genres": ["Sci-Fi"], "moods": ["mind-bending"]},
        {"id": 3, "title": "Heist", "genres": ["Action"], "moods": ["intense"]},
        {"id": 4, "title": "Slapstick", "genres": ["Comedy"], "moods": ["fun"]},
        {"id": 5, "title": "Mystery Box", "genres": ["Mystery"], "moods": ["calm"]},
        {"id": 6, "title": "Noir", "genres": ["Crime"], "moods": ["dramatic"]},
        {"id": 7, "title": None, "genres": None, "tags": None, "synopsis": np.nan},
    ])
    ratings = pd.DataFrame([
        # User 20 (warm >= 5 explicit ratings): onboarding Sci-Fi MUST be ignored
        {"user_id": 20, "movie_id": 3, "rating": 4.5},
        {"user_id": 20, "movie_id": 4, "rating": 4.5},
        {"user_id": 20, "movie_id": 5, "rating": 4.0},
        {"user_id": 20, "movie_id": 6, "rating": 4.0},
        {"user_id": 20, "movie_id": 1, "rating": 1.0},
    ])
    watch_history = pd.DataFrame([
        # User 10 watched movie 1 >= 50% (positive) and movie 4 only 25% incomplete (ignored)
        {"user_id": 10, "movie_id": 1, "progress_percent": 55.0, "completed": False},
        {"user_id": 10, "movie_id": 4, "progress_percent": 25.0, "completed": False},
        # User 11 completed movie 3 even with low progress_percent field
        {"user_id": 11, "movie_id": 3, "progress_percent": 10.0, "completed": True},
    ])
    watchlist = pd.DataFrame([
        {"user_id": 12, "movie_id": 3},
    ])
    users = pd.DataFrame([
        {"id": 13, "preferred_genres": ["Sci-Fi"], "preferred_moods": ["mind-bending"]},
        {"id": 20, "preferred_genres": ["Sci-Fi"], "preferred_moods": ["mind-bending"]},
    ])

    unfitted = TfidfContentRecommender()
    with pytest.raises(RuntimeError, match="must be fitted"):
        unfitted.predict_similarity(10, 1)
    with pytest.raises(ValueError):
        TfidfContentRecommender(top_terms=0)

    cb = TfidfContentRecommender(top_terms=40).fit(
        ratings,
        movies,
        watch_history_df=watch_history,
        watchlist_df=watchlist,
        users_df=users,
    )

    # Watch history >=50% boosts Sci-Fi (2), <50% incomplete ignored on Comedy (4)
    assert cb.predict_similarity(10, 2) > 0.5
    assert math.isclose(cb.predict_similarity(10, 4), 0.5, abs_tol=1e-9)
    # Completed=True watch history & Watchlist boost Action (3)
    assert cb.predict_similarity(11, 3) > 0.5
    assert cb.predict_similarity(12, 3) > 0.5
    # Cold onboarding user 13 (0 ratings < 5) matches Sci-Fi (1, 2) > 0.5
    assert cb.predict_similarity(13, 1) > 0.5
    # Warm user 20 (5 ratings >= 5) ignores onboarding Sci-Fi and rated movie 1 = 1.0 -> negative for movie 2
    assert cb.predict_similarity(20, 2) < 0.5
    # Missing metadata movie 7 and unknown user 999 -> neutral 0.5 (score 2.75)
    assert math.isclose(cb.movie_tfidf_norms[7], 0.0, abs_tol=1e-9)
    assert math.isclose(cb.predict_similarity(13, 7), 0.5, abs_tol=1e-9)
    assert math.isclose(cb.predict_similarity(999, 1), 0.5, abs_tol=1e-9)
    assert math.isclose(cb.predict_score(999, 1), 2.75, abs_tol=1e-9)

    cfg = load_config(env={}, load_dotenv_files=False)
    assert cb.get_hyperparams() == cfg.get_model_hyperparams("tfidf_cb")


import time
from pathlib import Path
from recsys.db.loader import load_dataset_from_csv


def test_models_package_reexports_funk_svd_and_tfidf_with_config_parity():
    from recsys.models import (
        FunkSvdBiasRecommender as PkgFunkSvd,
        TfidfContentRecommender as PkgTfidf,
    )

    cfg = load_config(env={}, load_dotenv_files=False)
    svd = PkgFunkSvd.from_config(cfg.funk_svd, seed=cfg.seed)
    cb = PkgTfidf.from_config(cfg.tfidf_cb)

    assert svd.model_type == "funk_svd"
    assert cb.model_type == "tfidf_cb"
    assert svd.get_hyperparams() == cfg.get_model_hyperparams("funk_svd")
    assert cb.get_hyperparams() == cfg.get_model_hyperparams("tfidf_cb")


def test_svd_and_tfidf_smoke_real_movielens_100k_under_budget():
    ml_dir = Path(__file__).resolve().parents[2] / "server" / "data" / "ml-latest-small"
    if not (ml_dir / "movies.csv").exists():
        pytest.skip("ml-latest-small CSV not present locally")

    bundle = load_dataset_from_csv(ml_dir)
    cfg = load_config(env={}, load_dotenv_files=False)

    t0 = time.perf_counter()
    svd = FunkSvdBiasRecommender.from_config(cfg.funk_svd, seed=cfg.seed).fit(
        bundle.ratings_df, bundle.movies_df
    )
    cb = TfidfContentRecommender.from_config(cfg.tfidf_cb).fit(
        bundle.ratings_df,
        bundle.movies_df,
        watch_history_df=bundle.watch_history_df,
        watchlist_df=bundle.watchlist_df,
        users_df=bundle.users_df,
    )
    elapsed = time.perf_counter() - t0
    assert elapsed < 15.0

    # Funk SVD invariants for Domain B persistence
    assert len(svd.user_factors) == 610
    assert len(svd.item_factors) > 9000
    assert svd.train_rmse_history[-1] < svd.train_rmse_history[0]
    for vec in svd.user_factors.values():
        assert vec.dtype == np.float32 and vec.shape == (32,) and np.all(np.isfinite(vec))
    for vec in svd.item_factors.values():
        assert vec.dtype == np.float32 and vec.shape == (32,) and np.all(np.isfinite(vec))

    svd_top10 = svd.recommend_top_k(user_id=1, k=10)
    assert len(svd_top10) == 10
    assert len({mid for mid, _ in svd_top10}) == 10
    assert all(0.5 <= score <= 5.0 for _, score in svd_top10)

    # TF-IDF invariants for Domain B persistence
    assert len(cb.movie_terms) > 9000
    for mid, terms in cb.movie_terms.items():
        if not terms:
            continue
        assert len(terms) <= 40
        assert len({t for t, _, _ in terms}) == len(terms)
        assert all(sf in {"genre", "tag", "title", "synopsis"} for _, _, sf in terms)
        assert "movielens" not in {t for t, _, _ in terms}
        norm = math.sqrt(sum(w * w for _, w, _ in terms))
        assert math.isclose(norm, 1.0, rel_tol=1e-4)

    cb_top10 = cb.recommend_top_k(user_id=1, k=10)
    assert len(cb_top10) == 10
    assert len({mid for mid, _ in cb_top10}) == 10
    assert all(0.5 <= score <= 5.0 for _, score in cb_top10)

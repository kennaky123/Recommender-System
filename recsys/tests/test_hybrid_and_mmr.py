# recsys/tests/test_hybrid_and_mmr.py
import math
import numpy as np
import pandas as pd
import pytest

from recsys.config import HybridConfig
from recsys.models import (
    BaselineBiasRecommender,
    BordaHybridRecommender,
    FunkSvdBiasRecommender,
    ItemKnnAdjustedCosineRecommender,
    MmrReranker,
    SwitchingHybridRecommender,
    TfidfContentRecommender,
    UserKnnPearsonRecommender,
    WeightedHybridRecommender,
    extract_primary_genres,
)
from recsys.models.base import normalize_rating_score
from recsys.models.hybrid import tfidf_cosine_similarity


def _make_hybrid_fixture():
    movies_df = pd.DataFrame([
        {"id": 1, "title": "Interstellar", "genres": ["Sci-Fi", "Drama"], "tags": ["space", "wormhole"], "synopsis": "Astronauts travel through a wormhole in space."},
        {"id": 2, "title": "Arrival", "genres": ["Sci-Fi", "Drama"], "tags": ["space", "alien"], "synopsis": "A linguist decodes alien spacecraft language."},
        {"id": 3, "title": "Gravity", "genres": ["Sci-Fi", "Thriller"], "tags": ["space", "orbit"], "synopsis": "Astronauts survive disaster in low orbit."},
        {"id": 4, "title": "Dune", "genres": ["Sci-Fi", "Adventure"], "tags": ["desert", "space"], "synopsis": "A noble house fights for control of desert spice."},
        {"id": 5, "title": "Moon", "genres": ["Sci-Fi", "Mystery"], "tags": ["lunar", "clone"], "synopsis": "A lone astronaut mines helium on the moon."},
        {"id": 6, "title": "Ex Machina", "genres": ["Sci-Fi", "Thriller"], "tags": ["ai", "robot"], "synopsis": "A programmer tests an intelligent android in isolation."},
        {"id": 7, "title": "Blade Runner", "genres": ["Sci-Fi", "Mystery"], "tags": ["android", "noir"], "synopsis": "A detective tracks rogue android replicants."},
        {"id": 8, "title": "The Martian", "genres": ["Sci-Fi", "Adventure"], "tags": ["mars", "space"], "synopsis": "An astronaut survives alone on Mars using science."},
        {"id": 9, "title": "Solaris", "genres": ["Sci-Fi", "Drama"], "tags": ["station", "memory"], "synopsis": "A psychologist visits a space station orbiting an ocean planet."},
        {"id": 10, "title": "Superbad", "genres": ["Comedy"], "tags": ["funny", "party"], "synopsis": "Teenage friends search for laughs at a party."},
        {"id": 11, "title": "The Godfather", "genres": ["Drama", "Crime"], "tags": ["mafia", "family"], "synopsis": "An aging patriarch transfers control of a crime empire."},
        {"id": 12, "title": "Whiplash", "genres": ["Drama", "Music"], "tags": ["jazz", "drums"], "synopsis": "A young drummer endures an intense music conservatory teacher."},
    ])
    rows = []
    # User 1: 7 ratings -> cold tier (< 8)
    for mid, r in [(1, 5.0), (2, 4.5), (3, 4.5), (4, 4.0), (5, 4.5), (6, 4.0), (10, 1.5)]:
        rows.append({"user_id": 1, "movie_id": mid, "rating": r})
    # User 2: 8 ratings -> warm tier (>= 8)
    for mid, r in [(1, 5.0), (2, 4.5), (3, 4.0), (4, 4.5), (5, 4.0), (6, 4.5), (7, 4.5), (10, 1.5)]:
        rows.append({"user_id": 2, "movie_id": mid, "rating": r})
    # Peers for CF signals
    for uid, delta in [(3, -0.2), (4, 0.0), (5, -0.4), (6, 0.1)]:
        for mid, base_r in [(1, 4.8), (2, 4.6), (3, 4.2), (4, 4.4), (5, 4.1), (6, 4.3), (7, 4.5), (8, 4.7), (9, 4.4), (10, 1.8), (11, 4.6), (12, 4.2)]:
            rows.append({"user_id": uid, "movie_id": mid, "rating": float(max(0.5, min(5.0, base_r + delta)))})
    return pd.DataFrame(rows), movies_df


def test_mmr_reranker_penalizes_duplicates_enforces_max2_genre_and_never_stalls():
    reranker = MmrReranker()
    # MMR(2) = 0.75*0.90 - 0.25*1.0 = 0.425 < MMR(3) = 0.75*0.85 - 0.25*0.0 = 0.6375
    ranked = reranker.rerank(
        [(1, 0.95), (2, 0.90), (3, 0.85)],
        {1: {"wormhole": 1.0}, 2: {"wormhole": 1.0}, 3: {"jazz": 1.0}},
        limit=3,
        lambda_rel=0.75,
        primary_genres={1: "Sci-Fi", 2: "Thriller", 3: "Drama"},
    )
    assert [mid for mid, _ in ranked] == [1, 3, 2]

    # Max 2 consecutive primary genre when alternatives exist
    genre_pool = [(i, 0.95 - i * 0.02) for i in range(1, 7)]
    genre_map = {1: "Action", 2: "Action", 3: "Action", 4: "Action", 5: "Drama", 6: "Drama"}
    vecs = {i: ({"action": 1.0} if i <= 4 else {"drama": 1.0}) for i in range(1, 7)}
    diversified = reranker.rerank(genre_pool, vecs, limit=6, lambda_rel=0.75, primary_genres=genre_map)
    assert len(diversified) == 6
    for idx in range(2, len(diversified)):
        g0 = genre_map[diversified[idx - 2][0]]
        g1 = genre_map[diversified[idx - 1][0]]
        g2 = genre_map[diversified[idx][0]]
        assert not (g0 == g1 == g2)

    # Homogeneous pool + empty TF-IDF + duplicate movie_id must not stall or emit NaN
    homo = reranker.rerank(
        [(1, 0.9), (1, 0.4), (2, 0.85), (3, 0.8), (4, 0.75)],
        {1: {}, 2: {}, 3: {}, 4: {}},
        limit=5,
        lambda_rel=0.75,
        primary_genres={1: "Sci-Fi", 2: "Sci-Fi", 3: "Sci-Fi", 4: "Sci-Fi"},
    )
    assert [mid for mid, _ in homo] == [1, 2, 3, 4]
    assert math.isclose(homo[0][1], 0.9)

    with pytest.raises(ValueError):
        reranker.rerank([(1, 0.5)], {}, limit=1, lambda_rel=1.5)


def test_switching_hybrid_boundary_7_vs_8_matches_exact_tdd_weights_and_reuses_models():
    ratings_df, movies_df = _make_hybrid_fixture()
    base = BaselineBiasRecommender().fit(ratings_df, movies_df)
    svd = FunkSvdBiasRecommender(k=8, epochs=10, seed=42).fit(ratings_df, movies_df)
    iknn = ItemKnnAdjustedCosineRecommender().fit(ratings_df, movies_df, baseline=base)
    uknn = UserKnnPearsonRecommender().fit(ratings_df, movies_df, baseline=base)
    cb = TfidfContentRecommender().fit(ratings_df, movies_df)

    sw = SwitchingHybridRecommender(use_mmr=False).fit(
        ratings_df, movies_df, baseline=base, funk_svd=svd, item_knn=iknn, user_knn=uknn, tfidf_cb=cb
    )
    assert sw.model_type == "switching_hybrid"
    assert sw.resolve_tier(1) == "cold"   # 7 ratings < 8
    assert sw.resolve_tier(2) == "warm"   # 8 ratings >= 8

    # Exact Cold formula: 0.65*tfidf + 0.25*bayesian + 0.10*0.5
    exp_cold = (
        0.65 * cb.predict_similarity(1, 8)
        + 0.25 * normalize_rating_score(base.bayesian_avgs[8])
        + 0.10 * 0.5
    )
    assert math.isclose(sw.predict_normalized(1, 8), exp_cold, rel_tol=1e-9)

    # Exact Warm formula: 0.35*svd + 0.25*iknn + 0.15*uknn + 0.15*tfidf + 0.10*0.5
    exp_warm = (
        0.35 * normalize_rating_score(svd.predict_score(2, 8))
        + 0.25 * normalize_rating_score(iknn.predict_score(2, 8))
        + 0.15 * normalize_rating_score(uknn.predict_score(2, 8))
        + 0.15 * cb.predict_similarity(2, 8)
        + 0.10 * 0.5
    )
    assert math.isclose(sw.predict_normalized(2, 8), exp_warm, rel_tol=1e-9)

    weighted = WeightedHybridRecommender().fit(
        ratings_df, movies_df, baseline=base, funk_svd=svd, item_knn=iknn, user_knn=uknn, tfidf_cb=cb
    )
    assert math.isclose(weighted.predict_normalized(2, 8), exp_warm, rel_tol=1e-9)


def test_switching_hybrid_mmr_and_borda_rank_cleanly_with_small_catalog():
    ratings_df, movies_df = _make_hybrid_fixture()
    base = BaselineBiasRecommender().fit(ratings_df, movies_df)
    svd = FunkSvdBiasRecommender(k=8, epochs=10, seed=42).fit(ratings_df, movies_df)
    iknn = ItemKnnAdjustedCosineRecommender().fit(ratings_df, movies_df, baseline=base)
    uknn = UserKnnPearsonRecommender().fit(ratings_df, movies_df, baseline=base)
    cb = TfidfContentRecommender().fit(ratings_df, movies_df)

    sw_mmr = SwitchingHybridRecommender(use_mmr=True, mmr_lambda_rel=0.75).fit(
        ratings_df, movies_df, baseline=base, funk_svd=svd, item_knn=iknn, user_knn=uknn, tfidf_cb=cb
    )
    assert sw_mmr.model_type == "switching_hybrid_mmr"
    recs_mmr = sw_mmr.recommend_top_k(2, k=4, exclude_movie_ids={1, 2, 3, 4, 5, 6, 7, 10})
    assert len(recs_mmr) == 4
    assert all(mid not in {1, 2, 3, 4, 5, 6, 7, 10} for mid, _ in recs_mmr)
    assert all(0.5 <= score <= 5.0 for _, score in recs_mmr)

    borda = BordaHybridRecommender(borda_m=50).fit(
        ratings_df, movies_df, baseline=base, funk_svd=svd, item_knn=iknn, user_knn=uknn, tfidf_cb=cb
    )
    recs_borda = borda.recommend_top_k(2, k=4, exclude_movie_ids={1, 2, 3, 4, 5, 6, 7, 10})
    assert len(recs_borda) == 4
    assert len({mid for mid, _ in recs_borda}) == 4
    assert all(0.5 <= score <= 5.0 for _, score in recs_borda)
    assert 0.5 <= borda.predict_score(2, 8) <= 5.0


def test_extract_primary_genres_and_cosine_and_from_config_edge_cases():
    movies_df = pd.DataFrame([
        {"id": 1, "genres": np.array(["Sci-Fi", "Drama"])},
        {"id": 2, "genres": ["", " Comedy "]},
        {"id": 3, "genres": "Thriller"},
        {"id": 4, "genres": None},
        {"id": 5, "genres": float("nan")},
    ])
    genres = extract_primary_genres(movies_df)
    assert genres == {1: "Sci-Fi", 2: "Comedy", 3: "Thriller"}

    assert tfidf_cosine_similarity({}, {"a": 1.0}) == 0.0
    assert tfidf_cosine_similarity({"a": 0.0}, {"a": 1.0}) == 0.0
    assert math.isclose(tfidf_cosine_similarity({"a": 2.0, "b": 0.0}, {"a": 3.0, "c": 4.0}), 3.0 / 5.0)

    cfg = HybridConfig()
    assert WeightedHybridRecommender.from_config(cfg).model_type == "weighted_hybrid"
    assert SwitchingHybridRecommender.from_config(cfg, use_mmr=True).model_type == "switching_hybrid_mmr"
    assert BordaHybridRecommender.from_config(cfg).borda_m == 50


def test_mmr_reranker_scales_linearly_with_limit_using_cached_norms():
    import time

    reranker = MmrReranker()
    # 100 candidates with 40-term TF-IDF vectors, limit=20, 40 iterations
    candidates = [(mid, 1.0 - mid * 0.005) for mid in range(1, 101)]
    vecs = {
        mid: {f"term_{(mid + t) % 60}": 1.0 / math.sqrt(40.0) for t in range(40)}
        for mid in range(1, 101)
    }
    genres = {mid: f"Genre_{mid % 5}" for mid in range(1, 101)}

    start = time.perf_counter()
    for _ in range(40):
        out = reranker.rerank(candidates, vecs, limit=20, lambda_rel=0.75, primary_genres=genres)
        assert len(out) == 20
    elapsed = time.perf_counter() - start
    # Naive O(K^2 * N) takes ~6-8s for 40 calls; incremental O(K * N) with cached norms runs in < 0.6s
    assert elapsed < 1.0, f"MmrReranker.rerank too slow for 40x(N=100,K=20): {elapsed:.2f}s"

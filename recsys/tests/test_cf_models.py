"""Unit tests, edge cases, and smoke tests for classical CF and Baseline recommenders."""

import math
import pandas as pd
import pytest

from recsys.config import load_config
from recsys.models.baseline import (
    BaselineBiasRecommender,
    GlobalMeanRecommender,
)


def test_global_mean_and_baseline_bias_match_exact_alternating_and_bayesian_formulas():
    ratings = pd.DataFrame([
        {"user_id": 1, "movie_id": 1, "rating": 5.0},
        {"user_id": 1, "movie_id": 2, "rating": 4.0},
        {"user_id": 2, "movie_id": 1, "rating": 4.0},
        {"user_id": 2, "movie_id": 2, "rating": 2.0},
    ])
    movies = pd.DataFrame([{"id": 1}, {"id": 2}, {"id": 3}])

    gm = GlobalMeanRecommender(model_type="global_mean").fit(ratings, movies)
    assert gm.model_type == "global_mean"
    assert gm.total_ratings == 4
    assert math.isclose(gm.global_mean, 3.75, abs_tol=1e-9)
    assert math.isclose(gm.predict_score(999, 3), 3.75, abs_tol=1e-9)
    assert gm.get_hyperparams() == {}

    bb = BaselineBiasRecommender(
        lambda_item=10.0, lambda_user=5.0, n_iters=5, bayesian_m=10.0
    ).fit(ratings, movies)

    mu = 3.75
    bu = {1: 0.0, 2: 0.0}
    bi = {1: 0.0, 2: 0.0}
    for _ in range(5):
        bi[1] = ((5.0 - mu - bu[1]) + (4.0 - mu - bu[2])) / (2 + 10.0)
        bi[2] = ((4.0 - mu - bu[1]) + (2.0 - mu - bu[2])) / (2 + 10.0)
        bu[1] = ((5.0 - mu - bi[1]) + (4.0 - mu - bi[2])) / (2 + 5.0)
        bu[2] = ((4.0 - mu - bi[1]) + (2.0 - mu - bi[2])) / (2 + 5.0)

    assert bb.total_ratings == 4
    assert math.isclose(bb.global_mean, 3.75, abs_tol=1e-9)
    assert bb.user_means == {1: 4.5, 2: 3.0}
    assert bb.user_counts == {1: 2, 2: 2}
    assert bb.item_means == {1: 4.5, 2: 3.0}
    assert bb.item_counts[1] == 2 and bb.item_counts[2] == 2 and bb.item_counts[3] == 0
    assert math.isclose(bb.item_biases[1], bi[1], abs_tol=1e-9)
    assert math.isclose(bb.item_biases[2], bi[2], abs_tol=1e-9)
    assert math.isclose(bb.user_biases[1], bu[1], abs_tol=1e-9)
    assert math.isclose(bb.user_biases[2], bu[2], abs_tol=1e-9)
    assert bb.user_biases[1] > 0.0 > bb.user_biases[2]
    assert bb.item_biases[1] > 0.0 > bb.item_biases[2]

    expected_bayes_1 = (2 * 4.5 + 10.0 * 3.75) / (2 + 10.0)
    assert math.isclose(bb.bayesian_avgs[1], expected_bayes_1, abs_tol=1e-9)
    assert math.isclose(bb.bayesian_avgs[3], 3.75, abs_tol=1e-9)
    assert math.isclose(
        bb.popularity_scores[1], expected_bayes_1 * math.log1p(2), abs_tol=1e-9
    )
    assert bb.popularity_scores[3] == 0.0

    assert math.isclose(bb.predict_score(1, 1), mu + bu[1] + bi[1], abs_tol=1e-9)
    assert math.isclose(bb.predict_score(999, 1), mu + bi[1], abs_tol=1e-9)
    assert math.isclose(bb.predict_score(1, 3), mu + bu[1], abs_tol=1e-9)
    assert math.isclose(bb.predict_score(999, 999), mu, abs_tol=1e-9)

    cfg = load_config(env={}, load_dotenv_files=False)
    assert bb.get_hyperparams() == cfg.get_model_hyperparams("baseline_bias")


def test_baseline_bias_deduplicates_pairs_handles_empty_ratings_and_fit_guard():
    unfitted = BaselineBiasRecommender()
    with pytest.raises(RuntimeError, match="must be fitted"):
        unfitted.predict_score(1, 1)

    with pytest.raises(ValueError):
        BaselineBiasRecommender(lambda_item=-1.0)
    with pytest.raises(ValueError):
        BaselineBiasRecommender(n_iters=0)

    empty_ratings = pd.DataFrame(columns=["user_id", "movie_id", "rating"])
    movies = pd.DataFrame([{"id": 10}])
    bb_empty = BaselineBiasRecommender().fit(empty_ratings, movies)
    assert bb_empty.total_ratings == 0
    assert bb_empty.global_mean == 3.0
    assert bb_empty.bayesian_avgs[10] == 3.0
    assert bb_empty.predict_score(1, 10) == 3.0

    dup_ratings = pd.DataFrame([
        {"user_id": 1, "movie_id": 1, "rating": 1.0},
        {"user_id": 1, "movie_id": 1, "rating": 5.0},
    ])
    bb_dup = BaselineBiasRecommender().fit(dup_ratings, pd.DataFrame([{"id": 1}]))
    assert bb_dup.total_ratings == 1
    assert bb_dup.global_mean == 5.0
    assert bb_dup.user_counts[1] == 1


from recsys.models.user_knn import UserKnnPearsonRecommender


def test_user_knn_exact_intersection_pearson_shrinkage_case_amp_and_mean_equal_rating():
    ratings = pd.DataFrame([
        # User 1: mean = 3.5; movie 5 is outside intersection with User 2
        {"user_id": 1, "movie_id": 1, "rating": 5.0},
        {"user_id": 1, "movie_id": 2, "rating": 3.0},
        {"user_id": 1, "movie_id": 3, "rating": 1.0},
        {"user_id": 1, "movie_id": 5, "rating": 5.0},
        # User 2: mean = 3.0; movie 2 equals mean (centered=0.0) and movies 4,6 are outside intersection
        {"user_id": 2, "movie_id": 1, "rating": 4.5},
        {"user_id": 2, "movie_id": 2, "rating": 3.0},
        {"user_id": 2, "movie_id": 3, "rating": 1.5},
        {"user_id": 2, "movie_id": 4, "rating": 5.0},
        {"user_id": 2, "movie_id": 6, "rating": 1.0},
        # User 3: negative correlation with User 1 -> must be excluded
        {"user_id": 3, "movie_id": 1, "rating": 1.0},
        {"user_id": 3, "movie_id": 2, "rating": 3.0},
        {"user_id": 3, "movie_id": 3, "rating": 5.0},
        # User 4: zero variance -> 0 Pearson neighbors, fallback to baseline
        {"user_id": 4, "movie_id": 1, "rating": 3.0},
        {"user_id": 4, "movie_id": 2, "rating": 3.0},
        {"user_id": 4, "movie_id": 3, "rating": 3.0},
    ])
    movies = pd.DataFrame([{"id": mid} for mid in range(1, 7)])

    uknn = UserKnnPearsonRecommender(
        beta_u=15.0, rho=2.5, min_co_ratings=3, top_k=50
    ).fit(ratings, movies)

    d1 = [5.0 - 3.5, 3.0 - 3.5, 1.0 - 3.5]
    d2 = [4.5 - 3.0, 3.0 - 3.0, 1.5 - 3.0]
    pearson = sum(a * b for a, b in zip(d1, d2)) / math.sqrt(
        sum(a * a for a in d1) * sum(b * b for b in d2)
    )
    expected_sim = (3.0 / (3.0 + 15.0)) * (pearson ** 2.5)

    nbrs_u1 = uknn.user_neighbors[1]
    assert len(nbrs_u1) == 1
    assert nbrs_u1[0][0] == 2
    assert nbrs_u1[0][2] == 3
    assert math.isclose(nbrs_u1[0][1], expected_sim, abs_tol=1e-9)

    # Single positive neighbor User 2 rated movie 4 = 5.0 (mean 3.0) -> 3.5 + (5.0 - 3.0) = 5.0
    assert math.isclose(uknn.predict_score(1, 4), 5.0, abs_tol=1e-9)
    assert len(uknn.user_neighbors.get(4, [])) == 0
    assert math.isclose(
        uknn.predict_score(4, 4), uknn.baseline.predict_score(4, 4), abs_tol=1e-9
    )

    cfg = load_config(env={}, load_dotenv_files=False)
    assert uknn.get_hyperparams() == cfg.get_model_hyperparams("user_knn")


from recsys.models.item_knn import ItemKnnAdjustedCosineRecommender


def test_item_knn_exact_adjusted_cosine_intersection_and_baseline_offset_prediction():
    ratings = pd.DataFrame([
        # User 1 (mean=4.0), User 2 (mean=3.0), User 3 (mean=3.0) co-rate movies 1 & 2
        {"user_id": 1, "movie_id": 1, "rating": 5.0},
        {"user_id": 1, "movie_id": 2, "rating": 4.5},
        {"user_id": 1, "movie_id": 3, "rating": 2.5},
        {"user_id": 2, "movie_id": 1, "rating": 4.0},
        {"user_id": 2, "movie_id": 2, "rating": 3.5},
        {"user_id": 2, "movie_id": 3, "rating": 1.5},
        {"user_id": 3, "movie_id": 1, "rating": 2.0},
        {"user_id": 3, "movie_id": 2, "rating": 2.0},
        {"user_id": 3, "movie_id": 3, "rating": 5.0},
        # User 4 (mean=3.0) rates movie 1 & movie 4 (outside intersection U_{1,2})
        {"user_id": 4, "movie_id": 1, "rating": 1.0},
        {"user_id": 4, "movie_id": 4, "rating": 5.0},
    ])
    movies = pd.DataFrame([{"id": mid} for mid in range(1, 5)])

    iknn = ItemKnnAdjustedCosineRecommender(
        beta_i=10.0, min_co_ratings=3, top_k=50
    ).fit(ratings, movies)

    d1 = [5.0 - 4.0, 4.0 - 3.0, 2.0 - 3.0]
    d2 = [4.5 - 4.0, 3.5 - 3.0, 2.0 - 3.0]
    adjcos = sum(a * b for a, b in zip(d1, d2)) / math.sqrt(
        sum(a * a for a in d1) * sum(b * b for b in d2)
    )
    expected_sim = (3.0 / (3.0 + 10.0)) * adjcos

    nbrs_m1 = iknn.item_neighbors[1]
    assert any(
        nid == 2 and cnt == 3 and math.isclose(sim, expected_sim, abs_tol=1e-9)
        for nid, sim, cnt in nbrs_m1
    )

    # User 4 rated movie 1=1.0 and movie 4=5.0 (movie 4 has <3 ratings -> not a neighbor of movie 2)
    b_4_2 = iknn.baseline.predict_raw(4, 2)
    b_4_1 = iknn.baseline.predict_raw(4, 1)
    expected_pred = max(0.5, min(5.0, b_4_2 + (1.0 - b_4_1)))
    assert math.isclose(iknn.predict_score(4, 2), expected_pred, abs_tol=1e-9)

    # Movie 4 has fewer than min_co_ratings -> 0 neighbors, falls back to baseline
    assert len(iknn.item_neighbors.get(4, [])) == 0
    assert math.isclose(
        iknn.predict_score(1, 4), iknn.baseline.predict_score(1, 4), abs_tol=1e-9
    )

    cfg = load_config(env={}, load_dotenv_files=False)
    assert iknn.get_hyperparams() == cfg.get_model_hyperparams("item_knn")


from recsys.models.slope_one import WeightedSlopeOneRecommender


def test_weighted_slope_one_exact_dev_sign_and_weighted_prediction():
    ratings = pd.DataFrame([
        {"user_id": 1, "movie_id": 1, "rating": 5.0},
        {"user_id": 1, "movie_id": 2, "rating": 4.0},
        {"user_id": 1, "movie_id": 3, "rating": 2.0},
        {"user_id": 2, "movie_id": 1, "rating": 4.0},
        {"user_id": 2, "movie_id": 2, "rating": 3.0},
        {"user_id": 2, "movie_id": 3, "rating": 2.0},
        {"user_id": 3, "movie_id": 1, "rating": 4.5},
        {"user_id": 3, "movie_id": 3, "rating": 1.5},
        {"user_id": 4, "movie_id": 2, "rating": 3.5},
        {"user_id": 4, "movie_id": 3, "rating": 2.5},
    ])
    movies = pd.DataFrame([{"id": 1}, {"id": 2}, {"id": 3}])

    s1 = WeightedSlopeOneRecommender(min_co_ratings=2, top_k=50).fit(ratings, movies)

    # For target movie i=2: dev_{1,2} = +1.0 (c=2), dev_{3,2} = -4/3 (c=3)
    devs_for_2 = {nbr: (dev, cnt) for nbr, dev, cnt in s1.pair_devs[2]}
    assert devs_for_2[1][1] == 2 and math.isclose(devs_for_2[1][0], 1.0, abs_tol=1e-9)
    assert devs_for_2[3][1] == 3 and math.isclose(devs_for_2[3][0], -4.0 / 3.0, abs_tol=1e-9)

    # Antisymmetry check: dev_{2,1} = -1.0
    devs_for_1 = {nbr: (dev, cnt) for nbr, dev, cnt in s1.pair_devs[1]}
    assert devs_for_1[2][1] == 2 and math.isclose(devs_for_1[2][0], -1.0, abs_tol=1e-9)

    # Prediction for user 3 on movie 2: ((4.5 - 1.0)*2 + (1.5 - (-4/3))*3) / (2 + 3) = 3.1
    assert math.isclose(s1.predict_score(3, 2), 3.1, abs_tol=1e-9)
    assert math.isclose(
        s1.predict_score(5, 2), s1.baseline.predict_score(5, 2), abs_tol=1e-9
    )

    cfg = load_config(env={}, load_dotenv_files=False)
    assert s1.get_hyperparams() == cfg.get_model_hyperparams("slope_one")


import time
from pathlib import Path
from recsys.db.loader import load_dataset_from_csv


def test_cf_models_avoid_nan_to_zero_and_handle_zero_variance_users():
    ratings = pd.DataFrame([
        {"user_id": 1, "movie_id": 1, "rating": 5.0},
        {"user_id": 1, "movie_id": 2, "rating": 4.0},
        {"user_id": 1, "movie_id": 3, "rating": 2.0},
        {"user_id": 2, "movie_id": 1, "rating": 4.5},
        {"user_id": 2, "movie_id": 2, "rating": 3.5},
        {"user_id": 2, "movie_id": 3, "rating": 1.5},
        {"user_id": 2, "movie_id": 4, "rating": 5.0},
        {"user_id": 3, "movie_id": 1, "rating": 3.0},
        {"user_id": 3, "movie_id": 2, "rating": 3.0},
        {"user_id": 3, "movie_id": 3, "rating": 3.0},
    ])
    movies = pd.DataFrame([{"id": i} for i in [1, 2, 3, 4]])
    for cls in (
        BaselineBiasRecommender,
        UserKnnPearsonRecommender,
        ItemKnnAdjustedCosineRecommender,
        WeightedSlopeOneRecommender,
    ):
        model = cls()
        model.fit(ratings, movies)
        pred = model.predict_score(1, 4)
        pred_zv = model.predict_score(3, 4)
        assert not math.isnan(pred) and 0.5 <= pred <= 5.0
        assert not math.isnan(pred_zv) and 0.5 <= pred_zv <= 5.0

    uknn = UserKnnPearsonRecommender().fit(ratings, movies)
    assert len(uknn.user_neighbors.get(3, [])) == 0
    assert any(
        nbr_id == 2 and sim > 0
        for nbr_id, sim, cnt in uknn.user_neighbors[1]
        if cnt == 3
    )


def test_models_package_reexports_and_db_artifact_invariants():
    from recsys.models import (
        BaselineBiasRecommender as PkgBaseline,
        GlobalMeanRecommender as PkgGlobalMean,
        ItemKnnAdjustedCosineRecommender as PkgItemKnn,
        UserKnnPearsonRecommender as PkgUserKnn,
        WeightedSlopeOneRecommender as PkgSlopeOne,
    )

    cfg = load_config(env={}, load_dotenv_files=False)
    assert PkgGlobalMean().model_type == "global_mean"
    bb = PkgBaseline.from_config(cfg.baseline_bias)
    uknn = PkgUserKnn.from_config(cfg.user_knn)
    iknn = PkgItemKnn.from_config(cfg.item_knn)
    s1 = PkgSlopeOne.from_config(cfg.slope_one)

    assert bb.get_hyperparams() == cfg.get_model_hyperparams("baseline_bias")
    assert uknn.get_hyperparams() == cfg.get_model_hyperparams("user_knn")
    assert iknn.get_hyperparams() == cfg.get_model_hyperparams("item_knn")
    assert s1.get_hyperparams() == cfg.get_model_hyperparams("slope_one")


def test_cf_models_smoke_real_movielens_100k_under_budget():
    ml_dir = Path(__file__).resolve().parents[2] / "server" / "data" / "ml-latest-small"
    if not (ml_dir / "movies.csv").exists():
        pytest.skip("ml-latest-small CSV not present locally")

    bundle = load_dataset_from_csv(ml_dir)
    cfg = load_config(env={}, load_dotenv_files=False)

    t0 = time.perf_counter()
    bb = BaselineBiasRecommender.from_config(cfg.baseline_bias).fit(
        bundle.ratings_df, bundle.movies_df
    )
    uknn = UserKnnPearsonRecommender.from_config(cfg.user_knn).fit(
        bundle.ratings_df, bundle.movies_df, baseline=bb
    )
    iknn = ItemKnnAdjustedCosineRecommender.from_config(cfg.item_knn).fit(
        bundle.ratings_df, bundle.movies_df, baseline=bb
    )
    s1 = WeightedSlopeOneRecommender.from_config(cfg.slope_one).fit(
        bundle.ratings_df, bundle.movies_df, baseline=bb
    )
    elapsed = time.perf_counter() - t0
    assert elapsed < 20.0

    assert len(uknn.user_neighbors) > 0
    assert len(iknn.item_neighbors) > 0
    assert len(s1.pair_devs) > 0

    for uid, nbrs in uknn.user_neighbors.items():
        assert len(nbrs) <= 50
        assert all(nid != uid and sim > 0.0 and cnt >= 3 for nid, sim, cnt in nbrs)

    for mid, nbrs in iknn.item_neighbors.items():
        assert len(nbrs) <= 50
        assert all(nid != mid and sim > 0.0 and cnt >= 3 for nid, sim, cnt in nbrs)

    for mid, devs in s1.pair_devs.items():
        assert len(devs) <= 50
        assert all(nid != mid and math.isfinite(dev) and cnt >= 2 for nid, dev, cnt in devs)

    top10 = iknn.recommend_top_k(user_id=1, k=10)
    assert len(top10) == 10
    assert len({mid for mid, _ in top10}) == 10
    assert all(0.5 <= score <= 5.0 for _, score in top10)

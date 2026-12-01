# recsys/tests/test_eval_splits_and_metrics.py
import pandas as pd
import pytest

from recsys.evaluation.splits import (
    build_split_config_payload,
    temporal_expanding_kfold,
    temporal_global_split,
)


def test_temporal_global_split_has_zero_future_leakage():
    rows = [
        {"user_id": 1, "movie_id": i, "rating": 4.0, "rated_at": pd.Timestamp("2020-01-01", tz="UTC") + pd.Timedelta(days=i)}
        for i in range(1, 11)
    ]
    split = temporal_global_split(pd.DataFrame(rows), test_ratio=0.2, min_train_ratings=5)
    assert split.train_df["rated_at"].max() <= split.test_df["rated_at"].min()
    assert len(split.train_df) == 8 and len(split.test_df) == 2
    assert split.train_seen_by_user[1] == set(range(1, 9))
    assert len(split.warm_test_df) == 2
    assert len(split.cold_start_test_df) == 0


def test_temporal_global_split_isolates_synthetic_and_separates_cold_vs_warm_and_drops_seen():
    base_ts = pd.Timestamp("2021-01-01", tz="UTC")
    rows = []
    # User 1: 6 train ratings + 2 test ratings -> in test_df (>=5) AND cold_start_test_df (1..7)
    for i in range(1, 7):
        rows.append({"user_id": 1, "movie_id": i, "rating": 4.5, "rated_at": base_ts + pd.Timedelta(days=i), "source": "movielens"})
    # User 2: 2 train ratings + 1 test rating -> in cold_start_test_df (1..7) ONLY, NOT test_df (>=5)
    for i in range(1, 3):
        rows.append({"user_id": 2, "movie_id": 20 + i, "rating": 4.0, "rated_at": base_ts + pd.Timedelta(days=i), "source": "movielens"})
    # User 3: 8 train ratings + 1 test rating -> in test_df (>=5) AND warm_test_df (>=8)
    for i in range(1, 9):
        rows.append({"user_id": 3, "movie_id": 40 + i, "rating": 4.0, "rated_at": base_ts + pd.Timedelta(days=i), "source": "movielens"})
    # Synthetic user & persona_sim rating must be excluded before splitting
    rows.append({"user_id": 999, "movie_id": 1, "rating": 5.0, "rated_at": base_ts + pd.Timedelta(days=2), "source": "explicit_ui"})
    rows.append({"user_id": 1, "movie_id": 99, "rating": 5.0, "rated_at": base_ts + pd.Timedelta(days=3), "source": "persona_sim"})

    # Test period (4 real rows out of 20 real rows = 20%)
    rows.append({"user_id": 1, "movie_id": 101, "rating": 5.0, "rated_at": base_ts + pd.Timedelta(days=30), "source": "movielens"})
    rows.append({"user_id": 1, "movie_id": 1, "rating": 5.0, "rated_at": base_ts + pd.Timedelta(days=31), "source": "movielens"})  # duplicate train-seen item
    rows.append({"user_id": 2, "movie_id": 102, "rating": 4.5, "rated_at": base_ts + pd.Timedelta(days=32), "source": "movielens"})
    rows.append({"user_id": 3, "movie_id": 103, "rating": 4.0, "rated_at": base_ts + pd.Timedelta(days=33), "source": "movielens"})

    users_df = pd.DataFrame([
        {"id": 1, "is_synthetic": False},
        {"id": 2, "is_synthetic": False},
        {"id": 3, "is_synthetic": False},
        {"id": 999, "is_synthetic": True},
    ])
    # Shuffle input rows to prove deterministic temporal sort
    df = pd.DataFrame(rows).sample(frac=1.0, random_state=7).reset_index(drop=True)
    split = temporal_global_split(df, test_ratio=0.2, min_train_ratings=5, cold_start_threshold=8, users_df=users_df)

    assert 999 not in set(split.train_df["user_id"])
    assert "persona_sim" not in set(split.train_df["source"])
    assert set(split.test_df["user_id"]) == {1, 3}
    assert 1 not in set(split.test_df.loc[split.test_df["user_id"] == 1, "movie_id"])  # train-seen dropped
    assert set(split.cold_start_test_df["user_id"]) == {1, 2}
    assert set(split.warm_test_df["user_id"]) == {3}


def test_temporal_expanding_kfold_produces_5_non_leaking_expanding_folds_and_rejects_nat():
    base_ts = pd.Timestamp("2020-01-01", tz="UTC")
    rows = [
        {"user_id": 1, "movie_id": i, "rating": 4.0, "rated_at": base_ts + pd.Timedelta(days=i)}
        for i in range(1, 37)
    ]
    folds = temporal_expanding_kfold(pd.DataFrame(rows), n_folds=5, min_train_ratings=5)
    assert len(folds) == 5
    prev_train_len = 0
    seen_test_movies: set[int] = set()
    for idx, fold in enumerate(folds, start=1):
        assert fold.fold_index == idx
        assert len(fold.train_df) > prev_train_len
        prev_train_len = len(fold.train_df)
        assert not fold.test_df.empty
        assert fold.train_df["rated_at"].max() <= fold.test_df["rated_at"].min()
        fold_test_movies = set(fold.test_df["movie_id"])
        assert seen_test_movies.isdisjoint(fold_test_movies)
        seen_test_movies |= fold_test_movies

    bad_df = pd.DataFrame([{"user_id": 1, "movie_id": 1, "rating": 4.0, "rated_at": None}])
    with pytest.raises(ValueError, match="rated_at"):
        temporal_global_split(bad_df)

    with pytest.raises(ValueError):
        temporal_global_split(pd.DataFrame(rows[:4]), test_ratio=1.2)
    with pytest.raises(ValueError):
        temporal_expanding_kfold(pd.DataFrame(rows[:4]), n_folds=5)

    cfg = build_split_config_payload("temporal_global_split", test_ratio=0.2, min_train_ratings=5)
    assert cfg["protocol"] == "temporal_global_split"
    assert cfg["excludeSynthetic"] is True
    assert cfg["kValues"] == [5, 10, 20]

    cfg_kfold = build_split_config_payload("temporal_expanding_5fold", n_folds=5, min_train_ratings=5)
    assert cfg_kfold["nFolds"] == 5


import math
from recsys.evaluation.metrics import (
    compute_accuracy_metrics,
    compute_ranking_metrics_for_user,
    evaluate_predictions,
)


def test_ranking_metrics_match_exact_manual_calculation():
    # Recommended [10, 20, 30, 40], relevant={20, 40}, K=4
    res = compute_ranking_metrics_for_user([10, 20, 30, 40], {20, 40}, k=4)
    assert math.isclose(res["precision"], 0.5)
    assert math.isclose(res["recall"], 1.0)
    assert math.isclose(res["f1"], 2.0 * 0.5 * 1.0 / 1.5, rel_tol=1e-9)
    assert math.isclose(res["mrr"], 0.5)
    expected_dcg = 1.0 / math.log2(3) + 1.0 / math.log2(5)
    expected_idcg = 1.0 / math.log2(2) + 1.0 / math.log2(3)
    assert math.isclose(res["ndcg"], expected_dcg / expected_idcg, rel_tol=1e-6)

    # Deduplication & k <= 0 edge cases
    zero_res = compute_ranking_metrics_for_user([10, 20], {20}, k=0)
    assert all(val == 0.0 for val in zero_res.values())
    dedup_res = compute_ranking_metrics_for_user([20, 20, 10], {20}, k=2)
    assert math.isclose(dedup_res["precision"], 0.5)
    assert math.isclose(dedup_res["recall"], 1.0)


def test_evaluate_predictions_computes_all_12_metrics_and_handles_zero_relevant_users_and_empty_vecs():
    acc = compute_accuracy_metrics([4.0, 2.0], [3.0, 3.0])
    assert math.isclose(acc["rmse"], 1.0)
    assert math.isclose(acc["mae"], 1.0)
    assert math.isclose(acc["nmae"], 1.0 / 4.5, rel_tol=1e-9)

    preds_df = pd.DataFrame([
        # User 1 has 1 relevant item (movie 20, rating 4.5 >= 4.0) and 1 non-relevant (movie 30, rating 2.5)
        {"user_id": 1, "movie_id": 20, "rating": 4.5, "predicted_rating": 4.0},
        {"user_id": 1, "movie_id": 30, "rating": 2.5, "predicted_rating": 3.0},
        # User 2 has ZERO relevant test items (all < 4.0) -> must be excluded from ranking/serendipity denominator
        {"user_id": 2, "movie_id": 10, "rating": 2.0, "predicted_rating": 2.5},
    ])
    recs_by_user = {
        1: [10, 20],  # movie 10 is popular, movie 20 is serendipitous relevant hit
        2: [30, 40],  # movie 40 has empty TF-IDF vector
    }
    movie_vecs = {
        10: {"sci-fi": 1.0},
        20: {"drama": 1.0},
        30: {"comedy": 1.0},
        40: {},
    }
    train_counts = {10: 50, 20: 2, 30: 10, 40: 1}
    eval_res = evaluate_predictions(
        preds_df,
        recs_by_user,
        all_movie_ids=[10, 20, 30, 40, 50],
        movie_tfidf_vecs=movie_vecs,
        train_item_user_counts=train_counts,
        popularity_top_k={2: {10, 30}},  # mapping[int, set[int]] variant
        n_train_users=10,  # smaller than max(train_counts)=50 to verify negative-novelty guard
        k_values=(2,),
        relevance_threshold=4.0,
    )

    assert math.isclose(eval_res.accuracy.rmse, 0.5, rel_tol=1e-9)
    assert math.isclose(eval_res.accuracy.mae, 0.5, rel_tol=1e-9)
    assert math.isclose(eval_res.accuracy.nmae, 0.5 / 4.5, rel_tol=1e-9)

    k2 = eval_res.by_k[2]
    assert k2.n_ranking_users == 1  # User 2 excluded from ranking denominator
    assert k2.n_total_users == 2
    assert math.isclose(k2.precision_at_k, 0.5)
    assert math.isclose(k2.recall_at_k, 1.0)
    assert math.isclose(k2.catalog_coverage, 4.0 / 5.0)
    assert math.isclose(k2.intra_list_diversity, 1.0)  # orthogonal / empty vectors => distance 1.0
    assert k2.novelty >= 0.0 and math.isfinite(k2.novelty)
    # Only movie 20 is in (L_2(1) \ {10, 30}) ∩ {20} => serendipity = 1 / 2 = 0.5
    assert math.isclose(k2.serendipity, 0.5)

    db_row = eval_res.to_db_row_dict(2)
    expected_cols = {
        "rmse", "mae", "nmae", "precision_at_k", "recall_at_k", "f1_at_k",
        "mrr", "ndcg_at_k", "catalog_coverage", "intra_list_diversity",
        "novelty", "serendipity",
    }
    assert set(db_row.keys()) == expected_cols
    assert all(val is not None and math.isfinite(val) for val in db_row.values())

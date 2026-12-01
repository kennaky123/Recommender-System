# recsys/tests/test_eval_splits_and_metrics.py
import pandas as pd
import pytest

from recsys.evaluation.splits import (
    build_cold_start_prefix_split,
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


def test_build_cold_start_prefix_split_creates_leakage_free_h2_cohort_when_natural_cold_empty():
    base_ts = pd.Timestamp("2021-01-01", tz="UTC")
    rows = []
    # 2 warm users with 10 train ratings each + 2 future test ratings each -> 0 natural 1..7 users
    for uid in (1, 2):
        for i in range(1, 11):
            rows.append({"user_id": uid, "movie_id": uid * 100 + i, "rating": 4.0, "rated_at": base_ts + pd.Timedelta(days=i)})
        for i in range(11, 13):
            rows.append({"user_id": uid, "movie_id": uid * 100 + i, "rating": 4.5, "rated_at": base_ts + pd.Timedelta(days=20 + i)})
    split = temporal_global_split(pd.DataFrame(rows), test_ratio=0.17, min_train_ratings=5, cold_start_threshold=8)
    assert split.cold_start_test_df.empty
    assert set(split.warm_test_df["user_id"]) == {1, 2}

    cold_split = build_cold_start_prefix_split(split, prefix_ratings=5, cold_start_threshold=8)
    assert len(cold_split.cold_start_test_df) == 4
    assert set(cold_split.cold_start_test_df["user_id"]) == {1, 2}
    assert cold_split.warm_test_df.empty
    assert len(cold_split.train_seen_by_user[1]) == 5
    assert len(cold_split.train_seen_by_user[2]) == 5
    assert cold_split.train_df["rated_at"].max() <= cold_split.cold_start_test_df["rated_at"].min()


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


import json
import numpy as np
from recsys.evaluation.stats import (
    compute_mean_and_ci95,
    paired_significance_test,
    sanitize_json_floats,
    summarize_with_ci_and_tests,
)


def test_compute_mean_and_ci95_matches_1_96_se_formula_and_edge_cases():
    ci = compute_mean_and_ci95([1.0, 2.0, 3.0, 4.0])
    assert ci.n == 4
    assert math.isclose(ci.mean, 2.5)
    expected_std = math.sqrt(5.0 / 3.0)
    expected_half = 1.96 * expected_std / math.sqrt(4)
    assert math.isclose(ci.ci_low, 2.5 - expected_half, rel_tol=1e-9)
    assert math.isclose(ci.ci_high, 2.5 + expected_half, rel_tol=1e-9)

    single = compute_mean_and_ci95([3.2])
    assert single.n == 1 and math.isclose(single.ci_low, 3.2) and math.isclose(single.ci_high, 3.2)

    empty = compute_mean_and_ci95([float("nan")])
    assert empty.n == 0 and math.isnan(empty.mean)


def test_paired_significance_test_aligns_by_user_id_and_handles_zero_diff_and_jsonb_safety():
    # Unordered dicts with non-overlapping users + NaN entry; model consistently improves over baseline by ~0.10
    baseline_ndcg = {u: 0.20 + (u % 3) * 0.02 for u in range(1, 21)}
    baseline_ndcg[999] = 0.50  # unmatched user
    model_ndcg = {u: baseline_ndcg[u] + 0.10 + (u % 4) * 0.005 for u in reversed(range(1, 21))}
    model_ndcg[888] = float("nan")  # unmatched / NaN user

    res = paired_significance_test(model_ndcg, baseline_ndcg, metric_name="ndcg_at_10")
    assert res.n_paired_users == 20
    assert res.t_statistic > 0
    assert res.t_pvalue < 1e-6
    assert res.wilcoxon_pvalue < 1e-4
    assert res.relative_change_pct is not None and res.relative_change_pct > 40.0

    # Zero-difference identical arrays must NOT raise ValueError from scipy.stats.wilcoxon
    same = paired_significance_test(baseline_ndcg, baseline_ndcg, metric_name="ndcg_at_10")
    assert same.t_statistic == 0.0
    assert same.t_pvalue == 1.0
    assert same.wilcoxon_pvalue == 1.0

    # Tiny sample (n=1) and constant non-zero diff (zero variance) must return safe finite p-values
    tiny = paired_significance_test({1: 0.5}, {1: 0.3}, metric_name="ndcg_at_10")
    assert tiny.n_paired_users == 1 and tiny.t_pvalue == 1.0 and tiny.wilcoxon_pvalue == 1.0

    const_diff = paired_significance_test({u: 0.9 for u in range(1, 10)}, {u: 0.8 for u in range(1, 10)}, metric_name="ndcg_at_10")
    assert math.isfinite(const_diff.t_statistic) and math.isfinite(const_diff.t_pvalue) and math.isfinite(const_diff.wilcoxon_pvalue)

    summary = summarize_with_ci_and_tests(
        per_user_scores={"rmse": {u: 0.85 for u in range(1, 21)}, "ndcg_at_10": model_ndcg},
        baseline_per_user_scores={"rmse": {u: 0.91 for u in range(1, 21)}, "ndcg_at_10": baseline_ndcg},
        micro_scores={"rmse": 0.85},
        primary_test_metric="ndcg_at_10",
        extra_fields={"longTailShareAt10": 0.38, "badFloat": float("nan"), "flag": True, "npInt": np.int64(7)},
    )
    assert "macroUser" in summary and "confidenceInterval95" in summary and "pairedTestVsBaseline" in summary
    assert summary["pairedTestVsBaseline"]["baseline"] == "baseline_bias"
    assert summary["pairedTestVsBaseline"]["testName"] == "paired_ttest"
    assert summary["pairedTestVsBaseline"]["metric"] == "ndcg_at_10"
    assert summary["pairedTestVsBaseline"]["pValue"] < 1e-6
    assert summary["longTailShareAt10"] == 0.38
    assert summary["badFloat"] is None
    assert summary["flag"] is True
    assert summary["npInt"] == 7 and type(summary["npInt"]) is int
    # Strictly valid PostgreSQL JSONB (rejects NaN/Infinity)
    encoded = json.dumps(sanitize_json_floats(summary), allow_nan=False)
    assert isinstance(encoded, str)

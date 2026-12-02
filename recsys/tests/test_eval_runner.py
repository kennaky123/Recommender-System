# recsys/tests/test_eval_runner.py
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import pytest

from recsys import eval as eval_cli
from recsys.config import EvalConfig, FunkSvdConfig, RecSysConfig
from recsys.db.loader import DatasetBundle
from recsys.evaluation.runner import (
    DEFAULT_EVAL_ALGORITHMS,
    MetricRecord,
    build_popularity_rankings,
    create_experiment_run,
    export_report_artifacts,
    fail_experiment_run,
    filter_aux_tables_by_cutoff,
    finalize_experiment_run,
    fit_evaluation_models,
    get_git_commit_short,
    insert_experiment_metrics,
    run_offline_evaluation,
)


class FakeEvalCursor:
    def __init__(self, *, fail_on_metrics: bool = False) -> None:
        self.queries: list[tuple[str, Any]] = []
        self.executemany_calls: list[tuple[str, list[tuple[Any, ...]]]] = []
        self.fail_on_metrics = fail_on_metrics
        self._next_run_id = "11111111-1111-4111-8111-111111111111"

    def execute(self, sql: str, params: Any = None) -> None:
        self.queries.append((" ".join(sql.split()), params))

    def executemany(self, sql: str, params_seq: list[tuple[Any, ...]]) -> None:
        if self.fail_on_metrics:
            raise RuntimeError("simulated metrics insert error")
        self.executemany_calls.append((" ".join(sql.split()), list(params_seq)))

    def fetchone(self) -> tuple[str]:
        return (self._next_run_id,)

    def __enter__(self) -> FakeEvalCursor:
        return self

    def __exit__(self, *args: object) -> bool:
        return False


class FakeEvalConn:
    def __init__(self, *, fail_on_metrics: bool = False) -> None:
        self.cur = FakeEvalCursor(fail_on_metrics=fail_on_metrics)
        self.commits = 0
        self.rollbacks = 0

    def cursor(self) -> FakeEvalCursor:
        return self.cur

    def commit(self) -> None:
        self.commits += 1

    def rollback(self) -> None:
        self.rollbacks += 1


def test_domain_d_persistence_sanitizes_jsonb_and_handles_completed_vs_failed() -> None:
    assert len(DEFAULT_EVAL_ALGORITHMS) == 10
    conn = FakeEvalConn()
    run_id = create_experiment_run(
        conn,
        name="offline-temporal-test",
        experiment_type="offline_temporal",
        split_config={"protocol": "temporal_global_split", "testRatio": 0.2},
        dataset_stats={"trainRatings": 80, "nanField": float("nan")},
        git_commit="abc1234",
    )
    assert run_id == "11111111-1111-4111-8111-111111111111"

    # Verify JSONB arguments contain zero raw NaN/Inf
    _, insert_params = conn.cur.queries[0]
    parsed_stats = json.loads(insert_params[3])
    assert parsed_stats["nanField"] is None

    rec = MetricRecord(
        algorithm_name="funk_svd",
        eval_k=10,
        hyperparams={"k": 32, "nanParam": float("inf")},
        rmse=0.86,
        mae=0.65,
        nmae=0.65 / 4.5,
        precision_at_k=0.25,
        recall_at_k=0.40,
        f1_at_k=0.3077,
        mrr=0.50,
        ndcg_at_k=0.34,
        catalog_coverage=0.22,
        intra_list_diversity=0.48,
        novelty=5.2,
        serendipity=0.11,
        avg_latency_ms=1.4,
        extra_metrics={"macroUser": {"rmse": float("nan")}},
    )
    inserted = insert_experiment_metrics(conn, run_id, [rec])
    assert inserted == 1
    assert len(conn.cur.executemany_calls) == 1
    row_tuple = conn.cur.executemany_calls[0][1][0]
    assert json.loads(row_tuple[2])["nanParam"] is None
    assert row_tuple[16] == pytest.approx(1.4)
    assert json.loads(row_tuple[17])["macroUser"]["rmse"] is None

    finalize_experiment_run(conn, run_id, notes="completed ok")
    assert any("SET status = 'completed'" in sql for sql, _ in conn.cur.queries)
    assert conn.commits >= 2

    # Failure path must mark run failed instead of leaving 'running'
    fail_conn = FakeEvalConn(fail_on_metrics=True)
    failed_id = create_experiment_run(
        fail_conn,
        name="broken-run",
        experiment_type="offline_temporal",
        split_config={},
        dataset_stats={},
    )
    with pytest.raises(RuntimeError, match="simulated metrics insert error"):
        insert_experiment_metrics(fail_conn, failed_id, [rec])
    fail_conn.rollback()
    fail_experiment_run(fail_conn, failed_id, "simulated metrics insert error")
    assert fail_conn.rollbacks >= 1
    assert any("SET status = 'failed'" in sql for sql, _ in fail_conn.cur.queries)


def test_get_git_commit_short_returns_none_when_git_unavailable(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    def _raise_missing(*args: Any, **kwargs: Any) -> Any:
        raise FileNotFoundError("git not found")

    monkeypatch.setattr(subprocess, "run", _raise_missing)
    assert get_git_commit_short(tmp_path) is None


def _make_eval_dataset(n_users: int = 10, n_movies: int = 16) -> DatasetBundle:
    genres_pool = [
        ["Sci-Fi", "Thriller"],
        ["Drama", "Crime"],
        ["Comedy", "Adventure"],
        ["Action", "Mystery"],
    ]
    movies_df = pd.DataFrame([
        {
            "id": mid,
            "title": f"Movie {mid}",
            "genres": genres_pool[mid % len(genres_pool)],
            "tags": ["space" if mid % 2 == 0 else "classic"],
            "moods": ["mind-bending" if mid % 2 == 0 else "dramatic"],
            "synopsis": f"Storyline about adventure number {mid}.",
            "release_year": 2010 + (mid % 12),
            "runtime_minutes": 95 + (mid % 30),
        }
        for mid in range(1, n_movies + 1)
    ])
    base_ts = pd.Timestamp("2022-01-01", tz="UTC")
    rating_rows: list[dict[str, Any]] = []
    day_offset = 0
    for uid in range(1, n_users + 1):
        for mid in range(1, n_movies - 2):  # 14 ratings per user -> ~11 train, ~3 test
            score = 4.5 if (uid + mid) % 2 == 0 else 2.5
            rating_rows.append({
                "user_id": uid,
                "movie_id": mid,
                "rating": score,
                "rated_at": base_ts + pd.Timedelta(days=day_offset),
                "source": "movielens",
            })
            day_offset += 1
    # Ensure future timestamps for final test items across all users
    for uid in range(1, n_users + 1):
        for mid in (n_movies - 1, n_movies):
            rating_rows.append({
                "user_id": uid,
                "movie_id": mid,
                "rating": 4.5 if (uid + mid) % 2 == 0 else 3.5,
                "rated_at": base_ts + pd.Timedelta(days=500 + uid * 3 + mid),
                "source": "movielens",
            })
    # Add synthetic user + persona_sim rating that MUST be isolated out
    rating_rows.append({
        "user_id": 999,
        "movie_id": 1,
        "rating": 5.0,
        "rated_at": base_ts + pd.Timedelta(days=1),
        "source": "explicit_ui",
    })
    rating_rows.append({
        "user_id": 1,
        "movie_id": n_movies,
        "rating": 5.0,
        "rated_at": base_ts + pd.Timedelta(days=2),
        "source": "persona_sim",
    })

    users_df = pd.DataFrame(
        [{"id": uid, "is_synthetic": False, "preferred_genres": [], "preferred_moods": []} for uid in range(1, n_users + 1)]
        + [{"id": 999, "is_synthetic": True, "preferred_genres": [], "preferred_moods": []}]
    )
    watch_history_df = pd.DataFrame([
        {"user_id": 1, "movie_id": 1, "progress_percent": 90.0, "completed": True, "updated_at": base_ts + pd.Timedelta(days=5)},
        {"user_id": 1, "movie_id": n_movies, "progress_percent": 100.0, "completed": True, "updated_at": base_ts + pd.Timedelta(days=999)},
    ])
    watchlist_df = pd.DataFrame([
        {"user_id": 1, "movie_id": 2, "added_at": base_ts + pd.Timedelta(days=5)},
        {"user_id": 1, "movie_id": n_movies, "added_at": base_ts + pd.Timedelta(days=999)},
    ])
    return DatasetBundle(
        movies_df=movies_df,
        ratings_df=pd.DataFrame(rating_rows),
        watch_history_df=watch_history_df,
        watchlist_df=watchlist_df,
        users_df=users_df,
    )


def test_filter_aux_tables_by_cutoff_blocks_future_watch_and_watchlist_leakage() -> None:
    bundle = _make_eval_dataset(n_users=2, n_movies=6)
    cutoff = pd.Timestamp("2022-02-01", tz="UTC")
    wh_clean, wl_clean = filter_aux_tables_by_cutoff(bundle.watch_history_df, bundle.watchlist_df, cutoff)
    assert len(wh_clean) == 1 and int(wh_clean.iloc[0]["movie_id"]) == 1
    assert len(wl_clean) == 1 and int(wl_clean.iloc[0]["movie_id"]) == 2


def test_fit_evaluation_models_reuses_base_models_and_runs_all_10_algorithms(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bundle = _make_eval_dataset(n_users=10, n_movies=14)
    cfg = RecSysConfig(
        funk_svd=FunkSvdConfig(k=4, epochs=5, patience=2),
        evaluation=EvalConfig(test_ratio=0.2, n_folds=3, min_train_ratings=5, k_values=(5, 10)),
    )
    fit_calls: list[str] = []
    from recsys.models.funk_svd import FunkSvdBiasRecommender

    orig_fit = FunkSvdBiasRecommender.fit

    def _counted_svd_fit(self: FunkSvdBiasRecommender, *args: Any, **kwargs: Any) -> Any:
        fit_calls.append("funk_svd")
        return orig_fit(self, *args, **kwargs)

    monkeypatch.setattr(FunkSvdBiasRecommender, "fit", _counted_svd_fit)

    fake_conn = FakeEvalConn()
    res = run_offline_evaluation(
        bundle,
        protocol="temporal_global_split",
        cfg=cfg,
        conn=fake_conn,
        output_dir=tmp_path,
        seed=42,
        export_reports=True,
    )
    # Funk SVD fit once on main split + once on prefix cold-start cohort (NOT 4x for hybrids)
    assert len(fit_calls) <= 2
    assert res["run_id"] is not None
    assert res["cohort_source"] == "prefix_masked_5"
    assert res["report_paths"]["rmse_png"].exists()
    assert res["report_paths"]["cold_warm_png"].exists()
    assert set(res["summary_df"]["algorithm_name"]) == set(DEFAULT_EVAL_ALGORITHMS)
    assert len(res["records"]) == len(DEFAULT_EVAL_ALGORITHMS) * 2  # k in (5, 10)
    assert any("SET status = 'completed'" in sql for sql, _ in fake_conn.cur.queries)
    # Verify extra_metrics schema §4.2.D
    svd_k10 = next(r for r in res["records"] if r.algorithm_name == "funk_svd" and r.eval_k == 10)
    assert "macroUser" in svd_k10.extra_metrics
    assert "confidenceInterval95" in svd_k10.extra_metrics
    assert "pairedTestVsBaseline" in svd_k10.extra_metrics
    assert "longTailShareAt10" in svd_k10.extra_metrics


def test_run_offline_evaluation_expanding_kfold_aggregates_folds(tmp_path: Path) -> None:
    bundle = _make_eval_dataset(n_users=10, n_movies=14)
    cfg = RecSysConfig(
        funk_svd=FunkSvdConfig(k=4, epochs=4, patience=2),
        evaluation=EvalConfig(test_ratio=0.2, n_folds=3, min_train_ratings=3, k_values=(5, 10)),
    )
    res = run_offline_evaluation(
        bundle,
        protocol="temporal_expanding_5fold",
        cfg=cfg,
        conn=None,
        output_dir=tmp_path,
        algorithms=("baseline_bias", "funk_svd", "switching_hybrid_mmr"),
        seed=42,
        export_reports=False,
    )
    assert res["experiment_type"] == "offline_kfold"
    assert len(res["summary_df"]) == 3
    svd_k10 = next(r for r in res["records"] if r.algorithm_name == "funk_svd" and r.eval_k == 10)
    assert len(svd_k10.extra_metrics.get("perFold", [])) >= 1


def test_export_report_artifacts_writes_markdown_csv_and_png(tmp_path: Path) -> None:
    summary = pd.DataFrame([
        {
            "algorithm_name": "baseline_bias",
            "rmse": 0.91,
            "ndcg_at_10": 0.25,
            "ild": 0.40,
            "catalog_coverage": 0.15,
            "avg_latency_ms": 1.2,
        },
        {
            "algorithm_name": "funk_svd",
            "rmse": 0.86,
            "ndcg_at_10": 0.31,
            "ild": 0.48,
            "catalog_coverage": 0.22,
            "avg_latency_ms": 1.5,
        },
        {
            "algorithm_name": "switching_hybrid_mmr",
            "rmse": 0.87,
            "ndcg_at_10": 0.33,
            "ild": 0.64,
            "catalog_coverage": 0.38,
            "avg_latency_ms": 2.4,
        },
    ])
    paths = export_report_artifacts(summary, out_dir=tmp_path, run_tag="test_run")
    assert paths["csv"].exists()
    assert paths["md"].exists()
    assert paths["rmse_png"].exists() and paths["rmse_png"].name == "rmse_comparison.png"
    assert paths["pareto_png"].exists() and paths["pareto_png"].name == "ndcg_vs_ild_pareto.png"
    assert paths["rmse_png"].read_bytes().startswith(b"\x89PNG\r\n\x1a\n")
    assert paths["pareto_png"].read_bytes().startswith(b"\x89PNG\r\n\x1a\n")


def test_export_report_artifacts_handles_cold_warm_nan_ci_and_prefix(tmp_path: Path) -> None:
    summary = pd.DataFrame([
        {
            "algorithm_name": "baseline_bias",
            "rmse": 0.92,
            "rmse_ci_low": float("nan"),
            "rmse_ci_high": float("nan"),
            "ndcg_at_10": 0.22,
            "intra_list_diversity": 0.39,
            "catalog_coverage": 0.14,
            "rmse_p_value": 1.0,
            "ndcg_p_value": 1.0,
            "avg_latency_ms": 0.9,
        },
        {
            "algorithm_name": "funk_svd",
            "rmse": 0.85,
            "rmse_ci_low": 0.83,
            "rmse_ci_high": 0.87,
            "ndcg_at_10": 0.30,
            "intra_list_diversity": 0.49,
            "catalog_coverage": 0.25,
            "rmse_p_value": 0.0004,
            "ndcg_p_value": 0.0012,
            "avg_latency_ms": 1.4,
        },
    ])
    cohort_df = pd.DataFrame([
        {"algorithm_name": "baseline_bias", "cohort": "cold", "ndcg_at_10": 0.12, "recall_at_10": 0.15, "rmse": 0.98, "n_users": 20, "cohort_source": "prefix_masked_5"},
        {"algorithm_name": "baseline_bias", "cohort": "warm", "ndcg_at_10": 0.24, "recall_at_10": 0.28, "rmse": 0.91, "n_users": 50, "cohort_source": "prefix_masked_5"},
        {"algorithm_name": "funk_svd", "cohort": "cold", "ndcg_at_10": 0.18, "recall_at_10": 0.21, "rmse": 0.94, "n_users": 20, "cohort_source": "prefix_masked_5"},
        {"algorithm_name": "funk_svd", "cohort": "warm", "ndcg_at_10": 0.32, "recall_at_10": 0.36, "rmse": 0.84, "n_users": 50, "cohort_source": "prefix_masked_5"},
    ])
    paths = export_report_artifacts(
        summary,
        out_dir=tmp_path,
        run_tag="kfold_run",
        cohort_summary_df=cohort_df,
        prefix_charts=True,
    )
    assert paths["cold_warm_png"].exists()
    assert paths["cold_warm_png"].name == "kfold_run_cold_vs_warm_ndcg.png"
    md_text = paths["md"].read_text(encoding="utf-8")
    assert "0.8500" in md_text
    assert "kfold_run_rmse_comparison.png" in md_text


def test_eval_cli_offline_csv_runs_end_to_end_without_db_and_validates_args(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    assert eval_cli.parse_algorithms_arg("all") == DEFAULT_EVAL_ALGORITHMS
    assert eval_cli.parse_algorithms_arg("funk_svd, baseline_bias") == (
        "baseline_bias",
        "funk_svd",
    )
    with pytest.raises(ValueError, match="Unknown algorithm"):
        eval_cli.parse_algorithms_arg("nonexistent_algo")

    csv_dir = tmp_path / "ml_csv"
    csv_dir.mkdir()
    pd.DataFrame([
        {"movieId": i, "title": f"Film {i} (2020)", "genres": "Sci-Fi|Thriller" if i % 2 == 0 else "Drama|Crime"}
        for i in range(1, 13)
    ]).to_csv(csv_dir / "movies.csv", index=False)

    base_ts = 1_640_995_200  # 2022-01-01T00:00:00Z
    rating_rows = []
    step = 0
    for uid in range(1, 7):
        for mid in range(1, 11):
            rating_rows.append({
                "userId": uid,
                "movieId": mid,
                "rating": 4.5 if (uid + mid) % 2 == 0 else 2.5,
                "timestamp": base_ts + step * 86400,
            })
            step += 1
        for mid in (11, 12):
            rating_rows.append({
                "userId": uid,
                "movieId": mid,
                "rating": 4.5,
                "timestamp": base_ts + (500 + uid * 2 + mid) * 86400,
            })
    pd.DataFrame(rating_rows).to_csv(csv_dir / "ratings.csv", index=False)

    def _forbid_db(*args: Any, **kwargs: Any) -> Any:
        raise AssertionError("db_connection must not be called in --offline-csv mode")

    monkeypatch.setattr(eval_cli, "db_connection", _forbid_db)

    out_dir = tmp_path / "reports"
    exit_code = eval_cli.main([
        "--mode", "offline",
        "--protocol", "temporal_global_split",
        "--offline-csv",
        "--csv-dir", str(csv_dir),
        "--output-dir", str(out_dir),
        "--algorithms", "baseline_bias,funk_svd,switching_hybrid_mmr",
        "--seed", "42",
    ])
    assert exit_code == 0
    captured = capsys.readouterr()
    assert "baseline_bias" in captured.out
    assert (out_dir / "rmse_comparison.png").exists()
    assert (out_dir / "ndcg_vs_ild_pareto.png").exists()


def test_eval_cli_unimplemented_task15_modes_exit_cleanly(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    import builtins

    real_import = builtins.__import__

    def _block_task15(name: str, *args: Any, **kwargs: Any) -> Any:
        if name.startswith("recsys.simulation") or name.endswith("interleaving_analyzer"):
            raise ModuleNotFoundError(f"No module named '{name}'")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", _block_task15)
    assert eval_cli.main(["--mode", "persona"]) == 2
    assert "Task 15" in capsys.readouterr().err
    assert eval_cli.main(["--mode", "interleaving"]) == 2
    assert "Task 15" in capsys.readouterr().err


def test_run_offline_evaluation_aligns_macro_rmse_with_macro_ci_in_summary_df(
    tmp_path: Path,
) -> None:
    bundle = _make_eval_dataset(n_users=10, n_movies=14)
    cfg = RecSysConfig(
        funk_svd=FunkSvdConfig(k=4, epochs=4, patience=2),
        evaluation=EvalConfig(test_ratio=0.2, n_folds=3, min_train_ratings=5, k_values=(5, 10)),
    )
    res = run_offline_evaluation(
        bundle,
        protocol="temporal_global_split",
        cfg=cfg,
        conn=None,
        output_dir=tmp_path,
        algorithms=("baseline_bias", "funk_svd"),
        seed=42,
        export_reports=True,
    )
    summary_df = res["summary_df"]
    assert "macro_rmse" in summary_df.columns
    for _, row in summary_df.iterrows():
        lo = float(row["rmse_ci_low"])
        hi = float(row["rmse_ci_high"])
        macro_val = float(row["macro_rmse"])
        assert lo <= macro_val <= hi
        assert macro_val == pytest.approx((lo + hi) / 2.0, abs=1e-9)


def test_run_offline_evaluation_rolls_back_and_marks_run_failed_on_error() -> None:
    bundle = _make_eval_dataset(n_users=10, n_movies=14)
    cfg = RecSysConfig(
        funk_svd=FunkSvdConfig(k=4, epochs=3, patience=2),
        evaluation=EvalConfig(test_ratio=0.2, n_folds=3, min_train_ratings=5, k_values=(5, 10)),
    )
    fail_conn = FakeEvalConn(fail_on_metrics=True)
    with pytest.raises(RuntimeError, match="simulated metrics insert error"):
        run_offline_evaluation(
            bundle,
            protocol="temporal_global_split",
            cfg=cfg,
            conn=fail_conn,
            algorithms=("baseline_bias", "funk_svd"),
            seed=42,
            export_reports=False,
        )
    assert fail_conn.rollbacks >= 1
    assert any(
        "SET status = 'failed'" in sql and "completed_at = NOW()" in sql
        for sql, _ in fail_conn.cur.queries
    )


def test_run_offline_evaluation_uses_natural_temporal_when_enough_cold_users(
    tmp_path: Path,
) -> None:
    movies_df = pd.DataFrame([
        {
            "id": mid,
            "title": f"Movie {mid}",
            "genres": ["Sci-Fi", "Thriller"] if mid % 2 == 0 else ["Drama", "Crime"],
            "tags": ["space"],
            "moods": ["mind-bending"],
            "synopsis": f"Plot summary for movie {mid}.",
            "release_year": 2020,
            "runtime_minutes": 100,
        }
        for mid in range(1, 17)
    ])
    base_ts = pd.Timestamp("2022-01-01", tz="UTC")
    rows: list[dict[str, Any]] = []
    # 6 warm users (12 train ratings each -> 72 train ratings)
    step = 0
    for uid in range(1, 7):
        for mid in range(1, 13):
            rows.append({
                "user_id": uid,
                "movie_id": mid,
                "rating": 4.5 if mid % 2 == 0 else 2.5,
                "rated_at": base_ts + pd.Timedelta(days=step),
                "source": "movielens",
            })
            step += 1
    # 6 cold users (3 train ratings each -> 18 train ratings; total train = 90)
    for uid in range(101, 107):
        for mid in (1, 2, 3):
            rows.append({
                "user_id": uid,
                "movie_id": mid,
                "rating": 4.5,
                "rated_at": base_ts + pd.Timedelta(days=step),
                "source": "movielens",
            })
            step += 1
    # Test window (last 20% ~23 ratings): 6 cold users with >=1 relevant rating (>=4.0) + warm users
    for idx, uid in enumerate(range(101, 107)):
        for mid in (13, 14):
            rows.append({
                "user_id": uid,
                "movie_id": mid,
                "rating": 4.5,
                "rated_at": base_ts + pd.Timedelta(days=500 + idx * 3 + mid),
                "source": "movielens",
            })
    for idx, uid in enumerate(range(1, 7)):
        for mid in (15, 16):
            rows.append({
                "user_id": uid,
                "movie_id": mid,
                "rating": 4.5,
                "rated_at": base_ts + pd.Timedelta(days=600 + idx * 3 + mid),
                "source": "movielens",
            })

    users_df = pd.DataFrame([
        {"id": uid, "is_synthetic": False, "preferred_genres": [], "preferred_moods": []}
        for uid in list(range(1, 7)) + list(range(101, 107))
    ])
    bundle = DatasetBundle(
        movies_df=movies_df,
        ratings_df=pd.DataFrame(rows),
        watch_history_df=pd.DataFrame(columns=["user_id", "movie_id", "progress_percent", "completed", "updated_at"]),
        watchlist_df=pd.DataFrame(columns=["user_id", "movie_id", "added_at"]),
        users_df=users_df,
    )
    cfg = RecSysConfig(
        funk_svd=FunkSvdConfig(k=4, epochs=3, patience=2),
        evaluation=EvalConfig(test_ratio=0.22, n_folds=3, min_train_ratings=5, k_values=(5, 10)),
    )
    res = run_offline_evaluation(
        bundle,
        protocol="temporal_global_split",
        cfg=cfg,
        conn=None,
        output_dir=tmp_path,
        algorithms=("baseline_bias", "funk_svd"),
        seed=42,
        export_reports=False,
    )
    assert res["cohort_source"] == "natural_temporal"
    assert set(res["cohort_summary_df"]["cohort_source"]) == {"natural_temporal"}

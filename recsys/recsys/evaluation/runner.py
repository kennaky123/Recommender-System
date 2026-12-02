"""Offline evaluation orchestrator, Domain D persistence, and report/chart exporter."""

from __future__ import annotations

import json
import math
import subprocess
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import numpy as np
import pandas as pd
from matplotlib.backends.backend_agg import FigureCanvasAgg
from matplotlib.figure import Figure
from tabulate import tabulate

from recsys.config import RecSysConfig, load_config
from recsys.db.loader import DatasetBundle, filter_real_records
from recsys.evaluation.metrics import EvaluationResult, evaluate_predictions
from recsys.evaluation.splits import (
    SplitResult,
    build_cold_start_prefix_split,
    build_split_config_payload,
    temporal_expanding_kfold,
    temporal_global_split,
)
from recsys.evaluation.stats import (
    sanitize_json_floats,
    summarize_with_ci_and_tests,
)
from recsys.models import (
    BaseRecommender,
    BaselineBiasRecommender,
    BordaHybridRecommender,
    FunkSvdBiasRecommender,
    GlobalMeanRecommender,
    ItemKnnAdjustedCosineRecommender,
    SwitchingHybridRecommender,
    TfidfContentRecommender,
    UserKnnPearsonRecommender,
    WeightedSlopeOneRecommender,
)
from recsys.models.baseline import prepare_clean_ratings

DEFAULT_EVAL_ALGORITHMS: tuple[str, ...] = (
    "global_mean",
    "baseline_bias",
    "user_knn",
    "item_knn",
    "funk_svd",
    "slope_one",
    "tfidf_cb",
    "switching_hybrid",
    "switching_hybrid_mmr",
    "borda_hybrid",
)

PROTOCOL_TO_EXPERIMENT_TYPE: dict[str, str] = {
    "temporal_global_split": "offline_temporal",
    "temporal_expanding_5fold": "offline_kfold",
}

_VALID_EXPERIMENT_TYPES = frozenset(
    {
        "offline_temporal",
        "offline_kfold",
        "persona_simulation",
        "online_interleaving_eval",
    }
)

_HYBRID_ALGORITHMS = frozenset(
    {"switching_hybrid", "switching_hybrid_mmr", "borda_hybrid"}
)

_BASELINE_DEPENDENTS = frozenset(
    {"baseline_bias", "user_knn", "item_knn", "slope_one"}
)

_MIN_NATURAL_COLD_USERS = 5

_INSERT_EXPERIMENT_RUN_SQL = """
INSERT INTO experiment_runs (
  name, experiment_type, split_config, dataset_stats, status, git_commit, notes
)
VALUES (%s, %s, %s::jsonb, %s::jsonb, 'running', %s, %s)
RETURNING id::text
""".strip()

_INSERT_EXPERIMENT_METRICS_SQL = """
INSERT INTO experiment_metrics (
  run_id, algorithm_name, hyperparams, eval_k,
  rmse, mae, nmae,
  precision_at_k, recall_at_k, f1_at_k, mrr, ndcg_at_k,
  catalog_coverage, intra_list_diversity, novelty, serendipity,
  avg_latency_ms, extra_metrics
)
VALUES (
  %s, %s, %s::jsonb, %s,
  %s, %s, %s,
  %s, %s, %s, %s, %s,
  %s, %s, %s, %s,
  %s, %s::jsonb
)
""".strip()


@dataclass(frozen=True)
class MetricRecord:
    """Single row matching `experiment_metrics` (`backend_schema.md §3.4` Table 17)."""

    algorithm_name: str
    eval_k: int
    hyperparams: dict[str, Any]
    rmse: float | None
    mae: float | None
    nmae: float | None
    precision_at_k: float | None
    recall_at_k: float | None
    f1_at_k: float | None
    mrr: float | None
    ndcg_at_k: float | None
    catalog_coverage: float | None
    intra_list_diversity: float | None
    novelty: float | None
    serendipity: float | None
    avg_latency_ms: float | None
    extra_metrics: dict[str, Any]


def _dumps_jsonb(payload: Mapping[str, Any]) -> str:
    return json.dumps(sanitize_json_floats(dict(payload)), allow_nan=False)


def _finite_or_none(value: float | None) -> float | None:
    if value is None:
        return None
    f = float(value)
    return f if math.isfinite(f) else None


def _to_utc_timestamp(ts: pd.Timestamp) -> pd.Timestamp:
    stamp = pd.Timestamp(ts)
    if stamp.tzinfo is None:
        return stamp.tz_localize("UTC")
    return stamp.tz_convert("UTC")


def get_git_commit_short(cwd: Path | None = None) -> str | None:
    """Safely read short git HEAD hash, returning None if git is unavailable or fails."""
    target_cwd = str(cwd) if cwd is not None else None
    try:
        proc = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=target_cwd,
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None

    if proc.returncode != 0:
        return None
    short = proc.stdout.strip()
    return short or None


def create_experiment_run(
    conn: Any,
    *,
    name: str,
    experiment_type: str,
    split_config: Mapping[str, Any],
    dataset_stats: Mapping[str, Any],
    git_commit: str | None = None,
    notes: str | None = None,
) -> str:
    """Insert an `experiment_runs` record with `status='running'` and commit it immediately."""
    if experiment_type not in _VALID_EXPERIMENT_TYPES:
        raise ValueError(
            f"Unsupported experiment_type {experiment_type!r}; expected one of {sorted(_VALID_EXPERIMENT_TYPES)}."
        )
    with conn.cursor() as cur:
        cur.execute(
            _INSERT_EXPERIMENT_RUN_SQL,
            (
                str(name),
                experiment_type,
                _dumps_jsonb(split_config),
                _dumps_jsonb(dataset_stats),
                git_commit,
                notes,
            ),
        )
        row = cur.fetchone()
    conn.commit()
    if row is None or not row[0]:
        raise RuntimeError("Failed to retrieve generated experiment_runs.id")
    return str(row[0])


def insert_experiment_metrics(
    conn: Any,
    run_id: str,
    records: Sequence[MetricRecord],
) -> int:
    """Bulk-insert `MetricRecord` rows into `experiment_metrics`."""
    if not records:
        return 0
    rows = [
        (
            str(run_id),
            str(rec.algorithm_name),
            _dumps_jsonb(rec.hyperparams),
            int(rec.eval_k),
            _finite_or_none(rec.rmse),
            _finite_or_none(rec.mae),
            _finite_or_none(rec.nmae),
            _finite_or_none(rec.precision_at_k),
            _finite_or_none(rec.recall_at_k),
            _finite_or_none(rec.f1_at_k),
            _finite_or_none(rec.mrr),
            _finite_or_none(rec.ndcg_at_k),
            _finite_or_none(rec.catalog_coverage),
            _finite_or_none(rec.intra_list_diversity),
            _finite_or_none(rec.novelty),
            _finite_or_none(rec.serendipity),
            _finite_or_none(rec.avg_latency_ms),
            _dumps_jsonb(rec.extra_metrics),
        )
        for rec in records
    ]
    with conn.cursor() as cur:
        cur.executemany(_INSERT_EXPERIMENT_METRICS_SQL, rows)
    return len(rows)


def finalize_experiment_run(
    conn: Any,
    run_id: str,
    *,
    dataset_stats: Mapping[str, Any] | None = None,
    notes: str | None = None,
) -> None:
    """Mark an `experiment_runs` record as `'completed'` and commit atomically."""
    set_clauses = ["status = 'completed'", "completed_at = NOW()"]
    params: list[Any] = []
    if dataset_stats is not None:
        set_clauses.append("dataset_stats = %s::jsonb")
        params.append(_dumps_jsonb(dataset_stats))
    if notes is not None:
        set_clauses.append("notes = %s")
        params.append(str(notes))
    params.append(str(run_id))

    sql = f"UPDATE experiment_runs SET {', '.join(set_clauses)} WHERE id = %s"
    with conn.cursor() as cur:
        cur.execute(sql, tuple(params))
    conn.commit()


def fail_experiment_run(conn: Any, run_id: str, error_message: str) -> None:
    """Mark an `experiment_runs` record as `'failed'` with truncated error notes."""
    truncated = str(error_message)[:2000]
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE experiment_runs SET status = 'failed', completed_at = NOW(), notes = %s WHERE id = %s",
            (truncated, str(run_id)),
        )
    conn.commit()


def filter_aux_tables_by_cutoff(
    watch_history_df: pd.DataFrame,
    watchlist_df: pd.DataFrame,
    cutoff_timestamp: pd.Timestamp | None,
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Filter watch_history and watchlist tables strictly to `<= cutoff_timestamp` (anti-leakage)."""
    if cutoff_timestamp is None:
        return watch_history_df.copy(), watchlist_df.copy()

    cutoff_utc = _to_utc_timestamp(cutoff_timestamp)

    wh = watch_history_df.copy()
    if not wh.empty and "updated_at" in wh.columns:
        ts = pd.to_datetime(wh["updated_at"], utc=True, errors="coerce")
        wh = wh.loc[ts.notna() & (ts <= cutoff_utc)].reset_index(drop=True)

    wl = watchlist_df.copy()
    if not wl.empty and "added_at" in wl.columns:
        ts = pd.to_datetime(wl["added_at"], utc=True, errors="coerce")
        wl = wl.loc[ts.notna() & (ts <= cutoff_utc)].reset_index(drop=True)

    return wh, wl


def build_popularity_rankings(
    train_df: pd.DataFrame,
    k_values: Sequence[int],
) -> tuple[dict[int, int], dict[int, set[int]]]:
    """Compute per-movie train rating counts and Popularity Top-K sets for Serendipity."""
    if train_df.empty:
        return {}, {int(k): set() for k in k_values}

    clean = prepare_clean_ratings(train_df)
    if clean.empty:
        return {}, {int(k): set() for k in k_values}

    counts_series = clean.groupby("movie_id", sort=True)["user_id"].nunique()
    train_item_user_counts = {int(mid): int(cnt) for mid, cnt in counts_series.items()}
    ordered_movies = [
        mid
        for mid, _ in sorted(
            train_item_user_counts.items(),
            key=lambda item: (-item[1], item[0]),
        )
    ]
    popularity_top_k = {
        int(k): set(ordered_movies[: max(0, int(k))]) for k in k_values
    }
    return train_item_user_counts, popularity_top_k


def fit_evaluation_models(
    train_df: pd.DataFrame,
    movies_df: pd.DataFrame,
    *,
    algorithms: Sequence[str],
    cfg: RecSysConfig,
    seed: int,
    watch_history_df: pd.DataFrame | None = None,
    watchlist_df: pd.DataFrame | None = None,
    users_df: pd.DataFrame | None = None,
) -> dict[str, BaseRecommender]:
    """Fit requested models once on `train_df` and reuse base models across Hybrids."""
    algo_list = tuple(algorithms)
    unknown = [a for a in algo_list if a not in DEFAULT_EVAL_ALGORITHMS]
    if unknown:
        raise ValueError(
            f"Unknown evaluation algorithm(s): {', '.join(unknown)}. "
            f"Valid options: {', '.join(DEFAULT_EVAL_ALGORITHMS)}."
        )

    requested = set(algo_list)
    needs_hybrid = bool(requested & _HYBRID_ALGORITHMS)
    needs_baseline = needs_hybrid or bool(requested & _BASELINE_DEPENDENTS)
    needs_tfidf = needs_hybrid or "tfidf_cb" in requested
    needs_svd = needs_hybrid or "funk_svd" in requested
    needs_iknn = needs_hybrid or "item_knn" in requested
    needs_uknn = needs_hybrid or "user_knn" in requested
    needs_slope = "slope_one" in requested
    needs_global_mean = "global_mean" in requested

    clean = prepare_clean_ratings(train_df)

    fitted: dict[str, BaseRecommender] = {}
    shared_baseline: BaselineBiasRecommender | None = None
    shared_tfidf: TfidfContentRecommender | None = None
    shared_svd: FunkSvdBiasRecommender | None = None
    shared_iknn: ItemKnnAdjustedCosineRecommender | None = None
    shared_uknn: UserKnnPearsonRecommender | None = None

    if needs_global_mean:
        fitted["global_mean"] = GlobalMeanRecommender().fit(clean, movies_df)

    if needs_baseline:
        shared_baseline = BaselineBiasRecommender.from_config(cfg.baseline_bias).fit(
            clean, movies_df
        )
        if "baseline_bias" in requested:
            fitted["baseline_bias"] = shared_baseline

    if needs_tfidf:
        shared_tfidf = TfidfContentRecommender.from_config(cfg.tfidf_cb).fit(
            clean,
            movies_df,
            watch_history_df=watch_history_df,
            watchlist_df=watchlist_df,
            users_df=users_df,
        )
        if "tfidf_cb" in requested:
            fitted["tfidf_cb"] = shared_tfidf

    if needs_svd:
        shared_svd = FunkSvdBiasRecommender.from_config(cfg.funk_svd, seed=seed).fit(
            clean, movies_df
        )
        if "funk_svd" in requested:
            fitted["funk_svd"] = shared_svd

    if needs_iknn:
        shared_iknn = ItemKnnAdjustedCosineRecommender.from_config(cfg.item_knn).fit(
            clean, movies_df, baseline=shared_baseline
        )
        if "item_knn" in requested:
            fitted["item_knn"] = shared_iknn

    if needs_uknn:
        shared_uknn = UserKnnPearsonRecommender.from_config(cfg.user_knn).fit(
            clean, movies_df, baseline=shared_baseline
        )
        if "user_knn" in requested:
            fitted["user_knn"] = shared_uknn

    if needs_slope:
        fitted["slope_one"] = WeightedSlopeOneRecommender.from_config(cfg.slope_one).fit(
            clean, movies_df, baseline=shared_baseline
        )

    if "switching_hybrid" in requested:
        fitted["switching_hybrid"] = SwitchingHybridRecommender.from_config(
            cfg.hybrid, use_mmr=False, seed=seed
        ).fit(
            clean,
            movies_df,
            baseline=shared_baseline,
            funk_svd=shared_svd,
            item_knn=shared_iknn,
            user_knn=shared_uknn,
            tfidf_cb=shared_tfidf,
        )

    if "switching_hybrid_mmr" in requested:
        fitted["switching_hybrid_mmr"] = SwitchingHybridRecommender.from_config(
            cfg.hybrid, use_mmr=True, seed=seed
        ).fit(
            clean,
            movies_df,
            baseline=shared_baseline,
            funk_svd=shared_svd,
            item_knn=shared_iknn,
            user_knn=shared_uknn,
            tfidf_cb=shared_tfidf,
        )

    if "borda_hybrid" in requested:
        fitted["borda_hybrid"] = BordaHybridRecommender.from_config(
            cfg.hybrid, seed=seed
        ).fit(
            clean,
            movies_df,
            baseline=shared_baseline,
            funk_svd=shared_svd,
            item_knn=shared_iknn,
            user_knn=shared_uknn,
            tfidf_cb=shared_tfidf,
        )

    return {algo: fitted[algo] for algo in algo_list}


def _extract_tfidf_vectors(
    models: Mapping[str, BaseRecommender],
    train_df: pd.DataFrame,
    movies_df: pd.DataFrame,
    cfg: RecSysConfig,
) -> dict[int, dict[str, float]]:
    tfidf_model = models.get("tfidf_cb")
    if isinstance(tfidf_model, TfidfContentRecommender):
        return tfidf_model.movie_vectors
    for model in models.values():
        comps = getattr(model, "_components", None)
        comp_tfidf = getattr(comps, "tfidf_cb", None) if comps is not None else None
        if isinstance(comp_tfidf, TfidfContentRecommender):
            return comp_tfidf.movie_vectors
    temp_tfidf = TfidfContentRecommender.from_config(cfg.tfidf_cb).fit(
        prepare_clean_ratings(train_df), movies_df
    )
    return temp_tfidf.movie_vectors


def _evaluate_models_on_test(
    models: Mapping[str, BaseRecommender],
    test_df: pd.DataFrame,
    train_df: pd.DataFrame,
    movies_df: pd.DataFrame,
    train_seen_by_user: Mapping[int, set[int]],
    movie_tfidf_vecs: Mapping[int, Mapping[str, float]],
    *,
    k_values: Sequence[int],
    relevance_threshold: float,
) -> tuple[dict[str, EvaluationResult], dict[str, float]]:
    all_movie_ids = (
        [int(mid) for mid in movies_df["id"].tolist()]
        if not movies_df.empty and "id" in movies_df.columns
        else []
    )
    n_train_users = (
        int(train_df["user_id"].nunique()) if not train_df.empty else 0
    )
    train_item_user_counts, popularity_top_k = build_popularity_rankings(
        train_df, k_values
    )
    max_k = max(int(k) for k in k_values)

    if test_df.empty:
        empty_preds = pd.DataFrame(
            columns=["user_id", "movie_id", "rating", "predicted_rating"]
        )
        results: dict[str, EvaluationResult] = {}
        latencies: dict[str, float] = {}
        for algo_name in models:
            results[algo_name] = evaluate_predictions(
                empty_preds,
                {},
                all_movie_ids,
                movie_tfidf_vecs,
                train_item_user_counts,
                popularity_top_k,
                n_train_users=n_train_users,
                k_values=k_values,
                relevance_threshold=relevance_threshold,
            )
            latencies[algo_name] = 0.0
        return results, latencies

    test_uids = [int(u) for u in test_df["user_id"].tolist()]
    test_mids = [int(m) for m in test_df["movie_id"].tolist()]
    test_ratings = [float(r) for r in test_df["rating"].tolist()]
    unique_test_users = sorted(set(test_uids))

    results = {}
    latencies = {}
    for algo_name, model in models.items():
        predicted_ratings = [
            float(model.predict_score(uid, mid))
            for uid, mid in zip(test_uids, test_mids)
        ]
        preds_df = pd.DataFrame(
            {
                "user_id": test_uids,
                "movie_id": test_mids,
                "rating": test_ratings,
                "predicted_rating": predicted_ratings,
            }
        )

        t0 = time.perf_counter()
        recs_by_user: dict[int, list[int]] = {}
        for uid in unique_test_users:
            excluded = train_seen_by_user.get(uid, set())
            top_items = model.recommend_top_k(
                uid, max_k, exclude_movie_ids=excluded
            )
            recs_by_user[uid] = [int(mid) for mid, _ in top_items]
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        latencies[algo_name] = (
            elapsed_ms / float(len(unique_test_users)) if unique_test_users else 0.0
        )

        results[algo_name] = evaluate_predictions(
            preds_df,
            recs_by_user,
            all_movie_ids,
            movie_tfidf_vecs,
            train_item_user_counts,
            popularity_top_k,
            n_train_users=n_train_users,
            k_values=k_values,
            relevance_threshold=relevance_threshold,
        )

    return results, latencies


def _per_user_metric_map(
    eval_res: EvaluationResult, k: int
) -> dict[str, dict[int, float]]:
    summary = eval_res.by_k[k]
    return {
        "rmse": dict(eval_res.accuracy.per_user_rmse),
        "mae": dict(eval_res.accuracy.per_user_mae),
        f"precision_at_{k}": dict(summary.per_user["precision"]),
        f"recall_at_{k}": dict(summary.per_user["recall"]),
        f"f1_at_{k}": dict(summary.per_user["f1"]),
        "mrr": dict(summary.per_user["mrr"]),
        f"ndcg_at_{k}": dict(summary.per_user["ndcg"]),
        "intra_list_diversity": dict(summary.per_user["ild"]),
        "novelty": dict(summary.per_user["novelty"]),
        "serendipity": dict(summary.per_user["serendipity"]),
    }


def _evaluate_cold_warm_cohorts(
    split: SplitResult,
    main_models: Mapping[str, BaseRecommender],
    main_tfidf_vecs: Mapping[int, Mapping[str, float]],
    bundle: DatasetBundle,
    *,
    algorithms: Sequence[str],
    cfg: RecSysConfig,
    seed: int,
    primary_k: int,
) -> tuple[str, pd.DataFrame, dict[str, dict[str, dict[str, float | int | None]]]]:
    rel_thr = float(cfg.evaluation.relevance_threshold)
    cold_df = split.cold_start_test_df
    natural_relevant_users = (
        int(cold_df.loc[cold_df["rating"] >= rel_thr, "user_id"].nunique())
        if not cold_df.empty
        else 0
    )

    if natural_relevant_users >= _MIN_NATURAL_COLD_USERS:
        cohort_source = "natural_temporal"
        cold_eval_results, _ = _evaluate_models_on_test(
            main_models,
            cold_df,
            split.train_df,
            bundle.movies_df,
            split.train_seen_by_user,
            main_tfidf_vecs,
            k_values=(primary_k,),
            relevance_threshold=rel_thr,
        )
    else:
        cohort_source = "prefix_masked_5"
        cold_split = build_cold_start_prefix_split(
            split,
            prefix_ratings=5,
            cold_start_threshold=cfg.hybrid.cold_start_threshold,
        )
        if cold_split.cold_start_test_df.empty or cold_split.train_df.empty:
            cold_eval_results = {}
        else:
            wh_cold, wl_cold = filter_aux_tables_by_cutoff(
                bundle.watch_history_df,
                bundle.watchlist_df,
                cold_split.cutoff_timestamp,
            )
            cold_models = fit_evaluation_models(
                cold_split.train_df,
                bundle.movies_df,
                algorithms=algorithms,
                cfg=cfg,
                seed=seed,
                watch_history_df=wh_cold,
                watchlist_df=wl_cold,
                users_df=bundle.users_df,
            )
            cold_tfidf_vecs = _extract_tfidf_vectors(
                cold_models, cold_split.train_df, bundle.movies_df, cfg
            )
            cold_eval_results, _ = _evaluate_models_on_test(
                cold_models,
                cold_split.cold_start_test_df,
                cold_split.train_df,
                bundle.movies_df,
                cold_split.train_seen_by_user,
                cold_tfidf_vecs,
                k_values=(primary_k,),
                relevance_threshold=rel_thr,
            )

    if split.warm_test_df.empty:
        warm_eval_results: dict[str, EvaluationResult] = {}
    else:
        warm_eval_results, _ = _evaluate_models_on_test(
            main_models,
            split.warm_test_df,
            split.train_df,
            bundle.movies_df,
            split.train_seen_by_user,
            main_tfidf_vecs,
            k_values=(primary_k,),
            relevance_threshold=rel_thr,
        )

    ndcg_col = f"ndcg_at_{primary_k}"
    recall_col = f"recall_at_{primary_k}"
    cohort_rows: list[dict[str, Any]] = []
    cohort_metrics_by_algo: dict[str, dict[str, dict[str, float | int | None]]] = {}

    for algo in algorithms:
        algo_cohorts: dict[str, dict[str, float | int | None]] = {}
        for cohort_name, source_map in (
            ("cold", cold_eval_results),
            ("warm", warm_eval_results),
        ):
            ev = source_map.get(algo)
            if ev is None:
                continue
            by_k = ev.by_k[primary_k]
            rmse_val = _finite_or_none(ev.accuracy.rmse)
            ndcg_val = _finite_or_none(by_k.ndcg_at_k)
            recall_val = _finite_or_none(by_k.recall_at_k)
            n_users = int(by_k.n_ranking_users)
            cohort_rows.append(
                {
                    "algorithm_name": algo,
                    "cohort": cohort_name,
                    ndcg_col: ndcg_val,
                    recall_col: recall_val,
                    "rmse": rmse_val,
                    "n_users": n_users,
                    "cohort_source": cohort_source,
                }
            )
            algo_cohorts[cohort_name] = {
                ndcg_col: ndcg_val,
                recall_col: recall_val,
                "rmse": rmse_val,
                "nUsers": n_users,
            }
        cohort_metrics_by_algo[algo] = algo_cohorts

    cohort_summary_df = pd.DataFrame(
        cohort_rows,
        columns=[
            "algorithm_name",
            "cohort",
            ndcg_col,
            recall_col,
            "rmse",
            "n_users",
            "cohort_source",
        ],
    )
    return cohort_source, cohort_summary_df, cohort_metrics_by_algo


def _mean_finite(values: Sequence[float | None]) -> float | None:
    finite = [float(v) for v in values if v is not None and math.isfinite(float(v))]
    if not finite:
        return None
    return float(sum(finite) / len(finite))


def _pool_fold_per_user_maps(
    fold_entries: Sequence[tuple[int, EvaluationResult]],
    k: int,
) -> dict[str, dict[int, float]]:
    pooled: dict[str, dict[int, float]] = {
        "rmse": {},
        "mae": {},
        f"precision_at_{k}": {},
        f"recall_at_{k}": {},
        f"f1_at_{k}": {},
        "mrr": {},
        f"ndcg_at_{k}": {},
        "intra_list_diversity": {},
        "novelty": {},
        "serendipity": {},
    }
    for fold_idx, eval_res in fold_entries:
        offset = int(fold_idx) * 10_000_000
        single_map = _per_user_metric_map(eval_res, k)
        for metric_key, user_scores in single_map.items():
            target = pooled[metric_key]
            for uid, score in user_scores.items():
                target[offset + int(uid)] = float(score)
    return pooled


def _build_metric_records_and_tables(
    *,
    algorithms: Sequence[str],
    hyperparams_by_algo: Mapping[str, dict[str, Any]],
    k_values: Sequence[int],
    primary_k: int,
    cohort_source: str,
    cohort_metrics_by_algo: Mapping[str, Mapping[str, Mapping[str, Any]]],
    single_results: Mapping[str, EvaluationResult] | None = None,
    single_latencies: Mapping[str, float] | None = None,
    fold_results: Sequence[tuple[int, Mapping[str, EvaluationResult], Mapping[str, float]]]
    | None = None,
) -> tuple[list[MetricRecord], pd.DataFrame, pd.DataFrame]:
    records: list[MetricRecord] = []
    all_k_rows: list[dict[str, Any]] = []
    summary_rows: list[dict[str, Any]] = []

    has_baseline = "baseline_bias" in algorithms

    for k in k_values:
        ndcg_key = f"ndcg_at_{k}"
        ndcg_camel = f"ndcgAt{k}"
        precision_key = f"precision_at_{k}"
        recall_key = f"recall_at_{k}"
        f1_key = f"f1_at_{k}"

        per_user_by_algo: dict[str, dict[str, dict[int, float]]] = {}
        if single_results is not None:
            for algo in algorithms:
                per_user_by_algo[algo] = _per_user_metric_map(single_results[algo], k)
        else:
            assert fold_results is not None
            for algo in algorithms:
                algo_folds = [(f_idx, res_map[algo]) for f_idx, res_map, _ in fold_results]
                per_user_by_algo[algo] = _pool_fold_per_user_maps(algo_folds, k)

        baseline_scores = per_user_by_algo.get("baseline_bias") if has_baseline else None

        for algo in algorithms:
            if single_results is not None:
                assert single_latencies is not None
                ev = single_results[algo]
                by_k = ev.by_k[k]
                rmse_val = _finite_or_none(ev.accuracy.rmse)
                mae_val = _finite_or_none(ev.accuracy.mae)
                nmae_val = _finite_or_none(ev.accuracy.nmae)
                p_val = _finite_or_none(by_k.precision_at_k)
                r_val = _finite_or_none(by_k.recall_at_k)
                f1_val = _finite_or_none(by_k.f1_at_k)
                mrr_val = _finite_or_none(by_k.mrr)
                ndcg_val = _finite_or_none(by_k.ndcg_at_k)
                cov_val = _finite_or_none(by_k.catalog_coverage)
                ild_val = _finite_or_none(by_k.intra_list_diversity)
                nov_val = _finite_or_none(by_k.novelty)
                ser_val = _finite_or_none(by_k.serendipity)
                long_tail_val = _finite_or_none(by_k.long_tail_share)
                lat_val = _finite_or_none(single_latencies[algo])
                per_fold_payload: list[dict[str, Any]] | None = None
            else:
                assert fold_results is not None
                algo_evs = [(f_idx, res_map[algo], lat_map[algo]) for f_idx, res_map, lat_map in fold_results]
                rmse_val = _mean_finite([ev.accuracy.rmse for _, ev, _ in algo_evs])
                mae_val = _mean_finite([ev.accuracy.mae for _, ev, _ in algo_evs])
                nmae_val = _mean_finite([ev.accuracy.nmae for _, ev, _ in algo_evs])
                p_val = _mean_finite([ev.by_k[k].precision_at_k for _, ev, _ in algo_evs])
                r_val = _mean_finite([ev.by_k[k].recall_at_k for _, ev, _ in algo_evs])
                f1_val = _mean_finite([ev.by_k[k].f1_at_k for _, ev, _ in algo_evs])
                mrr_val = _mean_finite([ev.by_k[k].mrr for _, ev, _ in algo_evs])
                ndcg_val = _mean_finite([ev.by_k[k].ndcg_at_k for _, ev, _ in algo_evs])
                cov_val = _mean_finite([ev.by_k[k].catalog_coverage for _, ev, _ in algo_evs])
                ild_val = _mean_finite([ev.by_k[k].intra_list_diversity for _, ev, _ in algo_evs])
                nov_val = _mean_finite([ev.by_k[k].novelty for _, ev, _ in algo_evs])
                ser_val = _mean_finite([ev.by_k[k].serendipity for _, ev, _ in algo_evs])
                long_tail_val = _mean_finite([ev.by_k[k].long_tail_share for _, ev, _ in algo_evs])
                lat_val = _mean_finite([lat for _, _, lat in algo_evs])
                per_fold_payload = [
                    {
                        "foldIndex": int(f_idx),
                        "rmse": _finite_or_none(ev.accuracy.rmse),
                        "mae": _finite_or_none(ev.accuracy.mae),
                        ndcg_camel: _finite_or_none(ev.by_k[k].ndcg_at_k),
                        f"recallAt{k}": _finite_or_none(ev.by_k[k].recall_at_k),
                        "intraListDiversity": _finite_or_none(ev.by_k[k].intra_list_diversity),
                        "catalogCoverage": _finite_or_none(ev.by_k[k].catalog_coverage),
                    }
                    for f_idx, ev, _ in algo_evs
                ]

            extra_fields: dict[str, Any] = {
                f"longTailShareAt{k}": long_tail_val,
                "cohortSource": cohort_source,
                "cohortMetrics": cohort_metrics_by_algo.get(algo, {}),
            }
            if per_fold_payload is not None:
                extra_fields["perFold"] = per_fold_payload

            extra_metrics = summarize_with_ci_and_tests(
                per_user_by_algo[algo],
                baseline_scores,
                micro_scores={
                    "rmse": rmse_val if rmse_val is not None else math.nan,
                    "mae": mae_val if mae_val is not None else math.nan,
                    "nmae": nmae_val if nmae_val is not None else math.nan,
                    ndcg_key: ndcg_val if ndcg_val is not None else math.nan,
                    "catalog_coverage": cov_val if cov_val is not None else math.nan,
                    "intra_list_diversity": ild_val if ild_val is not None else math.nan,
                },
                baseline_name="baseline_bias",
                primary_test_metric=ndcg_key,
                extra_fields=extra_fields,
            )

            rec = MetricRecord(
                algorithm_name=algo,
                eval_k=int(k),
                hyperparams=dict(hyperparams_by_algo.get(algo, {})),
                rmse=rmse_val,
                mae=mae_val,
                nmae=nmae_val,
                precision_at_k=p_val,
                recall_at_k=r_val,
                f1_at_k=f1_val,
                mrr=mrr_val,
                ndcg_at_k=ndcg_val,
                catalog_coverage=cov_val,
                intra_list_diversity=ild_val,
                novelty=nov_val,
                serendipity=ser_val,
                avg_latency_ms=lat_val,
                extra_metrics=extra_metrics,
            )
            records.append(rec)

            ci_map = extra_metrics.get("confidenceInterval95", {})
            macro_user_map = extra_metrics.get("macroUser", {})
            macro_rmse_val = _finite_or_none(macro_user_map.get("rmse"))
            rmse_ci = ci_map.get("rmse", [None, None])
            ndcg_ci = ci_map.get(ndcg_camel, [None, None])
            paired_all = extra_metrics.get("pairedTestsAll", {})
            rmse_p = paired_all.get("rmse", {}).get("pValue")
            ndcg_p = paired_all.get(ndcg_camel, {}).get("pValue")

            row_dict: dict[str, Any] = {
                "algorithm_name": algo,
                "eval_k": int(k),
                "rmse": rmse_val,
                "macro_rmse": macro_rmse_val,
                "rmse_ci_low": rmse_ci[0] if isinstance(rmse_ci, list) and len(rmse_ci) == 2 else None,
                "rmse_ci_high": rmse_ci[1] if isinstance(rmse_ci, list) and len(rmse_ci) == 2 else None,
                "mae": mae_val,
                "nmae": nmae_val,
                precision_key: p_val,
                recall_key: r_val,
                f1_key: f1_val,
                "mrr": mrr_val,
                ndcg_key: ndcg_val,
                "ndcg_ci_low": ndcg_ci[0] if isinstance(ndcg_ci, list) and len(ndcg_ci) == 2 else None,
                "ndcg_ci_high": ndcg_ci[1] if isinstance(ndcg_ci, list) and len(ndcg_ci) == 2 else None,
                "catalog_coverage": cov_val,
                "intra_list_diversity": ild_val,
                "novelty": nov_val,
                "serendipity": ser_val,
                "long_tail_share": long_tail_val,
                "avg_latency_ms": lat_val,
                "rmse_p_value": rmse_p,
                "ndcg_p_value": ndcg_p,
            }
            all_k_rows.append(row_dict)

            if int(k) == int(primary_k):
                algo_cohorts = cohort_metrics_by_algo.get(algo, {})
                summary_row = dict(row_dict)
                summary_row.pop("eval_k", None)
                summary_row[f"cold_{ndcg_key}"] = algo_cohorts.get("cold", {}).get(ndcg_key)
                summary_row[f"warm_{ndcg_key}"] = algo_cohorts.get("warm", {}).get(ndcg_key)
                summary_rows.append(summary_row)

    return records, pd.DataFrame(all_k_rows), pd.DataFrame(summary_rows)


def run_offline_evaluation(
    dataset: DatasetBundle,
    protocol: Literal[
        "temporal_global_split", "temporal_expanding_5fold"
    ] = "temporal_global_split",
    *,
    cfg: RecSysConfig | None = None,
    conn: Any | None = None,
    output_dir: Path | None = None,
    algorithms: Sequence[str] | None = None,
    seed: int | None = None,
    run_name: str | None = None,
    export_reports: bool = True,
    prefix_charts: bool = False,
) -> dict[str, Any]:
    """Run leakage-free offline evaluation across 10 models, persist to Domain D, and build reports."""
    if protocol not in PROTOCOL_TO_EXPERIMENT_TYPE:
        raise ValueError(
            f"Unsupported protocol {protocol!r}; expected one of {sorted(PROTOCOL_TO_EXPERIMENT_TYPE)}."
        )

    resolved_cfg = cfg if cfg is not None else load_config()
    effective_seed = resolved_cfg.seed if seed is None else int(seed)
    k_values = tuple(int(k) for k in resolved_cfg.evaluation.k_values)
    if not k_values:
        raise ValueError("evaluation.k_values must contain at least one positive integer.")
    primary_k = 10 if 10 in k_values else min(k_values, key=lambda val: abs(val - 10))

    selected_algorithms = (
        tuple(algorithms) if algorithms is not None else DEFAULT_EVAL_ALGORITHMS
    )
    unknown = [a for a in selected_algorithms if a not in DEFAULT_EVAL_ALGORITHMS]
    if unknown:
        raise ValueError(
            f"Unknown evaluation algorithm(s): {', '.join(unknown)}. "
            f"Valid options: {', '.join(DEFAULT_EVAL_ALGORITHMS)}."
        )

    real_users_df, real_ratings_df = filter_real_records(
        dataset.users_df, dataset.ratings_df
    )
    real_user_ids = (
        set(real_users_df["id"].astype(int).tolist())
        if not real_users_df.empty and "id" in real_users_df.columns
        else set()
    )
    clean_wh = dataset.watch_history_df.copy()
    if not clean_wh.empty and "user_id" in clean_wh.columns and real_user_ids:
        clean_wh = clean_wh.loc[clean_wh["user_id"].isin(real_user_ids)].reset_index(
            drop=True
        )
    clean_wl = dataset.watchlist_df.copy()
    if not clean_wl.empty and "user_id" in clean_wl.columns and real_user_ids:
        clean_wl = clean_wl.loc[clean_wl["user_id"].isin(real_user_ids)].reset_index(
            drop=True
        )
    clean_bundle = DatasetBundle(
        movies_df=dataset.movies_df,
        ratings_df=real_ratings_df,
        watch_history_df=clean_wh,
        watchlist_df=clean_wl,
        users_df=real_users_df,
    )

    experiment_type = PROTOCOL_TO_EXPERIMENT_TYPE[protocol]
    resolved_run_name = run_name or f"{protocol}_seed{effective_seed}"
    git_commit = get_git_commit_short()
    split_config = build_split_config_payload(
        protocol,
        test_ratio=resolved_cfg.evaluation.test_ratio,
        n_folds=resolved_cfg.evaluation.n_folds,
        min_train_ratings=resolved_cfg.evaluation.min_train_ratings,
        relevance_threshold=resolved_cfg.evaluation.relevance_threshold,
        k_values=k_values,
        random_seed=effective_seed,
        exclude_synthetic=True,
    )
    dataset_stats: dict[str, Any] = {
        "realUsers": int(real_users_df["id"].nunique())
        if not real_users_df.empty and "id" in real_users_df.columns
        else int(real_ratings_df["user_id"].nunique())
        if not real_ratings_df.empty
        else 0,
        "movies": int(dataset.movies_df["id"].nunique())
        if not dataset.movies_df.empty and "id" in dataset.movies_df.columns
        else 0,
        "realRatings": int(len(real_ratings_df)),
        "seed": effective_seed,
    }

    run_id: str | None = None
    if conn is not None:
        run_id = create_experiment_run(
            conn,
            name=resolved_run_name,
            experiment_type=experiment_type,
            split_config=split_config,
            dataset_stats=dataset_stats,
            git_commit=git_commit,
        )

    try:
        if protocol == "temporal_global_split":
            split = temporal_global_split(
                real_ratings_df,
                test_ratio=resolved_cfg.evaluation.test_ratio,
                min_train_ratings=resolved_cfg.evaluation.min_train_ratings,
                cold_start_threshold=resolved_cfg.hybrid.cold_start_threshold,
                users_df=real_users_df,
            )
            wh_train, wl_train = filter_aux_tables_by_cutoff(
                clean_wh, clean_wl, split.cutoff_timestamp
            )
            models = fit_evaluation_models(
                split.train_df,
                clean_bundle.movies_df,
                algorithms=selected_algorithms,
                cfg=resolved_cfg,
                seed=effective_seed,
                watch_history_df=wh_train,
                watchlist_df=wl_train,
                users_df=real_users_df,
            )
            movie_tfidf_vecs = _extract_tfidf_vectors(
                models, split.train_df, clean_bundle.movies_df, resolved_cfg
            )
            single_results, single_latencies = _evaluate_models_on_test(
                models,
                split.test_df,
                split.train_df,
                clean_bundle.movies_df,
                split.train_seen_by_user,
                movie_tfidf_vecs,
                k_values=k_values,
                relevance_threshold=resolved_cfg.evaluation.relevance_threshold,
            )
            cohort_source, cohort_summary_df, cohort_metrics_by_algo = (
                _evaluate_cold_warm_cohorts(
                    split,
                    models,
                    movie_tfidf_vecs,
                    clean_bundle,
                    algorithms=selected_algorithms,
                    cfg=resolved_cfg,
                    seed=effective_seed,
                    primary_k=primary_k,
                )
            )
            hyperparams_by_algo = {
                algo: model.get_hyperparams() for algo, model in models.items()
            }
            dataset_stats.update(
                {
                    "trainRatings": int(len(split.train_df)),
                    "testRatings": int(len(split.test_df)),
                    "evalUsers": int(split.test_df["user_id"].nunique())
                    if not split.test_df.empty
                    else 0,
                    "cohortSource": cohort_source,
                }
            )
            records, all_k_df, summary_df = _build_metric_records_and_tables(
                algorithms=selected_algorithms,
                hyperparams_by_algo=hyperparams_by_algo,
                k_values=k_values,
                primary_k=primary_k,
                cohort_source=cohort_source,
                cohort_metrics_by_algo=cohort_metrics_by_algo,
                single_results=single_results,
                single_latencies=single_latencies,
            )
        else:
            folds = temporal_expanding_kfold(
                real_ratings_df,
                n_folds=resolved_cfg.evaluation.n_folds,
                min_train_ratings=resolved_cfg.evaluation.min_train_ratings,
                cold_start_threshold=resolved_cfg.hybrid.cold_start_threshold,
                users_df=real_users_df,
            )
            fold_results: list[
                tuple[int, Mapping[str, EvaluationResult], Mapping[str, float]]
            ] = []
            last_non_empty_bundle: tuple[
                SplitResult, dict[str, BaseRecommender], dict[int, dict[str, float]]
            ] | None = None

            for fold in folds:
                if fold.test_df.empty:
                    continue
                wh_fold, wl_fold = filter_aux_tables_by_cutoff(
                    clean_wh, clean_wl, fold.cutoff_timestamp
                )
                models = fit_evaluation_models(
                    fold.train_df,
                    clean_bundle.movies_df,
                    algorithms=selected_algorithms,
                    cfg=resolved_cfg,
                    seed=effective_seed,
                    watch_history_df=wh_fold,
                    watchlist_df=wl_fold,
                    users_df=real_users_df,
                )
                movie_tfidf_vecs = _extract_tfidf_vectors(
                    models, fold.train_df, clean_bundle.movies_df, resolved_cfg
                )
                res_map, lat_map = _evaluate_models_on_test(
                    models,
                    fold.test_df,
                    fold.train_df,
                    clean_bundle.movies_df,
                    fold.train_seen_by_user,
                    movie_tfidf_vecs,
                    k_values=k_values,
                    relevance_threshold=resolved_cfg.evaluation.relevance_threshold,
                )
                fold_idx = int(fold.fold_index or (len(fold_results) + 1))
                fold_results.append((fold_idx, res_map, lat_map))
                last_non_empty_bundle = (fold, models, movie_tfidf_vecs)

            if not fold_results or last_non_empty_bundle is None:
                raise ValueError(
                    "All expanding folds produced empty test sets after min_train_ratings filtering."
                )

            ref_split, ref_models, ref_tfidf_vecs = last_non_empty_bundle
            cohort_source, cohort_summary_df, cohort_metrics_by_algo = (
                _evaluate_cold_warm_cohorts(
                    ref_split,
                    ref_models,
                    ref_tfidf_vecs,
                    clean_bundle,
                    algorithms=selected_algorithms,
                    cfg=resolved_cfg,
                    seed=effective_seed,
                    primary_k=primary_k,
                )
            )
            hyperparams_by_algo = {
                algo: model.get_hyperparams() for algo, model in ref_models.items()
            }
            dataset_stats.update(
                {
                    "activeFolds": len(fold_results),
                    "totalFolds": len(folds),
                    "cohortSource": cohort_source,
                }
            )
            records, all_k_df, summary_df = _build_metric_records_and_tables(
                algorithms=selected_algorithms,
                hyperparams_by_algo=hyperparams_by_algo,
                k_values=k_values,
                primary_k=primary_k,
                cohort_source=cohort_source,
                cohort_metrics_by_algo=cohort_metrics_by_algo,
                fold_results=fold_results,
            )

        if conn is not None and run_id is not None:
            insert_experiment_metrics(conn, run_id, records)
            finalize_experiment_run(
                conn,
                run_id,
                dataset_stats=dataset_stats,
                notes=f"cohort_source={cohort_source}",
            )
    except Exception as exc:
        if conn is not None and run_id is not None:
            conn.rollback()
            fail_experiment_run(conn, run_id, str(exc))
        raise

    report_paths: dict[str, Path] = {}
    if export_reports:
        target_dir = output_dir if output_dir is not None else resolved_cfg.reports_dir
        report_paths = export_report_artifacts(
            summary_df,
            out_dir=target_dir,
            run_tag=resolved_run_name,
            all_k_df=all_k_df,
            cohort_summary_df=cohort_summary_df,
            metadata={
                "protocol": protocol,
                "experiment_type": experiment_type,
                "git_commit": git_commit or "unavailable",
                "seed": effective_seed,
                "cohort_source": cohort_source,
                "run_id": run_id or "offline",
            },
            prefix_charts=prefix_charts,
        )

    return {
        "run_id": run_id,
        "run_name": resolved_run_name,
        "protocol": protocol,
        "experiment_type": experiment_type,
        "git_commit": git_commit,
        "seed": effective_seed,
        "cohort_source": cohort_source,
        "dataset_stats": dataset_stats,
        "split_config": split_config,
        "records": records,
        "all_k_df": all_k_df,
        "summary_df": summary_df,
        "cohort_summary_df": cohort_summary_df,
        "report_paths": report_paths,
    }


def _resolve_ild_col(df: pd.DataFrame) -> str | None:
    if "intra_list_diversity" in df.columns:
        return "intra_list_diversity"
    if "ild" in df.columns:
        return "ild"
    return None


def _resolve_ndcg_col(df: pd.DataFrame) -> str | None:
    if "ndcg_at_10" in df.columns:
        return "ndcg_at_10"
    for col in df.columns:
        if str(col).startswith("ndcg_at_"):
            return str(col)
    return None


def _is_finite_number(val: Any) -> bool:
    if val is None or val is pd.NA:
        return False
    try:
        return math.isfinite(float(val))
    except (TypeError, ValueError):
        return False


def _save_figure(fig: Figure, path: Path) -> Path:
    FigureCanvasAgg(fig)
    fig.savefig(path, dpi=160, bbox_inches="tight")
    return path


def _plot_rmse_comparison(summary_df: pd.DataFrame, out_path: Path) -> Path:
    fig = Figure(figsize=(9.5, 5.2))
    ax = fig.add_subplot(111)

    use_macro = (
        "macro_rmse" in summary_df.columns
        and summary_df["macro_rmse"].map(_is_finite_number).any()
    )
    y_col = "macro_rmse" if use_macro else "rmse"

    if summary_df.empty or y_col not in summary_df.columns:
        ax.set_title("RMSE Comparison (No Data)")
        return _save_figure(fig, out_path)

    valid = summary_df.loc[summary_df[y_col].map(_is_finite_number)].copy()
    if valid.empty:
        ax.set_title("RMSE Comparison (No Finite RMSE Values)")
        return _save_figure(fig, out_path)

    valid[y_col] = valid[y_col].astype(float)
    valid = valid.sort_values(by=[y_col, "algorithm_name"], ascending=[True, True]).reset_index(drop=True)

    algos = [str(a) for a in valid["algorithm_name"].tolist()]
    rmses = valid[y_col].to_numpy(dtype=float)
    x_pos = np.arange(len(algos))

    colors = [
        "#2563eb" if "hybrid" in a else ("#64748b" if a in ("global_mean", "baseline_bias") else "#0ea5e9")
        for a in algos
    ]
    ax.bar(x_pos, rmses, color=colors, edgecolor="#0f172a", linewidth=0.6, alpha=0.9)

    if "rmse_ci_low" in valid.columns and "rmse_ci_high" in valid.columns:
        err_x: list[float] = []
        err_y: list[float] = []
        err_low: list[float] = []
        err_high: list[float] = []
        for idx, row in valid.iterrows():
            val = float(row[y_col])
            lo = row["rmse_ci_low"]
            hi = row["rmse_ci_high"]
            if _is_finite_number(lo) and _is_finite_number(hi):
                lo_f = float(lo)
                hi_f = float(hi)
                if lo_f <= val <= hi_f:
                    err_x.append(float(idx))
                    err_y.append(val)
                    err_low.append(max(0.0, val - lo_f))
                    err_high.append(max(0.0, hi_f - val))
        if err_x:
            ax.errorbar(
                err_x,
                err_y,
                yerr=[err_low, err_high],
                fmt="none",
                ecolor="#0f172a",
                elinewidth=1.2,
                capsize=4,
                zorder=5,
            )

    baseline_rows = valid.loc[valid["algorithm_name"] == "baseline_bias", y_col]
    if not baseline_rows.empty:
        base_rmse = float(baseline_rows.iloc[0])
        ax.axhline(
            base_rmse,
            color="#dc2626",
            linestyle="--",
            linewidth=1.3,
            label=f"baseline_bias ({base_rmse:.4f})",
        )
        ax.legend(loc="upper right", frameon=True)

    top_val = float(np.max(rmses))
    ax.set_ylim(0.0, max(1.0, top_val * 1.18))
    ax.set_xticks(x_pos)
    ax.set_xticklabels(algos, rotation=30, ha="right", fontsize=9)
    ax.set_ylabel("Macro-User RMSE (lower is better)" if use_macro else "RMSE (lower is better)")
    ax.set_title(
        "Macro-User RMSE Comparison (95% CI)"
        if use_macro
        else "Rating Prediction RMSE Comparison (95% CI)"
    )
    ax.grid(axis="y", linestyle=":", alpha=0.5)

    for idx, val in enumerate(rmses):
        ax.text(idx, val + top_val * 0.02, f"{val:.4f}", ha="center", va="bottom", fontsize=8)

    fig.tight_layout()
    return _save_figure(fig, out_path)


def _plot_ndcg_vs_ild_pareto(summary_df: pd.DataFrame, out_path: Path) -> Path:
    fig = Figure(figsize=(8.8, 5.4))
    ax = fig.add_subplot(111)

    ndcg_col = _resolve_ndcg_col(summary_df)
    ild_col = _resolve_ild_col(summary_df)
    if summary_df.empty or ndcg_col is None or ild_col is None:
        ax.set_title("nDCG vs Intra-List Diversity Pareto (No Data)")
        return _save_figure(fig, out_path)

    valid = summary_df.loc[
        summary_df[ndcg_col].map(_is_finite_number) & summary_df[ild_col].map(_is_finite_number)
    ].copy()
    if valid.empty:
        ax.set_title("nDCG vs Intra-List Diversity Pareto (No Finite Data)")
        return _save_figure(fig, out_path)

    valid[ndcg_col] = valid[ndcg_col].astype(float)
    valid[ild_col] = valid[ild_col].astype(float)

    if "catalog_coverage" in valid.columns:
        covs = valid["catalog_coverage"].map(
            lambda v: float(v) if _is_finite_number(v) else 0.15
        )
        sizes = np.clip(covs.to_numpy(dtype=float), 0.05, 1.0) * 650.0 + 70.0
    else:
        sizes = np.full(len(valid), 140.0)

    xs = valid[ild_col].to_numpy(dtype=float)
    ys = valid[ndcg_col].to_numpy(dtype=float)
    algos = [str(a) for a in valid["algorithm_name"].tolist()]

    ax.scatter(
        xs,
        ys,
        s=sizes,
        c=["#16a34a" if "mmr" in a else "#2563eb" for a in algos],
        alpha=0.82,
        edgecolors="#0f172a",
        linewidth=0.8,
        zorder=4,
    )

    for x_val, y_val, algo in zip(xs, ys, algos):
        ax.annotate(
            algo,
            (x_val, y_val),
            textcoords="offset points",
            xytext=(6, 4),
            fontsize=8.5,
        )

    # Non-dominated Pareto frontier maximizing both ILD (x) and nDCG (y)
    points = sorted(zip(xs.tolist(), ys.tolist()), key=lambda pt: (-pt[0], -pt[1]))
    frontier: list[tuple[float, float]] = []
    best_y = -math.inf
    for x_val, y_val in points:
        if y_val >= best_y - 1e-12:
            frontier.append((x_val, y_val))
            best_y = max(best_y, y_val)
    frontier.sort(key=lambda pt: pt[0])
    if len(frontier) >= 2:
        fx = [pt[0] for pt in frontier]
        fy = [pt[1] for pt in frontier]
        ax.plot(fx, fy, linestyle="--", color="#dc2626", linewidth=1.3, label="Pareto frontier", zorder=3)
        ax.legend(loc="lower left", frameon=True)

    ax.set_xlim(0.0, max(0.1, float(np.max(xs)) * 1.15))
    ax.set_ylim(0.0, max(0.1, float(np.max(ys)) * 1.18))
    ax.set_xlabel(f"{ild_col} (Intra-List Diversity)")
    ax.set_ylabel(ndcg_col)
    ax.set_title(f"{ndcg_col} vs. Intra-List Diversity (size = catalog_coverage)")
    ax.grid(True, linestyle=":", alpha=0.5)

    fig.tight_layout()
    return _save_figure(fig, out_path)


def _plot_cold_vs_warm_ndcg(
    summary_df: pd.DataFrame,
    cohort_summary_df: pd.DataFrame | None,
    out_path: Path,
) -> Path:
    fig = Figure(figsize=(9.5, 5.2))
    ax = fig.add_subplot(111)

    algos: list[str] = []
    cold_vals: list[float] = []
    warm_vals: list[float] = []
    cohort_source = "unknown"
    ndcg_label = "ndcg_at_10"

    if cohort_summary_df is not None and not cohort_summary_df.empty:
        c_ndcg_col = _resolve_ndcg_col(cohort_summary_df) or "ndcg_at_10"
        ndcg_label = c_ndcg_col
        if "cohort_source" in cohort_summary_df.columns and not cohort_summary_df["cohort_source"].dropna().empty:
            cohort_source = str(cohort_summary_df["cohort_source"].dropna().iloc[0])

        cold_map: dict[str, float] = {}
        warm_map: dict[str, float] = {}
        order: list[str] = []
        for _, row in cohort_summary_df.iterrows():
            algo = str(row["algorithm_name"])
            if algo not in order:
                order.append(algo)
            val = row.get(c_ndcg_col)
            fval = float(val) if _is_finite_number(val) else 0.0
            if str(row["cohort"]) == "cold":
                cold_map[algo] = fval
            elif str(row["cohort"]) == "warm":
                warm_map[algo] = fval
        for algo in order:
            algos.append(algo)
            cold_vals.append(cold_map.get(algo, 0.0))
            warm_vals.append(warm_map.get(algo, 0.0))
    else:
        ndcg_col = _resolve_ndcg_col(summary_df) or "ndcg_at_10"
        ndcg_label = ndcg_col
        cold_col = f"cold_{ndcg_col}"
        warm_col = f"warm_{ndcg_col}"
        if cold_col in summary_df.columns and warm_col in summary_df.columns:
            for _, row in summary_df.iterrows():
                c_val = row.get(cold_col)
                w_val = row.get(warm_col)
                if _is_finite_number(c_val) or _is_finite_number(w_val):
                    algos.append(str(row["algorithm_name"]))
                    cold_vals.append(float(c_val) if _is_finite_number(c_val) else 0.0)
                    warm_vals.append(float(w_val) if _is_finite_number(w_val) else 0.0)

    if not algos:
        ax.set_title("Cold vs Warm nDCG (No Data)")
        return _save_figure(fig, out_path)

    x_pos = np.arange(len(algos))
    width = 0.36
    ax.bar(x_pos - width / 2, cold_vals, width=width, label="Cold (<8 train ratings)", color="#f59e0b", edgecolor="#0f172a", linewidth=0.6)
    ax.bar(x_pos + width / 2, warm_vals, width=width, label="Warm (>=8 train ratings)", color="#2563eb", edgecolor="#0f172a", linewidth=0.6)

    top_val = max([0.1, *cold_vals, *warm_vals])
    ax.set_ylim(0.0, top_val * 1.2)
    ax.set_xticks(x_pos)
    ax.set_xticklabels(algos, rotation=30, ha="right", fontsize=9)
    ax.set_ylabel(ndcg_label)
    ax.set_title(f"Cold-Start vs. Warm Cohort {ndcg_label} (source: {cohort_source})")
    ax.legend(loc="upper left", frameon=True)
    ax.grid(axis="y", linestyle=":", alpha=0.5)

    fig.tight_layout()
    return _save_figure(fig, out_path)


def _format_df_for_markdown(df: pd.DataFrame) -> pd.DataFrame:
    formatted = df.copy()
    for col in formatted.columns:
        if pd.api.types.is_integer_dtype(formatted[col]):
            formatted[col] = formatted[col].map(
                lambda v: str(int(v)) if pd.notna(v) else "-"
            )
        elif pd.api.types.is_numeric_dtype(formatted[col]) or col in {
            "rmse",
            "rmse_ci_low",
            "rmse_ci_high",
            "mae",
            "nmae",
            "mrr",
            "catalog_coverage",
            "intra_list_diversity",
            "novelty",
            "serendipity",
            "long_tail_share",
            "avg_latency_ms",
            "rmse_p_value",
            "ndcg_p_value",
        }:
            formatted[col] = formatted[col].map(
                lambda v: f"{float(v):.4f}" if _is_finite_number(v) else "-"
            )
    return formatted


def export_report_artifacts(
    summary_df: pd.DataFrame,
    *,
    out_dir: Path,
    run_tag: str,
    all_k_df: pd.DataFrame | None = None,
    cohort_summary_df: pd.DataFrame | None = None,
    metadata: Mapping[str, Any] | None = None,
    prefix_charts: bool = False,
) -> dict[str, Path]:
    """Export CSV, 4-decimal Markdown summary, and headless PNG charts into `out_dir`."""
    target_dir = Path(out_dir)
    target_dir.mkdir(parents=True, exist_ok=True)

    safe_tag = str(run_tag).strip() or "eval_run"

    def _chart_name(base_name: str) -> str:
        return f"{safe_tag}_{base_name}" if prefix_charts else base_name

    paths: dict[str, Path] = {}

    csv_path = target_dir / f"{safe_tag}_summary.csv"
    summary_df.to_csv(csv_path, index=False)
    paths["csv"] = csv_path

    if all_k_df is not None and not all_k_df.empty:
        all_k_csv_path = target_dir / f"{safe_tag}_all_k.csv"
        all_k_df.to_csv(all_k_csv_path, index=False)
        paths["all_k_csv"] = all_k_csv_path

    rmse_png = _plot_rmse_comparison(summary_df, target_dir / _chart_name("rmse_comparison.png"))
    paths["rmse_png"] = rmse_png

    pareto_png = _plot_ndcg_vs_ild_pareto(
        summary_df, target_dir / _chart_name("ndcg_vs_ild_pareto.png")
    )
    paths["pareto_png"] = pareto_png

    ndcg_col = _resolve_ndcg_col(summary_df) or "ndcg_at_10"
    has_summary_cohorts = (
        f"cold_{ndcg_col}" in summary_df.columns
        and f"warm_{ndcg_col}" in summary_df.columns
        and (
            summary_df[f"cold_{ndcg_col}"].map(_is_finite_number).any()
            or summary_df[f"warm_{ndcg_col}"].map(_is_finite_number).any()
        )
    )
    if (cohort_summary_df is not None and not cohort_summary_df.empty) or has_summary_cohorts:
        cold_warm_png = _plot_cold_vs_warm_ndcg(
            summary_df,
            cohort_summary_df,
            target_dir / _chart_name("cold_vs_warm_ndcg.png"),
        )
        paths["cold_warm_png"] = cold_warm_png

    md_lines: list[str] = [f"# Offline Evaluation Report — `{safe_tag}`", ""]
    if metadata:
        md_lines.append("## Run Metadata")
        for key, value in metadata.items():
            md_lines.append(f"- **{key}**: `{value}`")
        md_lines.append("")

    md_lines.append("## Summary Metrics (4-decimal academic precision, vs `baseline_bias`)")
    md_lines.append("")
    if summary_df.empty:
        md_lines.append("_No summary rows generated._")
    else:
        md_lines.append(
            tabulate(
                _format_df_for_markdown(summary_df),
                headers="keys",
                tablefmt="github",
                disable_numparse=True,
                showindex=False,
            )
        )
    md_lines.append("")

    if cohort_summary_df is not None and not cohort_summary_df.empty:
        md_lines.append("## Cold-Start vs. Warm Cohort Breakdown (H2)")
        md_lines.append("")
        md_lines.append(
            tabulate(
                _format_df_for_markdown(cohort_summary_df),
                headers="keys",
                tablefmt="github",
                disable_numparse=True,
                showindex=False,
            )
        )
        md_lines.append("")

    md_lines.append("## Visual Comparisons")
    md_lines.append("")
    md_lines.append(f"![RMSE Comparison]({rmse_png.name})")
    md_lines.append(f"![nDCG vs ILD Pareto]({pareto_png.name})")
    if "cold_warm_png" in paths:
        md_lines.append(f"![Cold vs Warm nDCG]({paths['cold_warm_png'].name})")
    md_lines.append("")

    md_path = target_dir / f"{safe_tag}_summary.md"
    md_path.write_text("\n".join(md_lines), encoding="utf-8")
    paths["md"] = md_path

    return paths


__all__ = [
    "DEFAULT_EVAL_ALGORITHMS",
    "PROTOCOL_TO_EXPERIMENT_TYPE",
    "MetricRecord",
    "build_popularity_rankings",
    "create_experiment_run",
    "export_report_artifacts",
    "fail_experiment_run",
    "filter_aux_tables_by_cutoff",
    "finalize_experiment_run",
    "fit_evaluation_models",
    "get_git_commit_short",
    "insert_experiment_metrics",
    "run_offline_evaluation",
]

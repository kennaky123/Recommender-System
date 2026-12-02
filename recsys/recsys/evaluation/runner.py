"""Offline evaluation orchestrator, Domain D persistence, and report/chart exporter."""

from __future__ import annotations

import json
import math
import subprocess
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from recsys.evaluation.stats import sanitize_json_floats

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


__all__ = [
    "DEFAULT_EVAL_ALGORITHMS",
    "PROTOCOL_TO_EXPERIMENT_TYPE",
    "MetricRecord",
    "create_experiment_run",
    "fail_experiment_run",
    "finalize_experiment_run",
    "get_git_commit_short",
    "insert_experiment_metrics",
]

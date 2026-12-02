# recsys/tests/test_eval_runner.py
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

import pytest

from recsys.evaluation.runner import (
    DEFAULT_EVAL_ALGORITHMS,
    MetricRecord,
    create_experiment_run,
    fail_experiment_run,
    finalize_experiment_run,
    get_git_commit_short,
    insert_experiment_metrics,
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

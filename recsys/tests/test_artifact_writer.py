from contextlib import contextmanager
from datetime import datetime, timezone
import http.client
import http.server
import socket
import threading
import urllib.request

import numpy as np
import pandas as pd
import pytest
from psycopg._copy_base import TextFormatter
from psycopg.adapt import Transformer

from recsys.cli import notify_cache_invalidation, parse_models_arg
from recsys.config import load_config
from recsys.db.artifact_writer import (
    MODEL_TYPES,
    ArtifactWriter,
    execute_blue_green_swap,
    generate_version_tag,
)
from recsys.db.connection import DatabaseConnectionError, db_connection
from recsys.db.loader import DatasetBundle
from recsys.models import (
    BaselineBiasRecommender,
    FunkSvdBiasRecommender,
    GlobalMeanRecommender,
    ItemKnnAdjustedCosineRecommender,
    TfidfContentRecommender,
    UserKnnPearsonRecommender,
    WeightedSlopeOneRecommender,
)
from recsys.train import build_train_parser, main as train_main, train_and_publish_models


class FakeCopy:
    def __init__(self, statement: str) -> None:
        self.statement = statement
        self.rows: list[tuple] = []
        self._formatter = TextFormatter(Transformer())

    def write_row(self, row: tuple) -> None:
        self._formatter.write_row(row)
        self.rows.append(tuple(row))

    def __enter__(self) -> "FakeCopy":
        return self

    def __exit__(self, *args) -> bool:
        return False


class FakeCursor:
    def __init__(self, *, fail_on_swap: bool = False, fail_on_copy: bool = False) -> None:
        self.queries: list[tuple[str, object]] = []
        self.copies: list[FakeCopy] = []
        self.fail_on_swap = fail_on_swap
        self.fail_on_copy = fail_on_copy
        self._next_id = 42

    def execute(self, sql: str, params=None) -> None:
        self.queries.append((sql.strip(), params))
        if self.fail_on_swap and "SET is_active = TRUE" in sql:
            raise RuntimeError("simulated db error")

    def copy(self, statement: str) -> FakeCopy:
        if self.fail_on_copy:
            raise RuntimeError("simulated copy error")
        cp = FakeCopy(statement.strip())
        self.copies.append(cp)
        return cp

    def fetchone(self):
        return (self._next_id,)

    def __enter__(self) -> "FakeCursor":
        return self

    def __exit__(self, *args) -> bool:
        return False


class FakeConn:
    def __init__(self, *, fail_on_swap: bool = False, fail_on_copy: bool = False) -> None:
        self.cur = FakeCursor(fail_on_swap=fail_on_swap, fail_on_copy=fail_on_copy)
        self.committed = False
        self.rolled_back = False

    def cursor(self) -> FakeCursor:
        return self.cur

    def commit(self) -> None:
        self.committed = True

    def rollback(self) -> None:
        self.rolled_back = True


def _sample_dataset() -> tuple[pd.DataFrame, pd.DataFrame]:
    movies = pd.DataFrame([
        {"id": 1, "title": "Interstellar", "genres": ["Sci-Fi", "Drama"], "tags": ["space"], "synopsis": "Wormhole journey."},
        {"id": 2, "title": "Arrival", "genres": ["Sci-Fi"], "tags": ["space", "alien"], "synopsis": "Linguist meets aliens."},
        {"id": 3, "title": "Comedy Night", "genres": ["Comedy"], "tags": ["funny"], "synopsis": "Standup road trip."},
        {"id": 4, "title": "Unrated Gem", "genres": ["Drama"], "tags": ["indie"], "synopsis": "Quiet coastal tale."},
    ])
    ratings = pd.DataFrame([
        {"user_id": 1, "movie_id": 1, "rating": 5.0},
        {"user_id": 1, "movie_id": 2, "rating": 4.5},
        {"user_id": 1, "movie_id": 3, "rating": 2.0},
        {"user_id": 2, "movie_id": 1, "rating": 4.5},
        {"user_id": 2, "movie_id": 2, "rating": 4.0},
        {"user_id": 2, "movie_id": 3, "rating": 1.5},
        {"user_id": 3, "movie_id": 1, "rating": 4.0},
        {"user_id": 3, "movie_id": 2, "rating": 3.5},
        {"user_id": 3, "movie_id": 3, "rating": 2.5},
    ])
    return movies, ratings


def test_blue_green_swap_deactivates_old_and_activates_new_atomically():
    conn = FakeConn()
    vid = execute_blue_green_swap(
        conn,
        "funk_svd",
        "funk_svd-test",
        {"k": 32},
        {"ratingCount": 100},
        1200,
        lambda cur, mv_id: cur.execute("COPY user_biases_and_factors FROM STDIN", (mv_id,)),
    )
    assert vid == 42
    assert conn.committed and not conn.rolled_back
    sqls = [q[0] for q in conn.cur.queries]
    idx_insert = next(i for i, s in enumerate(sqls) if "INSERT INTO model_versions" in s)
    idx_write = next(i for i, s in enumerate(sqls) if "COPY user_biases_and_factors" in s)
    idx_deactivate = next(i for i, s in enumerate(sqls) if "UPDATE model_versions" in s and "SET is_active = FALSE" in s)
    idx_activate = next(i for i, s in enumerate(sqls) if "UPDATE model_versions" in s and "SET is_active = TRUE" in s)
    assert idx_insert < idx_write < idx_deactivate < idx_activate


def test_blue_green_swap_rolls_back_on_error_and_validates_model_type():
    conn = FakeConn(fail_on_swap=True)
    with pytest.raises(RuntimeError, match="simulated db error"):
        execute_blue_green_swap(conn, "funk_svd", "v2", {}, {}, 10, lambda c, v: None)
    assert conn.rolled_back and not conn.committed

    conn_bad = FakeConn()
    with pytest.raises(ValueError, match="Unsupported model_type"):
        execute_blue_green_swap(conn_bad, "invalid_algo", "v1", {}, {}, 10, lambda c, v: None)
    assert not conn_bad.committed and not conn_bad.cur.queries


def test_generate_version_tag_uses_utc_microseconds_and_optional_suffix():
    t1 = datetime(2026, 11, 29, 11, 20, 0, 123456, tzinfo=timezone.utc)
    t2 = datetime(2026, 11, 29, 11, 20, 0, 123457, tzinfo=timezone.utc)
    tag1 = generate_version_tag("funk_svd", now=t1)
    tag2 = generate_version_tag("funk_svd", now=t2)
    assert tag1 == "funk_svd-20261129T112000_123456Z"
    assert tag1 != tag2
    assert generate_version_tag("tfidf_cb", now=t1, suffix="s42") == "tfidf_cb-20261129T112000_123456Z-s42"
    assert MODEL_TYPES == ("baseline_bias", "user_knn", "item_knn", "funk_svd", "slope_one", "tfidf_cb")


def test_artifact_writer_publishes_all_six_models_with_native_python_types():
    movies, ratings = _sample_dataset()
    snapshot = {"userCount": 3, "movieCount": 4, "ratingCount": 9, "maxRatedAt": None, "seed": 42}
    writer = ArtifactWriter()

    # Unfitted guard
    with pytest.raises(RuntimeError, match="must be fitted"):
        writer.publish_baseline_bias(FakeConn(), BaselineBiasRecommender(), dataset_snapshot=snapshot, duration_ms=1)

    baseline = BaselineBiasRecommender().fit(ratings, movies)
    uknn = UserKnnPearsonRecommender(min_co_ratings=2, top_k=10).fit(ratings, movies, baseline=baseline)
    iknn = ItemKnnAdjustedCosineRecommender(min_co_ratings=2, top_k=10).fit(ratings, movies, baseline=baseline)
    svd = FunkSvdBiasRecommender(k=4, epochs=3, val_ratio=0.0, seed=42).fit(ratings, movies)
    s1 = WeightedSlopeOneRecommender(min_co_ratings=2, top_k=10).fit(ratings, movies, baseline=baseline)
    cb = TfidfContentRecommender(top_terms=40).fit(ratings, movies)

    # 1. baseline_bias: global_model_stats + user/item biases (NULL factors) + movies unnest update
    c_base = FakeConn()
    writer.publish_model(c_base, baseline, dataset_snapshot=snapshot, duration_ms=12)
    assert c_base.committed
    assert any("INSERT INTO global_model_stats" in q[0] for q in c_base.cur.queries)
    assert any("UPDATE movies" in q[0] and "unnest" in q[0] for q in c_base.cur.queries)
    copy_stmts = [cp.statement for cp in c_base.cur.copies]
    assert any("COPY user_biases_and_factors" in s for s in copy_stmts)
    assert any("COPY item_biases_and_factors" in s for s in copy_stmts)
    user_rows = next(cp.rows for cp in c_base.cur.copies if "user_biases_and_factors" in cp.statement)
    assert len(user_rows) == 3
    assert all(row[4] is None and type(row[1]) is int and type(row[2]) is float for row in user_rows)

    # 2. funk_svd: global_model_stats + native list[float] latent_factors (no numpy types)
    c_svd = FakeConn()
    writer.publish_model(c_svd, svd, dataset_snapshot=snapshot, duration_ms=25)
    assert c_svd.committed
    svd_u_rows = next(cp.rows for cp in c_svd.cur.copies if "user_biases_and_factors" in cp.statement)
    svd_i_rows = next(cp.rows for cp in c_svd.cur.copies if "item_biases_and_factors" in cp.statement)
    assert len(svd_u_rows) == 3 and len(svd_i_rows) == 3
    for row in svd_u_rows + svd_i_rows:
        assert isinstance(row[4], list) and len(row[4]) == 4
        assert all(type(v) is float for v in row[4])

    # 3. user_knn: user_similarities with 1-based rank_order and no self-edges
    c_uknn = FakeConn()
    writer.publish_model(c_uknn, uknn, dataset_snapshot=snapshot, duration_ms=10)
    u_sim_rows = next(cp.rows for cp in c_uknn.cur.copies if "user_similarities" in cp.statement)
    assert len(u_sim_rows) > 0
    assert all(row[1] != row[2] and row[5] >= 1 and type(row[3]) is float for row in u_sim_rows)

    # 4. item_knn: item_similarities with slope_one_dev=None
    c_iknn = FakeConn()
    writer.publish_model(c_iknn, iknn, dataset_snapshot=snapshot, duration_ms=10)
    i_sim_rows = next(cp.rows for cp in c_iknn.cur.copies if "item_similarities" in cp.statement)
    assert len(i_sim_rows) > 0
    assert all(row[1] != row[2] and row[5] is None and row[6] >= 1 for row in i_sim_rows)

    # 5. slope_one: item_similarities with NOT NULL similarity_score=0.0 and float slope_one_dev
    c_s1 = FakeConn()
    writer.publish_model(c_s1, s1, dataset_snapshot=snapshot, duration_ms=10)
    s1_rows = next(cp.rows for cp in c_s1.cur.copies if "item_similarities" in cp.statement)
    assert len(s1_rows) > 0
    assert all(row[1] != row[2] and row[3] == 0.0 and type(row[5]) is float and row[6] >= 1 for row in s1_rows)

    # 6. tfidf_cb: movie_tfidf_terms + movies.tfidf_norm unnest update
    c_cb = FakeConn()
    writer.publish_model(c_cb, cb, dataset_snapshot=snapshot, duration_ms=15)
    tfidf_rows = next(cp.rows for cp in c_cb.cur.copies if "movie_tfidf_terms" in cp.statement)
    assert len(tfidf_rows) > 0
    assert all(row[4] in {"synopsis", "genre", "tag", "title"} and type(row[3]) is float for row in tfidf_rows)
    assert any("UPDATE movies" in q[0] and "tfidf_norm" in q[0] for q in c_cb.cur.queries)


def test_artifact_writer_rejects_copy_failure_self_edges_non_finite_invalid_source_and_unknown_model():
    movies, ratings = _sample_dataset()
    snapshot = {"userCount": 3, "movieCount": 4, "ratingCount": 9, "maxRatedAt": None, "seed": 42}
    writer = ArtifactWriter()

    baseline = BaselineBiasRecommender().fit(ratings, movies)
    c_copy_fail = FakeConn(fail_on_copy=True)
    with pytest.raises(RuntimeError, match="simulated copy error"):
        writer.publish_baseline_bias(c_copy_fail, baseline, dataset_snapshot=snapshot, duration_ms=5)
    assert c_copy_fail.rolled_back and not c_copy_fail.committed

    uknn = UserKnnPearsonRecommender(min_co_ratings=2, top_k=10).fit(ratings, movies, baseline=baseline)
    uknn.user_neighbors[1] = [(1, 0.9, 3)]
    c_self_u = FakeConn()
    with pytest.raises(ValueError, match="Self-edge"):
        writer.publish_user_knn(c_self_u, uknn, dataset_snapshot=snapshot, duration_ms=5)
    assert c_self_u.rolled_back and not c_self_u.committed

    iknn = ItemKnnAdjustedCosineRecommender(min_co_ratings=2, top_k=10).fit(ratings, movies, baseline=baseline)
    iknn.item_neighbors[1] = [(1, 0.9, 3)]
    c_self_i = FakeConn()
    with pytest.raises(ValueError, match="Self-edge"):
        writer.publish_item_knn(c_self_i, iknn, dataset_snapshot=snapshot, duration_ms=5)
    assert c_self_i.rolled_back and not c_self_i.committed

    svd = FunkSvdBiasRecommender(k=4, epochs=2, val_ratio=0.0, seed=42).fit(ratings, movies)
    svd.user_factors[1] = np.array([0.1, np.nan, 0.2, 0.3], dtype=np.float32)
    c_nan = FakeConn()
    with pytest.raises(ValueError, match="finite"):
        writer.publish_funk_svd(c_nan, svd, dataset_snapshot=snapshot, duration_ms=5)
    assert c_nan.rolled_back and not c_nan.committed

    cb = TfidfContentRecommender(top_terms=40).fit(ratings, movies)
    cb.movie_terms[1] = [("space", 0.5, "invalid_field")]
    c_sf = FakeConn()
    with pytest.raises(ValueError, match="source_field"):
        writer.publish_tfidf_cb(c_sf, cb, dataset_snapshot=snapshot, duration_ms=5)
    assert c_sf.rolled_back and not c_sf.committed

    gm = GlobalMeanRecommender().fit(ratings, movies)
    with pytest.raises(TypeError, match="Unsupported recommender"):
        writer.publish_model(FakeConn(), gm, dataset_snapshot=snapshot, duration_ms=5)

    # slope_one self-edge rejection
    s1 = WeightedSlopeOneRecommender(min_co_ratings=2, top_k=10).fit(ratings, movies, baseline=baseline)
    s1.pair_devs[1] = [(1, 0.5, 3)]
    c_self_s1 = FakeConn()
    with pytest.raises(ValueError, match="Self-edge"):
        writer.publish_slope_one(c_self_s1, s1, dataset_snapshot=snapshot, duration_ms=5)
    assert c_self_s1.rolled_back and not c_self_s1.committed

    # bool rejection on duration_ms / rating_count
    with pytest.raises(ValueError, match="bool"):
        writer.publish_baseline_bias(FakeConn(), baseline, dataset_snapshot=snapshot, duration_ms=True)
    bad_count_base = BaselineBiasRecommender().fit(ratings, movies)
    bad_count_base.user_counts[1] = True  # type: ignore[assignment]
    c_bool_cnt = FakeConn()
    with pytest.raises(ValueError, match="bool"):
        writer.publish_baseline_bias(c_bool_cnt, bad_count_base, dataset_snapshot=snapshot, duration_ms=5)
    assert c_bool_cnt.rolled_back and not c_bool_cnt.committed

    # empty latent_factors rejection
    svd_empty = FunkSvdBiasRecommender(k=4, epochs=2, val_ratio=0.0, seed=42).fit(ratings, movies)
    svd_empty.user_factors[1] = np.array([], dtype=np.float32)
    c_empty_vec = FakeConn()
    with pytest.raises(ValueError, match="must not be empty"):
        writer.publish_funk_svd(c_empty_vec, svd_empty, dataset_snapshot=snapshot, duration_ms=5)
    assert c_empty_vec.rolled_back and not c_empty_vec.committed

    # rank_order > 32767 (SMALLINT overflow) rejection
    uknn_overflow = UserKnnPearsonRecommender(min_co_ratings=2, top_k=10).fit(ratings, movies, baseline=baseline)
    uknn_overflow.user_neighbors[1] = [(i + 2, 0.5, 2) for i in range(32768)]
    c_rank_ovf = FakeConn()
    with pytest.raises(ValueError, match="rank_order"):
        writer.publish_user_knn(c_rank_ovf, uknn_overflow, dataset_snapshot=snapshot, duration_ms=5)
    assert c_rank_ovf.rolled_back and not c_rank_ovf.committed


def test_parse_models_arg_handles_all_comma_lists_and_rejects_unknown():
    assert parse_models_arg("all") == MODEL_TYPES
    assert parse_models_arg("funk_svd,baseline_bias,funk_svd") == ("baseline_bias", "funk_svd")
    assert parse_models_arg(["tfidf_cb", "item_knn"]) == ("item_knn", "tfidf_cb")
    with pytest.raises(ValueError, match="Unknown model"):
        parse_models_arg("funk_svd,bogus_model")
    with pytest.raises(ValueError, match="Unknown model"):
        parse_models_arg("all,bogus_model")
    with pytest.raises(ValueError, match="At least one model"):
        parse_models_arg(" , ")


def test_notify_cache_invalidation_sends_token_and_is_non_fatal_on_failure():
    received: dict[str, object] = {}

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            content_len = int(self.headers.get("Content-Length", "0") or "0")
            if content_len > 0:
                self.rfile.read(content_len)
            received["path"] = self.path
            received["token"] = self.headers.get("x-internal-token")
            if self.path == "/api/internal/cache/invalidate":
                body = b'{"ok":true}'
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            else:
                self.send_response(404)
                self.send_header("Content-Length", "0")
                self.end_headers()

        def log_message(self, format, *args):
            return

    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        ok_res = notify_cache_invalidation(
            f"http://127.0.0.1:{port}/api/internal/cache/invalidate",
            internal_api_token="tok-123",
        )
        assert ok_res.ok is True
        assert ok_res.status_code == 200
        assert received["token"] == "tok-123"

        no_tok_res = notify_cache_invalidation(
            f"http://127.0.0.1:{port}/api/internal/cache/invalidate",
            internal_api_token="",
        )
        assert no_tok_res.ok is True
        assert received["token"] is None

        not_found = notify_cache_invalidation(
            f"http://127.0.0.1:{port}/missing",
            internal_api_token="tok-123",
        )
        assert not_found.ok is False
        assert not_found.status_code == 404
    finally:
        server.shutdown()
        server.server_close()

    # Connection refused on closed port must NOT raise
    down_res = notify_cache_invalidation(f"http://127.0.0.1:{port}/api/internal/cache/invalidate")
    assert down_res.ok is False
    assert down_res.status_code is None


def test_notify_cache_invalidation_handles_http_protocol_exceptions_without_raising(monkeypatch):
    # Raw TCP server returning malformed HTTP bytes triggers http.client.BadStatusLine
    srv_sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv_sock.bind(("127.0.0.1", 0))
    srv_sock.listen(1)
    port = srv_sock.getsockname()[1]

    def _serve_malformed() -> None:
        conn, _ = srv_sock.accept()
        with conn:
            conn.recv(1024)
            conn.sendall(b"NOT_HTTP\r\n\r\n")

    thread = threading.Thread(target=_serve_malformed, daemon=True)
    thread.start()
    try:
        res_bad = notify_cache_invalidation(
            f"http://127.0.0.1:{port}/api/internal/cache/invalidate",
            timeout_seconds=2.0,
        )
        assert res_bad.ok is False
        assert res_bad.status_code is None
    finally:
        thread.join(timeout=2.0)
        srv_sock.close()

    # BadStatusLine and IncompleteRead during response read must also be caught cleanly
    def _raise_bad_status(*args, **kwargs):
        raise http.client.BadStatusLine("NOT_HTTP")

    monkeypatch.setattr(urllib.request, "urlopen", _raise_bad_status)
    res_status = notify_cache_invalidation("http://127.0.0.1:5050/api/internal/cache/invalidate")
    assert res_status.ok is False
    assert res_status.status_code is None

    def _raise_incomplete(*args, **kwargs):
        raise http.client.IncompleteRead(b"partial")

    monkeypatch.setattr(urllib.request, "urlopen", _raise_incomplete)
    res_inc = notify_cache_invalidation("http://127.0.0.1:5050/api/internal/cache/invalidate")
    assert res_inc.ok is False
    assert res_inc.status_code is None


def test_train_and_publish_models_reuses_baseline_and_supports_dry_run():
    movies, ratings = _sample_dataset()
    users = pd.DataFrame([
        {"id": 1, "name": "U1", "is_synthetic": False, "preferred_genres": [], "preferred_moods": []},
        {"id": 2, "name": "U2", "is_synthetic": False, "preferred_genres": [], "preferred_moods": []},
        {"id": 3, "name": "U3", "is_synthetic": False, "preferred_genres": [], "preferred_moods": []},
    ])
    bundle = DatasetBundle(
        movies_df=movies,
        ratings_df=ratings,
        watch_history_df=pd.DataFrame(columns=["user_id", "movie_id", "progress_percent", "completed"]),
        watchlist_df=pd.DataFrame(columns=["user_id", "movie_id"]),
        users_df=users,
    )
    cfg = load_config(env={}, load_dotenv_files=False)

    # Publishing only item_knn must not publish baseline_bias to DB
    conn = FakeConn()
    report_single = train_and_publish_models(
        bundle, cfg=cfg, model_types=("item_knn",), seed=42, conn=conn
    )
    assert [m.model_type for m in report_single.models] == ["item_knn"]
    assert report_single.dry_run is False
    assert report_single.models[0].version_id == 42
    insert_calls = [q for q in conn.cur.queries if "INSERT INTO model_versions" in q[0]]
    assert len(insert_calls) == 1
    assert insert_calls[0][1][0] == "item_knn"

    # Dry-run (conn=None) fits all 6 models without touching DB
    report_dry = train_and_publish_models(
        bundle, cfg=cfg, model_types=MODEL_TYPES, seed=42, conn=None
    )
    assert report_dry.dry_run is True
    assert tuple(m.model_type for m in report_dry.models) == MODEL_TYPES
    assert all(m.version_id is None and m.fit_ms >= 0 for m in report_dry.models)


def test_train_and_publish_models_parallel_conn_factory_preserves_order_and_serializes_baseline_before_tfidf():
    movies, ratings = _sample_dataset()
    users = pd.DataFrame([
        {"id": 1, "name": "U1", "is_synthetic": False, "preferred_genres": [], "preferred_moods": []},
        {"id": 2, "name": "U2", "is_synthetic": False, "preferred_genres": [], "preferred_moods": []},
        {"id": 3, "name": "U3", "is_synthetic": False, "preferred_genres": [], "preferred_moods": []},
    ])
    bundle = DatasetBundle(
        movies_df=movies,
        ratings_df=ratings,
        watch_history_df=pd.DataFrame(columns=["user_id", "movie_id", "progress_percent", "completed"]),
        watchlist_df=pd.DataFrame(columns=["user_id", "movie_id"]),
        users_df=users,
    )
    cfg = load_config(env={}, load_dotenv_files=False)
    conns: list[FakeConn] = []
    lock = threading.Lock()
    events: list[str] = []

    class TrackingWriter(ArtifactWriter):
        def publish_baseline_bias(self, conn, model, *, dataset_snapshot, duration_ms, version_tag=None):
            events.append("baseline_start")
            res = super().publish_baseline_bias(
                conn,
                model,
                dataset_snapshot=dataset_snapshot,
                duration_ms=duration_ms,
                version_tag=version_tag,
            )
            events.append("baseline_end")
            return res

        def publish_tfidf_cb(self, conn, model, *, dataset_snapshot, duration_ms, version_tag=None):
            events.append("tfidf_start")
            return super().publish_tfidf_cb(
                conn,
                model,
                dataset_snapshot=dataset_snapshot,
                duration_ms=duration_ms,
                version_tag=version_tag,
            )

    @contextmanager
    def _conn_factory():
        c = FakeConn()
        with lock:
            conns.append(c)
        yield c

    with pytest.raises(ValueError, match="mutually exclusive|both"):
        train_and_publish_models(
            bundle,
            cfg=cfg,
            model_types=("baseline_bias",),
            conn=FakeConn(),
            conn_factory=_conn_factory,
        )

    assert build_train_parser().parse_args(["--models", "all", "--workers", "4"]).workers == 4

    report = train_and_publish_models(
        bundle,
        cfg=cfg,
        model_types=MODEL_TYPES,
        seed=42,
        conn_factory=_conn_factory,
        max_workers=4,
        writer=TrackingWriter(),
    )
    assert report.dry_run is False
    assert tuple(m.model_type for m in report.models) == MODEL_TYPES
    assert len(conns) == 6
    assert all(c.committed and not c.rolled_back for c in conns)
    assert events.index("baseline_end") < events.index("tfidf_start")


def test_train_cli_parser_and_offline_csv_dry_run(tmp_path, monkeypatch):
    parser = build_train_parser()
    args = parser.parse_args(["--models", "all", "--seed", "42"])
    assert args.models == "all"
    assert args.seed == 42

    (tmp_path / "movies.csv").write_text(
        "movieId,title,genres\n1,Interstellar (2014),Sci-Fi|Drama\n2,Arrival (2016),Sci-Fi\n3,Comedy (2010),Comedy\n",
        encoding="utf-8",
    )
    (tmp_path / "ratings.csv").write_text(
        "userId,movieId,rating,timestamp\n"
        "1,1,5.0,1700000001\n1,2,4.5,1700000002\n1,3,2.0,1700000003\n"
        "2,1,4.5,1700000004\n2,2,4.0,1700000005\n2,3,1.5,1700000006\n"
        "3,1,4.0,1700000007\n3,2,3.5,1700000008\n3,3,2.5,1700000009\n",
        encoding="utf-8",
    )

    monkeypatch.setattr(
        "recsys.train.db_connection",
        lambda *a, **kw: pytest.fail("db_connection must not be called in --offline-csv mode"),
    )
    monkeypatch.setattr(
        "recsys.train.notify_cache_invalidation",
        lambda *a, **kw: pytest.fail("notify_cache_invalidation must not be called in --offline-csv mode"),
    )

    rc = train_main(["--models", "baseline_bias,funk_svd,tfidf_cb", "--seed", "42", "--offline-csv", "--csv-dir", str(tmp_path)])
    assert rc == 0


def test_train_cli_db_mode_publishes_and_tolerates_webhook_404(monkeypatch):
    movies, ratings = _sample_dataset()
    users = pd.DataFrame([
        {"id": 1, "name": "U1", "is_synthetic": False, "preferred_genres": [], "preferred_moods": []},
        {"id": 2, "name": "U2", "is_synthetic": False, "preferred_genres": [], "preferred_moods": []},
        {"id": 3, "name": "U3", "is_synthetic": False, "preferred_genres": [], "preferred_moods": []},
    ])
    bundle = DatasetBundle(
        movies_df=movies,
        ratings_df=ratings,
        watch_history_df=pd.DataFrame(columns=["user_id", "movie_id", "progress_percent", "completed"]),
        watchlist_df=pd.DataFrame(columns=["user_id", "movie_id"]),
        users_df=users,
    )
    conns: list[FakeConn] = []

    @contextmanager
    def _fake_db_conn(url=None, **kwargs):
        c = FakeConn()
        conns.append(c)
        yield c

    monkeypatch.setattr("recsys.train.db_connection", _fake_db_conn)
    monkeypatch.setattr("recsys.train.load_dataset_from_db", lambda conn, exclude_synthetic=True: bundle)

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            content_len = int(self.headers.get("Content-Length", "0") or "0")
            if content_len > 0:
                self.rfile.read(content_len)
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()

        def log_message(self, format, *args):
            return

    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        rc_404 = train_main([
            "--models",
            "baseline_bias",
            "--seed",
            "42",
            "--invalidate-url",
            f"http://127.0.0.1:{port}/api/internal/cache/invalidate",
        ])
        assert rc_404 == 0
        assert sum(1 for c in conns if c.committed) == 1
    finally:
        server.shutdown()
        server.server_close()

    monkeypatch.setattr(
        "recsys.train.notify_cache_invalidation",
        lambda *a, **kw: pytest.fail("notify_cache_invalidation must not run with --skip-invalidate"),
    )
    rc_skip = train_main(["--models", "funk_svd", "--seed", "42", "--skip-invalidate"])
    assert rc_skip == 0
    assert sum(1 for c in conns if c.committed) == 2


def test_live_db_active_model_versions_contract_when_populated():
    try:
        with db_connection(connect_timeout=2) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT model_type, id FROM model_versions WHERE is_active = TRUE"
                )
                rows = cur.fetchall()
                if not rows:
                    pytest.skip("Domain B has no active models yet (run python -m recsys.train first)")

                active_by_type: dict[str, list[int]] = {}
                for mt, vid in rows:
                    active_by_type.setdefault(str(mt), []).append(int(vid))

                for mt in MODEL_TYPES:
                    vids = active_by_type.get(mt, [])
                    assert len(vids) == 1, f"Expected 1 active row for {mt}, got {vids}"

                active_ids = {mt: active_by_type[mt][0] for mt in MODEL_TYPES}

                for mt in ("baseline_bias", "funk_svd"):
                    cur.execute(
                        "SELECT COUNT(*) FROM global_model_stats WHERE model_version_id = %s",
                        (active_ids[mt],),
                    )
                    assert int(cur.fetchone()[0]) == 1

                    cur.execute(
                        "SELECT COUNT(*) FROM user_biases_and_factors WHERE model_version_id = %s",
                        (active_ids[mt],),
                    )
                    assert int(cur.fetchone()[0]) > 0

                    cur.execute(
                        "SELECT COUNT(*) FROM item_biases_and_factors WHERE model_version_id = %s",
                        (active_ids[mt],),
                    )
                    assert int(cur.fetchone()[0]) > 0

                cur.execute(
                    "SELECT COUNT(*) FROM user_biases_and_factors "
                    "WHERE model_version_id = %s AND latent_factors IS NOT NULL",
                    (active_ids["funk_svd"],),
                )
                assert int(cur.fetchone()[0]) > 0

                cur.execute(
                    "SELECT COUNT(*) FROM user_similarities WHERE model_version_id = %s",
                    (active_ids["user_knn"],),
                )
                assert int(cur.fetchone()[0]) > 0

                cur.execute(
                    "SELECT COUNT(*) FROM item_similarities "
                    "WHERE model_version_id = %s AND slope_one_dev IS NULL",
                    (active_ids["item_knn"],),
                )
                assert int(cur.fetchone()[0]) > 0

                cur.execute(
                    "SELECT COUNT(*) FROM item_similarities "
                    "WHERE model_version_id = %s AND slope_one_dev IS NOT NULL",
                    (active_ids["slope_one"],),
                )
                assert int(cur.fetchone()[0]) > 0

                cur.execute(
                    "SELECT COUNT(*) FROM movie_tfidf_terms WHERE model_version_id = %s",
                    (active_ids["tfidf_cb"],),
                )
                assert int(cur.fetchone()[0]) > 0

                cur.execute(
                    "SELECT COUNT(*) FROM movies WHERE bayesian_avg > 0 AND tfidf_norm > 0"
                )
                assert int(cur.fetchone()[0]) > 0
    except DatabaseConnectionError:
        pytest.skip("PostgreSQL is not running locally")

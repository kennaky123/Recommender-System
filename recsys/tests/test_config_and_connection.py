# recsys/tests/test_config_and_connection.py
import importlib


def test_recsys_package_and_core_dependencies_are_importable():
    import recsys

    assert recsys.__version__ == "0.1.0"
    for module_name in (
        "numpy",
        "scipy",
        "pandas",
        "psycopg",
        "pydantic",
        "dotenv",
        "matplotlib",
        "tabulate",
    ):
        assert importlib.import_module(module_name) is not None


import pytest
from pydantic import ValidationError
from recsys.config import RecSysConfig, load_config


def test_recsys_config_defaults_match_tdd_spec():
    cfg = load_config(env={}, load_dotenv_files=False)

    assert cfg.database_url == "postgresql://spacex:spacex_secret@localhost:5433/spacex_vod"
    assert cfg.internal_api_token == "spacex_internal_dev_token"
    assert cfg.cache_invalidate_url == "http://localhost:5050/api/internal/cache/invalidate"
    assert cfg.seed == 42
    assert cfg.default_csv_dir.parts[-3:] == ("server", "data", "ml-latest-small")
    assert cfg.reports_dir.parts[-2:] == ("recsys", "reports")

    # TDD §3.1 - §3.8 & §5.1 - §5.2 exact hyperparameters
    assert cfg.baseline_bias.model_dump() == {
        "lambda_item": 10.0,
        "lambda_user": 5.0,
        "n_iters": 5,
        "bayesian_m": 10.0,
    }
    assert cfg.user_knn.model_dump() == {
        "beta_u": 15.0,
        "rho": 2.5,
        "min_co_ratings": 3,
        "top_k": 50,
    }
    assert cfg.item_knn.model_dump() == {
        "beta_i": 10.0,
        "min_co_ratings": 3,
        "top_k": 50,
    }
    assert cfg.funk_svd.model_dump() == {
        "k": 32,
        "lr": 0.005,
        "reg": 0.02,
        "epochs": 30,
        "patience": 3,
        "val_ratio": 0.10,
        "init_std": 0.05,
    }
    assert cfg.slope_one.model_dump() == {
        "min_co_ratings": 2,
        "top_k": 50,
    }
    assert cfg.tfidf_cb.top_terms == 40
    assert cfg.tfidf_cb.genre_weight == 2.5
    assert cfg.tfidf_cb.tag_weight == 2.0
    assert cfg.tfidf_cb.title_weight == 2.0
    assert cfg.tfidf_cb.synopsis_weight == 1.0
    assert cfg.tfidf_cb.watch_history_weight == 1.2
    assert cfg.tfidf_cb.watchlist_weight == 1.0
    assert cfg.tfidf_cb.onboarding_weight == 1.5
    assert cfg.tfidf_cb.onboarding_max_ratings == 5
    assert cfg.hybrid.cold_start_threshold == 8
    assert cfg.hybrid.cold_weights == {"tfidf": 0.65, "bayesian": 0.25, "context": 0.10}
    assert cfg.hybrid.warm_weights == {
        "funk_svd": 0.35,
        "item_knn": 0.25,
        "user_knn": 0.15,
        "tfidf": 0.15,
        "context": 0.10,
    }
    assert cfg.hybrid.mmr_lambda_rel == 0.75
    assert cfg.hybrid.borda_m == 50
    assert cfg.evaluation.test_ratio == 0.20
    assert cfg.evaluation.n_folds == 5
    assert cfg.evaluation.min_train_ratings == 5
    assert cfg.evaluation.relevance_threshold == 4.0
    assert cfg.evaluation.k_values == (5, 10, 20)


def test_load_config_reads_env_overrides_and_preserves_explicit_empty_internal_token():
    cfg = load_config(
        env={
            "DATABASE_URL": "postgresql://u:p@db.local:5432/vod",
            "INTERNAL_API_TOKEN": "",
            "RECSYS_SEED": "123",
            "RECSYS_INVALIDATE_URL": "http://127.0.0.1:5055/api/internal/cache/invalidate",
        },
        load_dotenv_files=False,
    )
    assert cfg.database_url == "postgresql://u:p@db.local:5432/vod"
    assert cfg.internal_api_token == ""
    assert cfg.seed == 123
    assert cfg.cache_invalidate_url == "http://127.0.0.1:5055/api/internal/cache/invalidate"

    assert cfg.get_model_hyperparams("funk_svd")["k"] == 32
    with pytest.raises(KeyError):
        cfg.get_model_hyperparams("unknown_model")
    with pytest.raises(ValidationError):
        RecSysConfig(seed=-1)


import psycopg
from recsys.db.connection import (
    DatabaseConnectionError,
    db_connection,
    redact_database_url,
)


def test_redact_database_url_hides_password_and_preserves_host_port_db():
    redacted = redact_database_url(
        "postgresql://spacex:super_secret_pw@localhost:5433/spacex_vod"
    )
    assert "super_secret_pw" not in redacted
    assert redacted == "postgresql://spacex:***@localhost:5433/spacex_vod"
    assert redact_database_url("postgresql://localhost:5433/spacex_vod") == (
        "postgresql://localhost:5433/spacex_vod"
    )


def test_db_connection_closes_cleanly_and_wraps_operational_error_without_leaking_password(
    monkeypatch,
):
    closed = {"value": False}

    class DummyConn:
        def close(self):
            closed["value"] = True

    monkeypatch.setattr(psycopg, "connect", lambda url, connect_timeout=5: DummyConn())
    with db_connection("postgresql://spacex:pw@localhost:5433/spacex_vod") as conn:
        assert isinstance(conn, DummyConn)
    assert closed["value"] is True

    def fail_connect(url, connect_timeout=5):
        raise psycopg.OperationalError("connection refused")

    monkeypatch.setattr(psycopg, "connect", fail_connect)
    with pytest.raises(DatabaseConnectionError) as exc_info:
        with db_connection("postgresql://spacex:my_top_secret@localhost:5433/spacex_vod"):
            pass
    msg = str(exc_info.value)
    assert "my_top_secret" not in msg
    assert "--offline-csv" in msg
    assert "npm run db:up" in msg


def test_load_config_handles_empty_seed_and_trims_whitespace_env_values():
    cfg = load_config(
        env={
            "DATABASE_URL": "   ",
            "INTERNAL_API_TOKEN": "   ",
            "PORT": " 5055 ",
            "RECSYS_SEED": "",
        },
        load_dotenv_files=False,
    )
    assert cfg.database_url == "postgresql://spacex:spacex_secret@localhost:5433/spacex_vod"
    assert cfg.internal_api_token == ""
    assert cfg.cache_invalidate_url == "http://localhost:5055/api/internal/cache/invalidate"
    assert cfg.seed == 42


def test_redact_database_url_handles_dsn_bad_port_and_percent_encoded_secrets(
    monkeypatch,
):
    dsn = "host=localhost port=5433 user=spacex password=my_dsn_secret dbname=spacex_vod"
    redacted_dsn = redact_database_url(dsn)
    assert "my_dsn_secret" not in redacted_dsn
    assert "password=***" in redacted_dsn

    quoted_dsn = "host=localhost password='my secret pw' dbname=spacex_vod"
    redacted_quoted = redact_database_url(quoted_dsn)
    assert "my secret pw" not in redacted_quoted
    assert "password='***'" in redacted_quoted

    bad_port_uri = "postgresql://spacex:top_secret_pw@localhost:badport/spacex_vod"
    redacted_bad_port = redact_database_url(bad_port_uri)
    assert "top_secret_pw" not in redacted_bad_port
    assert "***" in redacted_bad_port

    def fail_with_decoded_pw(url, connect_timeout=5):
        raise psycopg.InterfaceError("auth failed for password p@ss and my_dsn_secret")

    monkeypatch.setattr(psycopg, "connect", fail_with_decoded_pw)
    with pytest.raises(DatabaseConnectionError) as exc_uri:
        with db_connection("postgresql://spacex:p%40ss@localhost:5433/spacex_vod"):
            pass
    assert "p%40ss" not in str(exc_uri.value)
    assert "p@ss" not in str(exc_uri.value)

    with pytest.raises(DatabaseConnectionError) as exc_dsn:
        with db_connection(dsn):
            pass
    assert "my_dsn_secret" not in str(exc_dsn.value)

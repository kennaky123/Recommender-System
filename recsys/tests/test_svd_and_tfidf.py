# recsys/tests/test_svd_and_tfidf.py
import math
import numpy as np
import pandas as pd
import pytest

from recsys.config import load_config
from recsys.models.funk_svd import FunkSvdBiasRecommender


def test_funk_svd_deterministic_and_converges():
    rng = np.random.default_rng(42)
    rows = [
        {
            "user_id": u,
            "movie_id": m,
            "rating": float(
                np.clip(
                    3.0 + (u % 2) * 1.5 - (m % 2) * 0.8 + rng.normal(0, 0.1),
                    0.5,
                    5.0,
                )
            ),
        }
        for u in range(1, 21)
        for m in range(1, 16)
    ]
    ratings = pd.DataFrame(rows)
    movies = pd.DataFrame([{"id": m} for m in range(1, 16)])

    m1 = FunkSvdBiasRecommender(k=8, epochs=15, seed=42).fit(ratings, movies)
    m2 = FunkSvdBiasRecommender(k=8, epochs=15, seed=42).fit(ratings, movies)

    assert np.allclose(m1.user_factors[1], m2.user_factors[1])
    assert np.allclose(m1.item_factors[1], m2.item_factors[1])
    assert m1.user_factors[1].dtype == np.float32
    assert m1.user_factors[1].shape == (8,)
    assert m1.item_factors[1].dtype == np.float32
    assert m1.item_factors[1].shape == (8,)
    assert m1.train_rmse_history[-1] < m1.train_rmse_history[0]
    assert 0.5 <= m1.predict_score(1, 1) <= 5.0

    cfg = load_config(env={}, load_dotenv_files=False)
    default_model = FunkSvdBiasRecommender.from_config(cfg.funk_svd, seed=cfg.seed)
    assert default_model.model_type == "funk_svd"
    assert default_model.get_hyperparams() == cfg.get_model_hyperparams("funk_svd")


def test_funk_svd_single_step_matches_exact_tdd_sgd_equations():
    ratings = pd.DataFrame([
        {"user_id": 1, "movie_id": 10, "rating": 5.0},
        {"user_id": 1, "movie_id": 20, "rating": 2.0},
        {"user_id": 2, "movie_id": 10, "rating": 3.0},
    ])
    movies = pd.DataFrame([{"id": 10}, {"id": 20}])

    lr, reg, k, init_std, seed = 0.01, 0.02, 4, 0.05, 7
    model = FunkSvdBiasRecommender(
        k=k,
        lr=lr,
        reg=reg,
        epochs=1,
        patience=3,
        val_ratio=0.0,
        init_std=init_std,
        seed=seed,
        batch_size=1,
    ).fit(ratings, movies)

    # Exact reproduction of TDD §3.4 initialization and SGD order
    ref_rng = np.random.default_rng(seed)
    p_ref = ref_rng.normal(0.0, init_std, size=(2, k)).astype(np.float64)
    q_ref = ref_rng.normal(0.0, init_std, size=(2, k)).astype(np.float64)
    bu_ref = np.zeros(2, dtype=np.float64)
    bi_ref = np.zeros(2, dtype=np.float64)
    mu = (5.0 + 2.0 + 3.0) / 3.0
    order = ref_rng.permutation(3)
    samples = [(0, 0, 5.0), (0, 1, 2.0), (1, 0, 3.0)]

    for idx in order:
        ui, mi, r = samples[int(idx)]
        pred = mu + bu_ref[ui] + bi_ref[mi] + float(np.dot(p_ref[ui], q_ref[mi]))
        err = r - pred
        bu_ref[ui] += lr * (err - reg * bu_ref[ui])
        bi_ref[mi] += lr * (err - reg * bi_ref[mi])
        p_old = p_ref[ui].copy()
        p_ref[ui] += lr * (err * q_ref[mi] - reg * p_old)
        q_ref[mi] += lr * (err * p_old - reg * q_ref[mi])

    assert math.isclose(model.global_mean, mu, abs_tol=1e-9)
    assert math.isclose(model.user_biases[1], float(bu_ref[0]), abs_tol=1e-9)
    assert math.isclose(model.user_biases[2], float(bu_ref[1]), abs_tol=1e-9)
    assert math.isclose(model.item_biases[10], float(bi_ref[0]), abs_tol=1e-9)
    assert math.isclose(model.item_biases[20], float(bi_ref[1]), abs_tol=1e-9)
    assert np.allclose(model.user_factors[1], p_ref[0].astype(np.float32), atol=1e-6)
    assert np.allclose(model.item_factors[10], q_ref[0].astype(np.float32), atol=1e-6)


def test_funk_svd_early_stopping_val_only_zeroing_and_edge_cases():
    unfitted = FunkSvdBiasRecommender()
    with pytest.raises(RuntimeError, match="must be fitted"):
        unfitted.predict_score(1, 1)

    with pytest.raises(ValueError):
        FunkSvdBiasRecommender(k=0)
    with pytest.raises(ValueError):
        FunkSvdBiasRecommender(lr=0.0)
    with pytest.raises(ValueError):
        FunkSvdBiasRecommender(reg=-0.1)
    with pytest.raises(ValueError):
        FunkSvdBiasRecommender(val_ratio=1.0)
    with pytest.raises(ValueError):
        FunkSvdBiasRecommender(patience=0)
    with pytest.raises(ValueError):
        FunkSvdBiasRecommender(batch_size=0)

    empty_ratings = pd.DataFrame(columns=["user_id", "movie_id", "rating"])
    empty_model = FunkSvdBiasRecommender(k=4).fit(empty_ratings, pd.DataFrame([{"id": 1}]))
    assert empty_model.total_ratings == 0
    assert empty_model.global_mean == 3.0
    assert empty_model.predict_score(1, 1) == 3.0

    # Duplicate (user_id, movie_id) keeps last rating
    dup_ratings = pd.DataFrame([
        {"user_id": 1, "movie_id": 1, "rating": 1.0},
        {"user_id": 1, "movie_id": 1, "rating": 5.0},
    ])
    dup_model = FunkSvdBiasRecommender(k=4, epochs=2, val_ratio=0.1).fit(
        dup_ratings, pd.DataFrame([{"id": 1}])
    )
    assert dup_model.total_ratings == 1
    assert dup_model.global_mean == 5.0

    # User 99 has 1 rating that lands in validation split -> must be zeroed (no init noise)
    base_rows = [
        {"user_id": u, "movie_id": m, "rating": 4.0 if (u + m) % 2 == 0 else 2.5}
        for u in range(1, 6)
        for m in range(1, 5)
    ]
    base_rows.append({"user_id": 99, "movie_id": 99, "rating": 4.5})
    # Pick seed where index 20 (user 99, movie 99) lands in first 2 validation positions
    found_val_only = False
    for probe_seed in range(100):
        perm = np.random.default_rng(probe_seed).permutation(len(base_rows))
        if 20 in perm[:2]:
            found_val_only = True
            val_model = FunkSvdBiasRecommender(
                k=4, epochs=5, patience=1, val_ratio=0.10, seed=probe_seed, batch_size=4
            ).fit(
                pd.DataFrame(base_rows),
                pd.DataFrame([{"id": m} for m in list(range(1, 5)) + [99]]),
            )
            assert val_model.user_biases[99] == 0.0
            assert np.allclose(val_model.user_factors[99], np.zeros(4, dtype=np.float32))
            assert val_model.item_biases[99] == 0.0
            assert np.allclose(val_model.item_factors[99], np.zeros(4, dtype=np.float32))
            break
    assert found_val_only

    # Unseen user / item fallback & finite explosion guard
    assert math.isclose(
        val_model.predict_score(8888, 8888), val_model.global_mean, abs_tol=1e-6
    )

    with pytest.raises(ValueError, match="non-finite"):
        FunkSvdBiasRecommender(k=4, lr=1e6, epochs=5, val_ratio=0.0, batch_size=1).fit(
            pd.DataFrame(base_rows),
            pd.DataFrame([{"id": m} for m in range(1, 5)]),
        )

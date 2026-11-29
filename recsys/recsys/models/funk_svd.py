"""Funk SVD with Bias recommender trained via vectorized mini-batch SGD (TDD §3.4)."""

from __future__ import annotations

import math
from typing import Any, Self

import numpy as np
import pandas as pd

from recsys.config import FunkSvdConfig
from recsys.models.base import RATING_MAX, RATING_MIN, BaseRecommender, clip_rating
from recsys.models.baseline import prepare_clean_ratings


def _validate_positive_int(value: int, name: str, *, minimum: int = 1) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        raise ValueError(f"{name} must be an integer >= {minimum}, got {value!r}.")
    return int(value)


def _validate_finite_float(
    value: float,
    name: str,
    *,
    allow_zero: bool = False,
    upper_exclusive: float | None = None,
) -> float:
    if isinstance(value, bool):
        raise ValueError(f"{name} must be a finite float, got {value!r}.")
    val = float(value)
    if not math.isfinite(val):
        raise ValueError(f"{name} must be finite, got {value!r}.")
    if allow_zero:
        if val < 0.0:
            raise ValueError(f"{name} must be >= 0.0, got {value!r}.")
    elif val <= 0.0:
        raise ValueError(f"{name} must be > 0.0, got {value!r}.")
    if upper_exclusive is not None and val >= upper_exclusive:
        raise ValueError(f"{name} must be < {upper_exclusive}, got {value!r}.")
    return val


class FunkSvdBiasRecommender(BaseRecommender):
    """Matrix Factorization (Funk SVD with user/item biases) via vectorized SGD."""

    model_type: str = "funk_svd"

    def __init__(
        self,
        k: int = 32,
        lr: float = 0.005,
        reg: float = 0.02,
        epochs: int = 30,
        patience: int = 3,
        val_ratio: float = 0.10,
        init_std: float = 0.05,
        seed: int = 42,
        batch_size: int = 256,
    ) -> None:
        super().__init__()
        self.k = _validate_positive_int(k, "k")
        self.lr = _validate_finite_float(lr, "lr", allow_zero=False)
        self.reg = _validate_finite_float(reg, "reg", allow_zero=True)
        self.epochs = _validate_positive_int(epochs, "epochs")
        self.patience = _validate_positive_int(patience, "patience")
        self.val_ratio = _validate_finite_float(
            val_ratio, "val_ratio", allow_zero=True, upper_exclusive=1.0
        )
        self.init_std = _validate_finite_float(init_std, "init_std", allow_zero=False)
        self.seed = _validate_positive_int(seed, "seed", minimum=0)
        self.batch_size = _validate_positive_int(batch_size, "batch_size")

        self.global_mean: float = 3.0
        self.total_ratings: int = 0
        self.user_means: dict[int, float] = {}
        self.user_counts: dict[int, int] = {}
        self.user_biases: dict[int, float] = {}
        self.user_factors: dict[int, np.ndarray] = {}
        self.item_means: dict[int, float] = {}
        self.item_counts: dict[int, int] = {}
        self.item_biases: dict[int, float] = {}
        self.item_factors: dict[int, np.ndarray] = {}
        self.train_rmse_history: list[float] = []
        self.val_rmse_history: list[float] = []
        self.best_epoch: int = 0
        self.best_val_rmse: float | None = None
        self.stopped_early: bool = False

    @classmethod
    def from_config(
        cls,
        cfg: FunkSvdConfig,
        *,
        seed: int = 42,
        batch_size: int = 256,
    ) -> FunkSvdBiasRecommender:
        """Instantiate from a frozen `FunkSvdConfig`."""
        return cls(
            k=cfg.k,
            lr=cfg.lr,
            reg=cfg.reg,
            epochs=cfg.epochs,
            patience=cfg.patience,
            val_ratio=cfg.val_ratio,
            init_std=cfg.init_std,
            seed=seed,
            batch_size=batch_size,
        )

    def _reset_state(self) -> None:
        self.global_mean = 3.0
        self.total_ratings = 0
        self.user_means = {}
        self.user_counts = {}
        self.user_biases = {}
        self.user_factors = {}
        self.item_means = {}
        self.item_counts = {}
        self.item_biases = {}
        self.item_factors = {}
        self.train_rmse_history = []
        self.val_rmse_history = []
        self.best_epoch = 0
        self.best_val_rmse = None
        self.stopped_early = False

    @staticmethod
    def _compute_rmse(
        mu: float,
        b_u: np.ndarray,
        b_i: np.ndarray,
        p_u: np.ndarray,
        q_i: np.ndarray,
        u_indices: np.ndarray,
        i_indices: np.ndarray,
        targets: np.ndarray,
    ) -> float:
        raw_preds = (
            mu
            + b_u[u_indices]
            + b_i[i_indices]
            + np.einsum("ij,ij->i", p_u[u_indices], q_i[i_indices])
        )
        if not np.all(np.isfinite(raw_preds)):
            raise ValueError("Funk SVD encountered non-finite predictions during evaluation.")
        clipped = np.clip(raw_preds, RATING_MIN, RATING_MAX)
        rmse = float(np.sqrt(np.mean((targets - clipped) ** 2)))
        if not math.isfinite(rmse):
            raise ValueError("Funk SVD encountered non-finite RMSE.")
        return rmse

    def fit(
        self,
        ratings_df: pd.DataFrame,
        movies_df: pd.DataFrame,
        **kwargs: Any,
    ) -> Self:
        """Fit user/item biases and latent factors via vectorized mini-batch SGD."""
        clean = prepare_clean_ratings(ratings_df)
        self._set_catalog_from_movies(movies_df)
        self._reset_state()

        if clean.empty:
            self._is_fitted = True
            return self

        self.total_ratings = int(len(clean))
        user_ids = clean["user_id"].to_numpy(dtype=np.int64)
        movie_ids = clean["movie_id"].to_numpy(dtype=np.int64)
        ratings = clean["rating"].to_numpy(dtype=np.float64)

        unique_users, u_idx = np.unique(user_ids, return_inverse=True)
        unique_items, i_idx = np.unique(movie_ids, return_inverse=True)

        n_users = len(unique_users)
        n_items = len(unique_items)
        u_counts = np.bincount(u_idx, minlength=n_users)
        i_counts = np.bincount(i_idx, minlength=n_items)
        u_means = np.bincount(u_idx, weights=ratings, minlength=n_users) / u_counts
        i_means = np.bincount(i_idx, weights=ratings, minlength=n_items) / i_counts

        for idx, uid in enumerate(unique_users):
            uid_int = int(uid)
            self.user_counts[uid_int] = int(u_counts[idx])
            self.user_means[uid_int] = float(u_means[idx])

        for idx, mid in enumerate(unique_items):
            mid_int = int(mid)
            self.item_counts[mid_int] = int(i_counts[idx])
            self.item_means[mid_int] = float(i_means[idx])

        n = len(ratings)
        rng = np.random.default_rng(self.seed)
        if self.val_ratio > 0.0 and n >= 10:
            perm = rng.permutation(n)
            n_val = max(1, int(n * self.val_ratio))
            val_i = perm[:n_val]
            tr_i = perm[n_val:]
        else:
            val_i = np.empty(0, dtype=np.int64)
            tr_i = np.arange(n, dtype=np.int64)

        mu = float(np.mean(ratings[tr_i]))
        self.global_mean = mu

        p_u = rng.normal(0.0, self.init_std, size=(n_users, self.k)).astype(np.float64)
        q_i = rng.normal(0.0, self.init_std, size=(n_items, self.k)).astype(np.float64)
        b_u = np.zeros(n_users, dtype=np.float64)
        b_i = np.zeros(n_items, dtype=np.float64)

        train_u_all = u_idx[tr_i]
        train_i_all = i_idx[tr_i]
        train_r_all = ratings[tr_i]
        train_u_seen = np.zeros(n_users, dtype=bool)
        train_u_seen[train_u_all] = True
        train_i_seen = np.zeros(n_items, dtype=bool)
        train_i_seen[train_i_all] = True

        has_val = len(val_i) > 0
        if has_val:
            val_u_all = u_idx[val_i]
            val_i_all = i_idx[val_i]
            val_r_all = ratings[val_i]

        best_val = math.inf
        wait = 0
        best_state: tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray] | None = None
        n_train = len(tr_i)

        for epoch in range(1, self.epochs + 1):
            order = rng.permutation(n_train)
            tu = train_u_all[order]
            tm = train_i_all[order]
            tr = train_r_all[order]

            for start in range(0, n_train, self.batch_size):
                end = start + self.batch_size
                ub = tu[start:end]
                mb = tm[start:end]
                rb = tr[start:end]

                pu = p_u[ub]
                qi = q_i[mb]
                bu_b = b_u[ub]
                bi_b = b_i[mb]

                preds = mu + bu_b + bi_b + np.einsum("ij,ij->i", pu, qi)
                err = rb - preds
                if not np.all(np.isfinite(err)):
                    raise ValueError("Funk SVD encountered non-finite error during SGD.")

                np.add.at(b_u, ub, self.lr * (err - self.reg * bu_b))
                np.add.at(b_i, mb, self.lr * (err - self.reg * bi_b))
                np.add.at(p_u, ub, self.lr * (err[:, None] * qi - self.reg * pu))
                np.add.at(q_i, mb, self.lr * (err[:, None] * pu - self.reg * qi))

            if not (
                np.all(np.isfinite(b_u))
                and np.all(np.isfinite(b_i))
                and np.all(np.isfinite(p_u))
                and np.all(np.isfinite(q_i))
            ):
                raise ValueError("Funk SVD encountered non-finite parameters during SGD.")

            train_rmse = self._compute_rmse(
                mu, b_u, b_i, p_u, q_i, train_u_all, train_i_all, train_r_all
            )
            self.train_rmse_history.append(train_rmse)

            if has_val:
                val_rmse = self._compute_rmse(
                    mu, b_u, b_i, p_u, q_i, val_u_all, val_i_all, val_r_all
                )
                self.val_rmse_history.append(val_rmse)
                if val_rmse < best_val - 1e-6:
                    best_val = val_rmse
                    self.best_val_rmse = float(val_rmse)
                    self.best_epoch = epoch
                    wait = 0
                    best_state = (b_u.copy(), b_i.copy(), p_u.copy(), q_i.copy())
                else:
                    wait += 1
                    if wait >= self.patience:
                        self.stopped_early = True
                        break
            else:
                self.best_epoch = epoch

        if best_state is not None:
            b_u, b_i, p_u, q_i = best_state

        # Zero-out validation-only entities so they carry no random init noise.
        b_u[~train_u_seen] = 0.0
        p_u[~train_u_seen] = 0.0
        b_i[~train_i_seen] = 0.0
        q_i[~train_i_seen] = 0.0

        for idx, uid in enumerate(unique_users):
            uid_int = int(uid)
            self.user_biases[uid_int] = float(b_u[idx])
            self.user_factors[uid_int] = p_u[idx].astype(np.float32)

        for idx, mid in enumerate(unique_items):
            mid_int = int(mid)
            self.item_biases[mid_int] = float(b_i[idx])
            self.item_factors[mid_int] = q_i[idx].astype(np.float32)

        self._is_fitted = True
        return self

    def predict_raw(self, user_id: int, movie_id: int) -> float:
        """Return unclipped prediction `mu + b_u + b_i + q_i^T p_u`."""
        self._require_fitted()
        uid = int(user_id)
        mid = int(movie_id)
        pred = (
            self.global_mean
            + self.user_biases.get(uid, 0.0)
            + self.item_biases.get(mid, 0.0)
        )
        pu = self.user_factors.get(uid)
        qi = self.item_factors.get(mid)
        if pu is not None and qi is not None:
            pred += float(np.dot(pu.astype(np.float64), qi.astype(np.float64)))
        return float(pred)

    def predict_score(self, user_id: int, movie_id: int) -> float:
        """Predict clipped rating in `[0.5, 5.0]`."""
        return clip_rating(self.predict_raw(user_id, movie_id))

    def get_hyperparams(self) -> dict[str, Any]:
        """Return pinned Funk SVD hyperparameters matching `FunkSvdConfig`."""
        return {
            "k": self.k,
            "lr": self.lr,
            "reg": self.reg,
            "epochs": self.epochs,
            "patience": self.patience,
            "val_ratio": self.val_ratio,
            "init_std": self.init_std,
        }


__all__ = ["FunkSvdBiasRecommender"]

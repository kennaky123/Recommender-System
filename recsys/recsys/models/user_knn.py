"""User-based Pearson kNN Collaborative Filtering recommender (TDD §3.2)."""

from __future__ import annotations

from typing import Any, Self

import numpy as np
import pandas as pd
from scipy.sparse import csr_matrix

from recsys.config import UserKnnConfig
from recsys.models.base import BaseRecommender, clip_rating
from recsys.models.baseline import (
    BaselineBiasRecommender,
    _validate_non_negative_finite,
    _validate_positive_int,
    prepare_clean_ratings,
)


class UserKnnPearsonRecommender(BaseRecommender):
    """User-based kNN CF using exact co-rating Pearson correlation, shrinkage, and case amplification."""

    model_type: str = "user_knn"

    def __init__(
        self,
        beta_u: float = 15.0,
        rho: float = 2.5,
        min_co_ratings: int = 3,
        top_k: int = 50,
        block_size: int = 512,
    ) -> None:
        super().__init__()
        self.beta_u = _validate_non_negative_finite(beta_u, "beta_u")
        self.rho = _validate_non_negative_finite(rho, "rho")
        self.min_co_ratings = _validate_positive_int(min_co_ratings, "min_co_ratings")
        self.top_k = _validate_positive_int(top_k, "top_k")
        self.block_size = _validate_positive_int(block_size, "block_size")

        self.user_neighbors: dict[int, list[tuple[int, float, int]]] = {}
        self.user_means: dict[int, float] = {}
        self.baseline: BaselineBiasRecommender = BaselineBiasRecommender()
        self._user_movie_ratings: dict[int, dict[int, float]] = {}
        self._movie_raters: dict[int, list[tuple[int, float]]] = {}

    @classmethod
    def from_config(cls, cfg: UserKnnConfig) -> UserKnnPearsonRecommender:
        """Instantiate from a frozen `UserKnnConfig`."""
        return cls(
            beta_u=cfg.beta_u,
            rho=cfg.rho,
            min_co_ratings=cfg.min_co_ratings,
            top_k=cfg.top_k,
        )

    def fit(
        self,
        ratings_df: pd.DataFrame,
        movies_df: pd.DataFrame,
        *,
        baseline: BaselineBiasRecommender | None = None,
        **kwargs: Any,
    ) -> Self:
        """Compute Top-K positive Pearson neighbors per user over exact co-rated intersections."""
        clean = prepare_clean_ratings(ratings_df)
        self._set_catalog_from_movies(movies_df)

        if baseline is not None:
            baseline._require_fitted()
            self.baseline = baseline
        else:
            self.baseline = BaselineBiasRecommender().fit(clean, movies_df)

        self.user_neighbors = {}
        self.user_means = {}
        self._user_movie_ratings = {}
        self._movie_raters = {}

        if clean.empty:
            self._is_fitted = True
            return self

        user_ids = clean["user_id"].to_numpy(dtype=np.int64)
        movie_ids = clean["movie_id"].to_numpy(dtype=np.int64)
        ratings = clean["rating"].to_numpy(dtype=np.float64)

        unique_users, u_idx = np.unique(user_ids, return_inverse=True)
        u_counts = np.bincount(u_idx)
        u_sums = np.bincount(u_idx, weights=ratings)
        u_means = u_sums / u_counts

        for idx, uid in enumerate(unique_users):
            self.user_means[int(uid)] = float(u_means[idx])

        for uid_val, mid_val, rating_val in zip(
            user_ids.tolist(), movie_ids.tolist(), ratings.tolist()
        ):
            self._user_movie_ratings.setdefault(uid_val, {})[mid_val] = rating_val
            self._movie_raters.setdefault(mid_val, []).append((uid_val, rating_val))

        active_mask = u_counts[u_idx] >= self.min_co_ratings
        if not np.any(active_mask):
            self._is_fitted = True
            return self

        active_u_ids = user_ids[active_mask]
        active_m_ids = movie_ids[active_mask]
        active_ratings = ratings[active_mask]
        active_u_means = u_means[u_idx[active_mask]]
        centered = active_ratings - active_u_means

        unique_active_users, row_idx = np.unique(active_u_ids, return_inverse=True)
        _, col_idx = np.unique(active_m_ids, return_inverse=True)
        n_active_users = len(unique_active_users)
        n_active_items = int(col_idx.max()) + 1

        # Separate binary indicator B so r_ui == mean(r_u) still counts toward co-ratings.
        ones = np.ones(len(active_ratings), dtype=np.float64)
        B = csr_matrix((ones, (row_idx, col_idx)), shape=(n_active_users, n_active_items))
        C = csr_matrix((centered, (row_idx, col_idx)), shape=(n_active_users, n_active_items))
        C2 = csr_matrix(
            (centered * centered, (row_idx, col_idx)),
            shape=(n_active_users, n_active_items),
        )

        B_T = B.T.tocsr()
        C_T = C.T.tocsr()
        C2_T = C2.T.tocsr()

        for start in range(0, n_active_users, self.block_size):
            end = min(start + self.block_size, n_active_users)
            co = (B[start:end] @ B_T).toarray()
            num = (C[start:end] @ C_T).toarray()
            sq_u = (C2[start:end] @ B_T).toarray()
            sq_v = (B[start:end] @ C2_T).toarray()

            denom = np.sqrt(sq_u * sq_v)
            valid = (co >= self.min_co_ratings) & (num > 0.0) & (denom > 1e-12)
            local_rows = np.arange(end - start)
            valid[local_rows, np.arange(start, end)] = False

            for r_local in range(end - start):
                cols = np.flatnonzero(valid[r_local])
                if len(cols) == 0:
                    continue

                co_vals = co[r_local, cols]
                pearson = np.clip(num[r_local, cols] / denom[r_local, cols], 0.0, 1.0)
                sims = (co_vals / (co_vals + self.beta_u)) * (pearson ** self.rho)

                pos_mask = sims > 0.0
                if not np.any(pos_mask):
                    continue
                cols = cols[pos_mask]
                sims = sims[pos_mask]
                co_vals = co_vals[pos_mask]

                if len(sims) > self.top_k:
                    kth_sim = float(np.partition(sims, len(sims) - self.top_k)[len(sims) - self.top_k])
                    keep = sims >= kth_sim
                    cols = cols[keep]
                    sims = sims[keep]
                    co_vals = co_vals[keep]

                uid = int(unique_active_users[start + r_local])
                nbrs = [
                    (int(unique_active_users[int(c)]), float(s), int(round(cnt)))
                    for c, s, cnt in zip(cols, sims, co_vals)
                ]
                nbrs.sort(key=lambda item: (-item[1], -item[2], item[0]))
                self.user_neighbors[uid] = nbrs[: self.top_k]

        self._is_fitted = True
        return self

    def predict_score(self, user_id: int, movie_id: int) -> float:
        """Predict rating via mean-centered weighted average over Top-K positive neighbors."""
        self._require_fitted()
        uid = int(user_id)
        mid = int(movie_id)

        user_mean = self.user_means.get(uid)
        neighbors = self.user_neighbors.get(uid)
        if user_mean is None or not neighbors:
            return self.baseline.predict_score(uid, mid)

        numer = 0.0
        denom = 0.0
        for nbr_uid, sim, _ in neighbors:
            r_vi = self._user_movie_ratings.get(nbr_uid, {}).get(mid)
            if r_vi is None:
                continue
            numer += sim * (r_vi - self.user_means[nbr_uid])
            denom += abs(sim)

        if denom > 1e-12:
            return clip_rating(user_mean + numer / denom)
        return self.baseline.predict_score(uid, mid)

    def get_hyperparams(self) -> dict[str, Any]:
        """Return pinned User-kNN hyperparameters matching `UserKnnConfig`."""
        return {
            "beta_u": self.beta_u,
            "rho": self.rho,
            "min_co_ratings": self.min_co_ratings,
            "top_k": self.top_k,
        }


__all__ = ["UserKnnPearsonRecommender"]

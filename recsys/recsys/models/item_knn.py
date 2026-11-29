"""Item-based Adjusted Cosine kNN Collaborative Filtering recommender (TDD §3.3)."""

from __future__ import annotations

from typing import Any, Self

import numpy as np
import pandas as pd
from scipy.sparse import csr_matrix

from recsys.config import ItemKnnConfig
from recsys.models.base import BaseRecommender, clip_rating
from recsys.models.baseline import (
    BaselineBiasRecommender,
    _validate_non_negative_finite,
    _validate_positive_int,
    prepare_clean_ratings,
)


class ItemKnnAdjustedCosineRecommender(BaseRecommender):
    """Item-based kNN CF using exact co-rating Adjusted Cosine similarity and shrinkage."""

    model_type: str = "item_knn"

    def __init__(
        self,
        beta_i: float = 10.0,
        min_co_ratings: int = 3,
        top_k: int = 50,
        block_size: int = 512,
    ) -> None:
        super().__init__()
        self.beta_i = _validate_non_negative_finite(beta_i, "beta_i")
        self.min_co_ratings = _validate_positive_int(min_co_ratings, "min_co_ratings")
        self.top_k = _validate_positive_int(top_k, "top_k")
        self.block_size = _validate_positive_int(block_size, "block_size")

        self.item_neighbors: dict[int, list[tuple[int, float, int]]] = {}
        self.baseline: BaselineBiasRecommender = BaselineBiasRecommender()
        self._user_movie_ratings: dict[int, dict[int, float]] = {}

    @classmethod
    def from_config(cls, cfg: ItemKnnConfig) -> ItemKnnAdjustedCosineRecommender:
        """Instantiate from a frozen `ItemKnnConfig`."""
        return cls(
            beta_i=cfg.beta_i,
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
        """Compute Top-K positive Adjusted Cosine neighbors per item over exact co-rated users."""
        clean = prepare_clean_ratings(ratings_df)
        self._set_catalog_from_movies(movies_df)

        if baseline is not None:
            baseline._require_fitted()
            self.baseline = baseline
        else:
            self.baseline = BaselineBiasRecommender().fit(clean, movies_df)

        self.item_neighbors = {}
        self._user_movie_ratings = {}

        if clean.empty:
            self._is_fitted = True
            return self

        user_ids = clean["user_id"].to_numpy(dtype=np.int64)
        movie_ids = clean["movie_id"].to_numpy(dtype=np.int64)
        ratings = clean["rating"].to_numpy(dtype=np.float64)

        for uid_val, mid_val, rating_val in zip(
            user_ids.tolist(), movie_ids.tolist(), ratings.tolist()
        ):
            self._user_movie_ratings.setdefault(uid_val, {})[mid_val] = rating_val

        # Compute r_bar_u across ALL ratings per user before filtering sparse items.
        _, u_idx = np.unique(user_ids, return_inverse=True)
        u_counts = np.bincount(u_idx)
        u_sums = np.bincount(u_idx, weights=ratings)
        u_means = u_sums / u_counts
        centered_all = ratings - u_means[u_idx]

        _, i_idx = np.unique(movie_ids, return_inverse=True)
        i_counts = np.bincount(i_idx)
        active_mask = i_counts[i_idx] >= self.min_co_ratings
        if not np.any(active_mask):
            self._is_fitted = True
            return self

        active_m_ids = movie_ids[active_mask]
        active_u_ids = user_ids[active_mask]
        active_centered = centered_all[active_mask]

        unique_active_items, row_idx = np.unique(active_m_ids, return_inverse=True)
        _, col_idx = np.unique(active_u_ids, return_inverse=True)
        n_active_items = len(unique_active_items)
        n_active_users = int(col_idx.max()) + 1

        # Separate binary indicator B so r_ui == mean(r_u) still counts toward co-ratings.
        ones = np.ones(len(active_centered), dtype=np.float64)
        B = csr_matrix((ones, (row_idx, col_idx)), shape=(n_active_items, n_active_users))
        C = csr_matrix(
            (active_centered, (row_idx, col_idx)), shape=(n_active_items, n_active_users)
        )
        C2 = csr_matrix(
            (active_centered * active_centered, (row_idx, col_idx)),
            shape=(n_active_items, n_active_users),
        )

        B_T = B.T.tocsr()
        C_T = C.T.tocsr()
        C2_T = C2.T.tocsr()

        for start in range(0, n_active_items, self.block_size):
            end = min(start + self.block_size, n_active_items)
            co = (B[start:end] @ B_T).toarray()
            num = (C[start:end] @ C_T).toarray()
            sq_i = (C2[start:end] @ B_T).toarray()
            sq_j = (B[start:end] @ C2_T).toarray()

            denom = np.sqrt(sq_i * sq_j)
            valid = (co >= self.min_co_ratings) & (num > 0.0) & (denom > 1e-12)
            local_rows = np.arange(end - start)
            valid[local_rows, np.arange(start, end)] = False

            for r_local in range(end - start):
                cols = np.flatnonzero(valid[r_local])
                if len(cols) == 0:
                    continue

                co_vals = co[r_local, cols]
                adjcos = np.clip(num[r_local, cols] / denom[r_local, cols], 0.0, 1.0)
                sims = (co_vals / (co_vals + self.beta_i)) * adjcos

                pos_mask = sims > 0.0
                if not np.any(pos_mask):
                    continue
                cols = cols[pos_mask]
                sims = sims[pos_mask]
                co_vals = co_vals[pos_mask]

                if len(sims) > self.top_k:
                    kth_sim = float(
                        np.partition(sims, len(sims) - self.top_k)[len(sims) - self.top_k]
                    )
                    keep = sims >= kth_sim
                    cols = cols[keep]
                    sims = sims[keep]
                    co_vals = co_vals[keep]

                mid = int(unique_active_items[start + r_local])
                nbrs = [
                    (int(unique_active_items[int(c)]), float(s), int(round(cnt)))
                    for c, s, cnt in zip(cols, sims, co_vals)
                ]
                nbrs.sort(key=lambda item: (-item[1], -item[2], item[0]))
                self.item_neighbors[mid] = nbrs[: self.top_k]

        self._is_fitted = True
        return self

    def predict_score(self, user_id: int, movie_id: int) -> float:
        """Predict rating via baseline-offset weighted average over Top-K similar rated items."""
        self._require_fitted()
        uid = int(user_id)
        mid = int(movie_id)

        b_ui = self.baseline.predict_raw(uid, mid)
        neighbors = self.item_neighbors.get(mid)
        user_ratings = self._user_movie_ratings.get(uid)
        if not neighbors or not user_ratings:
            return clip_rating(b_ui)

        numer = 0.0
        denom = 0.0
        for nbr_mid, sim, _ in neighbors:
            r_uj = user_ratings.get(nbr_mid)
            if r_uj is None:
                continue
            numer += sim * (r_uj - self.baseline.predict_raw(uid, nbr_mid))
            denom += abs(sim)

        if denom > 1e-12:
            return clip_rating(b_ui + numer / denom)
        return clip_rating(b_ui)

    def get_hyperparams(self) -> dict[str, Any]:
        """Return pinned Item-kNN hyperparameters matching `ItemKnnConfig`."""
        return {
            "beta_i": self.beta_i,
            "min_co_ratings": self.min_co_ratings,
            "top_k": self.top_k,
        }


__all__ = ["ItemKnnAdjustedCosineRecommender"]

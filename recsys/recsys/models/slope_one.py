"""Weighted Slope One Collaborative Filtering recommender (TDD §3.5)."""

from __future__ import annotations

from typing import Any, Self

import numpy as np
import pandas as pd
from scipy.sparse import csr_matrix

from recsys.config import SlopeOneConfig
from recsys.models.base import BaseRecommender, clip_rating
from recsys.models.baseline import (
    BaselineBiasRecommender,
    _validate_positive_int,
    prepare_clean_ratings,
)


class WeightedSlopeOneRecommender(BaseRecommender):
    """Weighted Slope One CF with pairwise deviations `dev_{j,i} = mean(r_uj - r_ui)`."""

    model_type: str = "slope_one"

    def __init__(
        self,
        min_co_ratings: int = 2,
        top_k: int = 50,
        block_size: int = 512,
    ) -> None:
        super().__init__()
        self.min_co_ratings = _validate_positive_int(min_co_ratings, "min_co_ratings")
        self.top_k = _validate_positive_int(top_k, "top_k")
        self.block_size = _validate_positive_int(block_size, "block_size")

        self.pair_devs: dict[int, list[tuple[int, float, int]]] = {}
        self.baseline: BaselineBiasRecommender = BaselineBiasRecommender()
        self._user_movie_ratings: dict[int, dict[int, float]] = {}

    @classmethod
    def from_config(cls, cfg: SlopeOneConfig) -> WeightedSlopeOneRecommender:
        """Instantiate from a frozen `SlopeOneConfig`."""
        return cls(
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
        """Compute Top-K pairwise rating deviations per target movie using chunked sparse CSR."""
        clean = prepare_clean_ratings(ratings_df)
        self._set_catalog_from_movies(movies_df)

        if baseline is not None:
            baseline._require_fitted()
            self.baseline = baseline
        else:
            self.baseline = BaselineBiasRecommender().fit(clean, movies_df)

        self.pair_devs = {}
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

        _, i_idx = np.unique(movie_ids, return_inverse=True)
        i_counts = np.bincount(i_idx)
        active_mask = i_counts[i_idx] >= self.min_co_ratings
        if not np.any(active_mask):
            self._is_fitted = True
            return self

        active_m_ids = movie_ids[active_mask]
        active_u_ids = user_ids[active_mask]
        active_ratings = ratings[active_mask]

        unique_active_items, row_idx = np.unique(active_m_ids, return_inverse=True)
        _, col_idx = np.unique(active_u_ids, return_inverse=True)
        n_active_items = len(unique_active_items)
        n_active_users = int(col_idx.max()) + 1

        ones = np.ones(len(active_ratings), dtype=np.float64)
        B = csr_matrix((ones, (row_idx, col_idx)), shape=(n_active_items, n_active_users))
        R = csr_matrix(
            (active_ratings, (row_idx, col_idx)), shape=(n_active_items, n_active_users)
        )

        B_T = B.T.tocsr()
        R_T = R.T.tocsr()

        for start in range(0, n_active_items, self.block_size):
            end = min(start + self.block_size, n_active_items)
            co = (B[start:end] @ B_T).toarray()
            sum_i = (R[start:end] @ B_T).toarray()
            sum_j = (B[start:end] @ R_T).toarray()

            valid = co >= self.min_co_ratings
            local_rows = np.arange(end - start)
            valid[local_rows, np.arange(start, end)] = False

            for r_local in range(end - start):
                cols = np.flatnonzero(valid[r_local])
                if len(cols) == 0:
                    continue

                co_vals = co[r_local, cols]
                if len(cols) > self.top_k:
                    kth_count = float(
                        np.partition(co_vals, len(co_vals) - self.top_k)[len(co_vals) - self.top_k]
                    )
                    keep = co_vals >= kth_count
                    cols = cols[keep]
                    co_vals = co_vals[keep]

                # dev_{j,i} = mean_{u in U_{j,i}}(r_uj - r_ui) per TDD §3.5.
                devs = (sum_j[r_local, cols] - sum_i[r_local, cols]) / co_vals
                target_mid = int(unique_active_items[start + r_local])
                entries = [
                    (int(unique_active_items[int(c)]), float(dev_ji), int(round(cnt)))
                    for c, dev_ji, cnt in zip(cols, devs, co_vals)
                ]
                entries.sort(key=lambda item: (-item[2], abs(item[1]), item[0]))
                self.pair_devs[target_mid] = entries[: self.top_k]

        self._is_fitted = True
        return self

    def predict_score(self, user_id: int, movie_id: int) -> float:
        """Predict rating via co-rating-count weighted average of `(r_uj - dev_{j,i})`."""
        self._require_fitted()
        uid = int(user_id)
        mid = int(movie_id)

        devs = self.pair_devs.get(mid)
        user_ratings = self._user_movie_ratings.get(uid)
        if not devs or not user_ratings:
            return self.baseline.predict_score(uid, mid)

        numer = 0.0
        denom = 0
        for nbr_mid, dev_ji, c_ji in devs:
            r_uj = user_ratings.get(nbr_mid)
            if r_uj is None:
                continue
            numer += (r_uj - dev_ji) * c_ji
            denom += c_ji

        if denom > 0:
            return clip_rating(numer / denom)
        return self.baseline.predict_score(uid, mid)

    def get_hyperparams(self) -> dict[str, Any]:
        """Return pinned Slope One hyperparameters matching `SlopeOneConfig`."""
        return {
            "min_co_ratings": self.min_co_ratings,
            "top_k": self.top_k,
        }


__all__ = ["WeightedSlopeOneRecommender"]

"""Complete 12-metric offline evaluation suite (Accuracy, Ranking, Beyond-Accuracy) (TDD §5.2)."""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from collections.abc import Set as AbstractSet
from dataclasses import dataclass
from typing import Any

import numpy as np
import pandas as pd

from recsys.models.base import RATING_MAX, RATING_MIN
from recsys.models.hybrid import tfidf_cosine_similarity


@dataclass(frozen=True)
class AccuracySummary:
    """Global (micro) and per-user (macro) rating prediction accuracy summary."""

    rmse: float
    mae: float
    nmae: float
    macro_rmse: float
    macro_mae: float
    macro_nmae: float
    per_user_rmse: dict[int, float]
    per_user_mae: dict[int, float]
    n_predictions: int
    n_users: int


@dataclass(frozen=True)
class RankingAndBeyondSummary:
    """Ranking and beyond-accuracy metrics evaluated at cutoff `k`."""

    k: int
    precision_at_k: float
    recall_at_k: float
    f1_at_k: float
    mrr: float
    ndcg_at_k: float
    catalog_coverage: float
    intra_list_diversity: float
    novelty: float
    serendipity: float
    long_tail_share: float
    n_ranking_users: int
    n_total_users: int
    per_user: dict[str, dict[int, float]]


@dataclass(frozen=True)
class EvaluationResult:
    """Combined accuracy and multi-K ranking/beyond-accuracy evaluation output."""

    accuracy: AccuracySummary
    by_k: dict[int, RankingAndBeyondSummary]
    relevance_threshold: float

    def to_db_row_dict(self, k: int) -> dict[str, float | None]:
        """Serialize the 12 core metrics at cutoff `k` for `experiment_metrics`."""
        if k not in self.by_k:
            raise KeyError(f"EvaluationResult does not contain cutoff k={k!r}.")
        summary = self.by_k[k]

        def _safe(val: float) -> float | None:
            f = float(val)
            return f if math.isfinite(f) else None

        return {
            "rmse": _safe(self.accuracy.rmse),
            "mae": _safe(self.accuracy.mae),
            "nmae": _safe(self.accuracy.nmae),
            "precision_at_k": _safe(summary.precision_at_k),
            "recall_at_k": _safe(summary.recall_at_k),
            "f1_at_k": _safe(summary.f1_at_k),
            "mrr": _safe(summary.mrr),
            "ndcg_at_k": _safe(summary.ndcg_at_k),
            "catalog_coverage": _safe(summary.catalog_coverage),
            "intra_list_diversity": _safe(summary.intra_list_diversity),
            "novelty": _safe(summary.novelty),
            "serendipity": _safe(summary.serendipity),
        }


def _dedupe_top_k(recommended_ids: Sequence[int], k: int) -> list[int]:
    if k <= 0:
        return []
    seen: set[int] = set()
    out: list[int] = []
    for raw_mid in recommended_ids:
        mid = int(raw_mid)
        if mid in seen:
            continue
        seen.add(mid)
        out.append(mid)
        if len(out) >= k:
            break
    return out


def compute_accuracy_metrics(
    y_true: Sequence[float],
    y_pred: Sequence[float],
    *,
    rating_range: float = RATING_MAX - RATING_MIN,
) -> dict[str, float]:
    """Compute RMSE, MAE, and NMAE over aligned finite rating sequences."""
    rng = float(rating_range)
    if not math.isfinite(rng) or rng <= 0.0:
        raise ValueError(f"rating_range must be finite and > 0, got {rating_range!r}.")

    true_arr = np.asarray(y_true, dtype=np.float64)
    pred_arr = np.asarray(y_pred, dtype=np.float64)
    if true_arr.shape != pred_arr.shape:
        raise ValueError(
            f"y_true and y_pred shapes must match, got {true_arr.shape} vs {pred_arr.shape}."
        )
    if true_arr.size == 0:
        return {"rmse": math.nan, "mae": math.nan, "nmae": math.nan}
    if not (np.all(np.isfinite(true_arr)) and np.all(np.isfinite(pred_arr))):
        raise ValueError("y_true and y_pred must contain only finite values.")

    diff = true_arr - pred_arr
    rmse = float(np.sqrt(np.mean(diff * diff)))
    mae = float(np.mean(np.abs(diff)))
    nmae = float(mae / rng)
    return {"rmse": rmse, "mae": mae, "nmae": nmae}


def compute_ranking_metrics_for_user(
    recommended_ids: Sequence[int],
    relevant_ids: AbstractSet[int],
    k: int,
) -> dict[str, float]:
    """Compute Precision@K, Recall@K, F1@K, MRR, and nDCG@K for one user."""
    if k <= 0:
        return {"precision": 0.0, "recall": 0.0, "f1": 0.0, "mrr": 0.0, "ndcg": 0.0}

    top_k = _dedupe_top_k(recommended_ids, int(k))
    rel_set = {int(mid) for mid in relevant_ids}
    if not rel_set or not top_k:
        return {"precision": 0.0, "recall": 0.0, "f1": 0.0, "mrr": 0.0, "ndcg": 0.0}

    hits = 0
    first_hit_rank = 0
    dcg = 0.0
    for rank_idx, mid in enumerate(top_k, start=1):
        if mid in rel_set:
            hits += 1
            if first_hit_rank == 0:
                first_hit_rank = rank_idx
            dcg += 1.0 / math.log2(rank_idx + 1)

    precision = hits / float(k)
    recall = hits / float(len(rel_set))
    f1 = (
        (2.0 * precision * recall) / (precision + recall)
        if (precision + recall) > 0.0
        else 0.0
    )
    mrr = (1.0 / float(first_hit_rank)) if first_hit_rank > 0 else 0.0

    ideal_hits = min(int(k), len(rel_set))
    idcg = sum(1.0 / math.log2(pos + 1) for pos in range(1, ideal_hits + 1))
    ndcg = (dcg / idcg) if idcg > 0.0 else 0.0

    return {
        "precision": float(precision),
        "recall": float(recall),
        "f1": float(f1),
        "mrr": float(mrr),
        "ndcg": float(ndcg),
    }


def _normalize_pop_set(
    popularity_top_k: AbstractSet[int] | Sequence[int],
    k: int,
) -> set[int]:
    if isinstance(popularity_top_k, AbstractSet):
        return {int(mid) for mid in popularity_top_k}
    return {int(mid) for mid in list(popularity_top_k)[: max(0, int(k))]}


def compute_beyond_accuracy_metrics(
    recommendations_by_user: Mapping[int, Sequence[int]],
    relevant_by_user: Mapping[int, AbstractSet[int]],
    all_movie_ids: AbstractSet[int] | Sequence[int],
    movie_tfidf_vecs: Mapping[int, Mapping[str, float]],
    train_item_user_counts: Mapping[int, int],
    popularity_top_k: AbstractSet[int] | Sequence[int],
    k: int,
    *,
    n_train_users: int | None = None,
) -> dict[str, Any]:
    """Compute Coverage, ILD, Novelty, Serendipity, Long-Tail Share, and per-user breakdowns."""
    k_int = int(k)
    catalog_set = {int(mid) for mid in all_movie_ids}
    pop_set = _normalize_pop_set(popularity_top_k, k_int)

    max_item_count = max((int(c) for c in train_item_user_counts.values()), default=0)
    effective_n_users = max(1, int(n_train_users or 0), max_item_count)

    pos_counts = [int(c) for c in train_item_user_counts.values() if int(c) > 0]
    median_pos_count = float(np.median(pos_counts)) if pos_counts else 0.0

    union_recommended: set[int] = set()
    per_user_ild: dict[int, float] = {}
    per_user_novelty: dict[int, float] = {}
    per_user_serendipity: dict[int, float] = {}
    total_slots = 0
    long_tail_slots = 0

    for raw_uid, raw_recs in recommendations_by_user.items():
        uid = int(raw_uid)
        top_k = _dedupe_top_k(raw_recs, k_int)
        union_recommended.update(top_k)

        if len(top_k) >= 2:
            pair_dists = 0.0
            pair_count = 0
            for idx_a in range(len(top_k)):
                vec_a = movie_tfidf_vecs.get(top_k[idx_a], {})
                for idx_b in range(idx_a + 1, len(top_k)):
                    vec_b = movie_tfidf_vecs.get(top_k[idx_b], {})
                    pair_dists += 1.0 - tfidf_cosine_similarity(vec_a, vec_b)
                    pair_count += 1
            per_user_ild[uid] = pair_dists / float(pair_count)
        else:
            per_user_ild[uid] = 0.0

        if top_k:
            nov_sum = 0.0
            for mid in top_k:
                cnt = max(0, int(train_item_user_counts.get(mid, 0)))
                nov_sum += -math.log2((cnt + 1.0) / (effective_n_users + 1.0))
                total_slots += 1
                if cnt <= median_pos_count:
                    long_tail_slots += 1
            per_user_novelty[uid] = nov_sum / float(len(top_k))
        else:
            per_user_novelty[uid] = 0.0

        rel_set = {int(mid) for mid in relevant_by_user.get(uid, set())}
        if rel_set and k_int > 0:
            serend_hits = sum(
                1 for mid in top_k if mid not in pop_set and mid in rel_set
            )
            per_user_serendipity[uid] = serend_hits / float(k_int)

    catalog_coverage = (
        len(union_recommended & catalog_set) / float(len(catalog_set))
        if catalog_set
        else 0.0
    )
    ild_mean = (
        sum(per_user_ild.values()) / float(len(per_user_ild))
        if per_user_ild
        else 0.0
    )
    novelty_mean = (
        sum(per_user_novelty.values()) / float(len(per_user_novelty))
        if per_user_novelty
        else 0.0
    )
    serendipity_mean = (
        sum(per_user_serendipity.values()) / float(len(per_user_serendipity))
        if per_user_serendipity
        else 0.0
    )
    long_tail_share = (
        long_tail_slots / float(total_slots) if total_slots > 0 else 0.0
    )

    return {
        "catalog_coverage": float(catalog_coverage),
        "intra_list_diversity": float(ild_mean),
        "novelty": float(novelty_mean),
        "serendipity": float(serendipity_mean),
        "long_tail_share": float(long_tail_share),
        "per_user_ild": per_user_ild,
        "per_user_novelty": per_user_novelty,
        "per_user_serendipity": per_user_serendipity,
    }


def evaluate_predictions(
    preds_df: pd.DataFrame,
    recommendations_by_user: Mapping[int, Sequence[int]],
    all_movie_ids: AbstractSet[int] | Sequence[int],
    movie_tfidf_vecs: Mapping[int, Mapping[str, float]],
    train_item_user_counts: Mapping[int, int],
    popularity_top_k: Mapping[int, AbstractSet[int]] | Sequence[int] | AbstractSet[int],
    *,
    n_train_users: int | None = None,
    k_values: Sequence[int] = (5, 10, 20),
    relevance_threshold: float = 4.0,
) -> EvaluationResult:
    """Evaluate pointwise accuracy and multi-K ranking/beyond-accuracy metrics."""
    required = ("user_id", "movie_id", "rating", "predicted_rating")
    missing = [col for col in required if col not in preds_df.columns]
    if missing:
        raise ValueError(f"preds_df is missing required columns: {missing}")

    if preds_df.empty:
        accuracy = AccuracySummary(
            rmse=math.nan,
            mae=math.nan,
            nmae=math.nan,
            macro_rmse=math.nan,
            macro_mae=math.nan,
            macro_nmae=math.nan,
            per_user_rmse={},
            per_user_mae={},
            n_predictions=0,
            n_users=0,
        )
        relevant_by_user: dict[int, set[int]] = {}
    else:
        y_true = pd.to_numeric(preds_df["rating"], errors="raise").to_numpy(dtype=np.float64)
        y_pred = pd.to_numeric(preds_df["predicted_rating"], errors="raise").to_numpy(
            dtype=np.float64
        )
        micro = compute_accuracy_metrics(y_true, y_pred)

        per_user_rmse: dict[int, float] = {}
        per_user_mae: dict[int, float] = {}
        relevant_by_user = {}

        rating_range = RATING_MAX - RATING_MIN
        uids = pd.to_numeric(preds_df["user_id"], errors="raise").astype(np.int64)
        mids = pd.to_numeric(preds_df["movie_id"], errors="raise").astype(np.int64)

        work = pd.DataFrame(
            {
                "user_id": uids,
                "movie_id": mids,
                "rating": y_true,
                "predicted_rating": y_pred,
            }
        )
        for uid, group in work.groupby("user_id", sort=True):
            uid_int = int(uid)
            u_acc = compute_accuracy_metrics(
                group["rating"].to_numpy(dtype=np.float64),
                group["predicted_rating"].to_numpy(dtype=np.float64),
                rating_range=rating_range,
            )
            per_user_rmse[uid_int] = u_acc["rmse"]
            per_user_mae[uid_int] = u_acc["mae"]
            rel_mids = group.loc[group["rating"] >= float(relevance_threshold), "movie_id"]
            if not rel_mids.empty:
                relevant_by_user[uid_int] = {int(mid) for mid in rel_mids.tolist()}

        macro_rmse = float(np.mean(list(per_user_rmse.values()))) if per_user_rmse else math.nan
        macro_mae = float(np.mean(list(per_user_mae.values()))) if per_user_mae else math.nan
        macro_nmae = float(macro_mae / rating_range) if math.isfinite(macro_mae) else math.nan

        accuracy = AccuracySummary(
            rmse=micro["rmse"],
            mae=micro["mae"],
            nmae=micro["nmae"],
            macro_rmse=macro_rmse,
            macro_mae=macro_mae,
            macro_nmae=macro_nmae,
            per_user_rmse=per_user_rmse,
            per_user_mae=per_user_mae,
            n_predictions=int(len(work)),
            n_users=int(len(per_user_rmse)),
        )

    by_k: dict[int, RankingAndBeyondSummary] = {}
    for raw_k in k_values:
        k = int(raw_k)
        if isinstance(popularity_top_k, Mapping):
            pop_k: AbstractSet[int] | Sequence[int] = popularity_top_k.get(k, set())
        else:
            pop_k = popularity_top_k

        per_user_precision: dict[int, float] = {}
        per_user_recall: dict[int, float] = {}
        per_user_f1: dict[int, float] = {}
        per_user_mrr: dict[int, float] = {}
        per_user_ndcg: dict[int, float] = {}

        for raw_uid, rec_ids in recommendations_by_user.items():
            uid = int(raw_uid)
            rel_ids = relevant_by_user.get(uid)
            if not rel_ids:
                continue
            r_metrics = compute_ranking_metrics_for_user(rec_ids, rel_ids, k)
            per_user_precision[uid] = r_metrics["precision"]
            per_user_recall[uid] = r_metrics["recall"]
            per_user_f1[uid] = r_metrics["f1"]
            per_user_mrr[uid] = r_metrics["mrr"]
            per_user_ndcg[uid] = r_metrics["ndcg"]

        n_ranking_users = len(per_user_ndcg)
        if n_ranking_users > 0:
            p_mean = sum(per_user_precision.values()) / float(n_ranking_users)
            r_mean = sum(per_user_recall.values()) / float(n_ranking_users)
            f1_mean = sum(per_user_f1.values()) / float(n_ranking_users)
            mrr_mean = sum(per_user_mrr.values()) / float(n_ranking_users)
            ndcg_mean = sum(per_user_ndcg.values()) / float(n_ranking_users)
        else:
            p_mean = r_mean = f1_mean = mrr_mean = ndcg_mean = 0.0

        beyond = compute_beyond_accuracy_metrics(
            recommendations_by_user,
            relevant_by_user,
            all_movie_ids,
            movie_tfidf_vecs,
            train_item_user_counts,
            pop_k,
            k,
            n_train_users=n_train_users,
        )

        by_k[k] = RankingAndBeyondSummary(
            k=k,
            precision_at_k=float(p_mean),
            recall_at_k=float(r_mean),
            f1_at_k=float(f1_mean),
            mrr=float(mrr_mean),
            ndcg_at_k=float(ndcg_mean),
            catalog_coverage=beyond["catalog_coverage"],
            intra_list_diversity=beyond["intra_list_diversity"],
            novelty=beyond["novelty"],
            serendipity=beyond["serendipity"],
            long_tail_share=beyond["long_tail_share"],
            n_ranking_users=n_ranking_users,
            n_total_users=len(recommendations_by_user),
            per_user={
                "precision": per_user_precision,
                "recall": per_user_recall,
                "f1": per_user_f1,
                "mrr": per_user_mrr,
                "ndcg": per_user_ndcg,
                "ild": beyond["per_user_ild"],
                "novelty": beyond["per_user_novelty"],
                "serendipity": beyond["per_user_serendipity"],
            },
        )

    return EvaluationResult(
        accuracy=accuracy,
        by_k=by_k,
        relevance_threshold=float(relevance_threshold),
    )


__all__ = [
    "AccuracySummary",
    "EvaluationResult",
    "RankingAndBeyondSummary",
    "compute_accuracy_metrics",
    "compute_beyond_accuracy_metrics",
    "compute_ranking_metrics_for_user",
    "evaluate_predictions",
]

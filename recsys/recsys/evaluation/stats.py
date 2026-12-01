"""Statistical uncertainty (95% CI), paired significance tests, and JSONB-safe summaries (TDD §5.2)."""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

import numpy as np
from scipy import stats as scipy_stats


@dataclass(frozen=True)
class MeanCI95:
    """Sample mean, standard deviation, and 95% normal-approximation confidence interval."""

    mean: float
    std: float
    ci_low: float
    ci_high: float
    n: int


@dataclass(frozen=True)
class PairedTestResult:
    """Paired t-test and Wilcoxon signed-rank test aligned by user ID."""

    baseline: str
    metric: str
    n_paired_users: int
    model_mean: float
    baseline_mean: float
    mean_diff: float
    relative_change_pct: float | None
    t_statistic: float
    t_pvalue: float
    wilcoxon_statistic: float | None
    wilcoxon_pvalue: float


def sanitize_json_floats(obj: Any) -> Any:
    """Recursively convert NaN/Inf and NumPy scalars into PostgreSQL JSONB-safe Python primitives."""
    if obj is None:
        return None
    if isinstance(obj, (bool, np.bool_)):
        return bool(obj)
    if isinstance(obj, (int, np.integer)):
        return int(obj)
    if isinstance(obj, (float, np.floating)):
        val = float(obj)
        return val if math.isfinite(val) else None
    if isinstance(obj, Mapping):
        return {str(k): sanitize_json_floats(v) for k, v in obj.items()}
    if isinstance(obj, np.ndarray):
        return [sanitize_json_floats(v) for v in obj.tolist()]
    if isinstance(obj, (list, tuple)):
        return [sanitize_json_floats(v) for v in obj]
    return obj


def _snake_to_camel(key: str) -> str:
    parts = [p for p in str(key).split("_") if p]
    if not parts:
        return str(key)
    return parts[0] + "".join(p[:1].upper() + p[1:] for p in parts[1:])


def compute_mean_and_ci95(
    values: Sequence[float] | Mapping[int, float],
) -> MeanCI95:
    """Compute sample mean, ddof=1 std, and `mean +- 1.96 * std / sqrt(n)` 95% CI."""
    raw_iter = values.values() if isinstance(values, Mapping) else values
    finite = [float(v) for v in raw_iter if v is not None and math.isfinite(float(v))]
    n = len(finite)
    if n == 0:
        return MeanCI95(
            mean=math.nan,
            std=math.nan,
            ci_low=math.nan,
            ci_high=math.nan,
            n=0,
        )
    arr = np.asarray(finite, dtype=np.float64)
    mean = float(np.mean(arr))
    if n == 1:
        return MeanCI95(mean=mean, std=0.0, ci_low=mean, ci_high=mean, n=1)
    std = float(np.std(arr, ddof=1))
    half = 1.96 * std / math.sqrt(n)
    return MeanCI95(
        mean=mean,
        std=std,
        ci_low=float(mean - half),
        ci_high=float(mean + half),
        n=n,
    )


def paired_significance_test(
    model_per_user: Mapping[int, float],
    baseline_per_user: Mapping[int, float],
    *,
    metric_name: str,
    baseline_name: str = "baseline_bias",
    alternative: Literal["two-sided", "greater", "less"] = "two-sided",
) -> PairedTestResult:
    """Run paired t-test and Wilcoxon signed-rank test on finite values for common users."""
    common_users = sorted(set(model_per_user) & set(baseline_per_user))
    model_vals: list[float] = []
    base_vals: list[float] = []
    for uid in common_users:
        m_val = float(model_per_user[uid])
        b_val = float(baseline_per_user[uid])
        if math.isfinite(m_val) and math.isfinite(b_val):
            model_vals.append(m_val)
            base_vals.append(b_val)

    n = len(model_vals)
    if n == 0:
        return PairedTestResult(
            baseline=baseline_name,
            metric=metric_name,
            n_paired_users=0,
            model_mean=math.nan,
            baseline_mean=math.nan,
            mean_diff=math.nan,
            relative_change_pct=None,
            t_statistic=0.0,
            t_pvalue=1.0,
            wilcoxon_statistic=None,
            wilcoxon_pvalue=1.0,
        )

    m_arr = np.asarray(model_vals, dtype=np.float64)
    b_arr = np.asarray(base_vals, dtype=np.float64)
    diffs = m_arr - b_arr

    model_mean = float(np.mean(m_arr))
    baseline_mean = float(np.mean(b_arr))
    mean_diff = float(np.mean(diffs))
    rel_pct = (
        float((mean_diff / abs(baseline_mean)) * 100.0)
        if abs(baseline_mean) > 1e-12
        else None
    )

    if n < 2 or np.allclose(diffs, 0.0, atol=1e-12):
        return PairedTestResult(
            baseline=baseline_name,
            metric=metric_name,
            n_paired_users=n,
            model_mean=model_mean,
            baseline_mean=baseline_mean,
            mean_diff=mean_diff,
            relative_change_pct=rel_pct,
            t_statistic=0.0,
            t_pvalue=1.0,
            wilcoxon_statistic=None,
            wilcoxon_pvalue=1.0,
        )

    diff_std = float(np.std(diffs, ddof=1))
    if diff_std <= 1e-12:
        t_stat = math.copysign(1e12, mean_diff)
        if alternative == "two-sided":
            t_pval = 0.0
        elif alternative == "greater":
            t_pval = 0.0 if mean_diff > 0.0 else 1.0
        else:
            t_pval = 0.0 if mean_diff < 0.0 else 1.0
    else:
        t_res = scipy_stats.ttest_rel(m_arr, b_arr, alternative=alternative)
        t_stat = float(t_res.statistic)
        t_pval = float(t_res.pvalue)
        if not math.isfinite(t_stat):
            t_stat = 0.0
        if not math.isfinite(t_pval):
            t_pval = 1.0

    non_zero = diffs[np.abs(diffs) > 1e-12]
    w_stat: float | None = None
    w_pval = 1.0
    if len(non_zero) >= 1:
        try:
            w_res = scipy_stats.wilcoxon(non_zero, alternative=alternative)
            cand_stat = float(w_res.statistic)
            cand_pval = float(w_res.pvalue)
            if math.isfinite(cand_stat) and math.isfinite(cand_pval):
                w_stat = cand_stat
                w_pval = cand_pval
        except ValueError:
            w_stat = None
            w_pval = 1.0

    return PairedTestResult(
        baseline=baseline_name,
        metric=metric_name,
        n_paired_users=n,
        model_mean=model_mean,
        baseline_mean=baseline_mean,
        mean_diff=mean_diff,
        relative_change_pct=rel_pct,
        t_statistic=t_stat,
        t_pvalue=t_pval,
        wilcoxon_statistic=w_stat,
        wilcoxon_pvalue=w_pval,
    )


def summarize_with_ci_and_tests(
    per_user_scores: Mapping[str, Mapping[int, float]],
    baseline_per_user_scores: Mapping[str, Mapping[int, float]] | None = None,
    *,
    micro_scores: Mapping[str, float] | None = None,
    baseline_name: str = "baseline_bias",
    primary_test_metric: str = "ndcg_at_10",
    extra_fields: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Assemble JSONB-safe `experiment_metrics.extra_metrics` matching `backend_schema.md §4.2.D`."""
    macro_user: dict[str, Any] = {}
    ci95: dict[str, Any] = {}

    for metric_name, user_map in per_user_scores.items():
        camel = _snake_to_camel(metric_name)
        ci = compute_mean_and_ci95(user_map)
        macro_user[camel] = ci.mean
        ci95[camel] = [ci.ci_low, ci.ci_high]

    summary: dict[str, Any] = {
        "macroUser": macro_user,
        "confidenceInterval95": ci95,
    }

    if micro_scores is not None:
        summary["microGlobal"] = {
            _snake_to_camel(k): v for k, v in micro_scores.items()
        }

    if baseline_per_user_scores is not None:
        common_metrics = [
            m for m in per_user_scores if m in baseline_per_user_scores
        ]
        paired_all: dict[str, Any] = {}
        primary_result: PairedTestResult | None = None

        for metric_name in common_metrics:
            res = paired_significance_test(
                per_user_scores[metric_name],
                baseline_per_user_scores[metric_name],
                metric_name=metric_name,
                baseline_name=baseline_name,
            )
            payload = {
                "baseline": res.baseline,
                "testName": "paired_ttest",
                "metric": res.metric,
                "nPairedUsers": res.n_paired_users,
                "modelMean": res.model_mean,
                "baselineMean": res.baseline_mean,
                "meanDiff": res.mean_diff,
                "relativeChangePct": res.relative_change_pct,
                "tStatistic": res.t_statistic,
                "pValue": res.t_pvalue,
                "wilcoxonStatistic": res.wilcoxon_statistic,
                "wilcoxonPValue": res.wilcoxon_pvalue,
            }
            paired_all[_snake_to_camel(metric_name)] = payload
            if metric_name == primary_test_metric:
                primary_result = res

        if primary_result is not None:
            summary["pairedTestVsBaseline"] = paired_all[
                _snake_to_camel(primary_test_metric)
            ]
        elif common_metrics:
            summary["pairedTestVsBaseline"] = paired_all[
                _snake_to_camel(common_metrics[0])
            ]
        if paired_all:
            summary["pairedTestsAll"] = paired_all

    if extra_fields:
        for k, v in extra_fields.items():
            summary[str(k)] = v

    return sanitize_json_floats(summary)


__all__ = [
    "MeanCI95",
    "PairedTestResult",
    "compute_mean_and_ci95",
    "paired_significance_test",
    "sanitize_json_floats",
    "summarize_with_ci_and_tests",
]

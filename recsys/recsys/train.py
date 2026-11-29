"""CLI entrypoint for batch training Domain B models (`python -m recsys.train`)."""

from __future__ import annotations

import argparse
import logging
import time
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from recsys.cli import (
    CacheInvalidationResult,
    configure_cli_logging,
    notify_cache_invalidation,
    parse_models_arg,
)
from recsys.config import RecSysConfig, load_config
from recsys.db import (
    ArtifactWriter,
    DatasetBundle,
    db_connection,
    generate_version_tag,
    load_dataset_from_csv,
    load_dataset_from_db,
)
from recsys.models import (
    BaseRecommender,
    BaselineBiasRecommender,
    FunkSvdBiasRecommender,
    ItemKnnAdjustedCosineRecommender,
    TfidfContentRecommender,
    UserKnnPearsonRecommender,
    WeightedSlopeOneRecommender,
)

logger = logging.getLogger("recsys.train")

_BASELINE_CONSUMERS = frozenset({"baseline_bias", "user_knn", "item_knn", "slope_one"})


@dataclass(frozen=True)
class TrainModelSummary:
    """Timing and published version metadata for a single trained model."""

    model_type: str
    version_id: int | None
    version_tag: str | None
    fit_ms: int
    write_ms: int
    total_ms: int


@dataclass(frozen=True)
class TrainRunReport:
    """End-to-end summary returned by `train_and_publish_models`."""

    models: tuple[TrainModelSummary, ...]
    dataset_snapshot: dict[str, Any]
    total_duration_ms: int
    dry_run: bool
    invalidation: CacheInvalidationResult | None = None


def _fit_single_model(
    model_type: str,
    bundle: DatasetBundle,
    *,
    cfg: RecSysConfig,
    effective_seed: int,
    shared_baseline: BaselineBiasRecommender | None,
) -> BaseRecommender:
    if model_type == "user_knn":
        return UserKnnPearsonRecommender.from_config(cfg.user_knn).fit(
            bundle.ratings_df,
            bundle.movies_df,
            baseline=shared_baseline,
        )
    if model_type == "item_knn":
        return ItemKnnAdjustedCosineRecommender.from_config(cfg.item_knn).fit(
            bundle.ratings_df,
            bundle.movies_df,
            baseline=shared_baseline,
        )
    if model_type == "funk_svd":
        return FunkSvdBiasRecommender.from_config(
            cfg.funk_svd,
            seed=effective_seed,
        ).fit(bundle.ratings_df, bundle.movies_df)
    if model_type == "slope_one":
        return WeightedSlopeOneRecommender.from_config(cfg.slope_one).fit(
            bundle.ratings_df,
            bundle.movies_df,
            baseline=shared_baseline,
        )
    if model_type == "tfidf_cb":
        return TfidfContentRecommender.from_config(cfg.tfidf_cb).fit(
            bundle.ratings_df,
            bundle.movies_df,
            watch_history_df=bundle.watch_history_df,
            watchlist_df=bundle.watchlist_df,
            users_df=bundle.users_df,
        )
    raise ValueError(f"Unsupported model_type: {model_type!r}")


def train_and_publish_models(
    bundle: DatasetBundle,
    *,
    cfg: RecSysConfig,
    model_types: Sequence[str] | str,
    seed: int | None = None,
    conn: Any | None = None,
    writer: ArtifactWriter | None = None,
) -> TrainRunReport:
    """Fit selected models and optionally publish them to Domain B via Blue-Green swap."""
    run_start = time.perf_counter()
    selected = parse_models_arg(model_types)
    effective_seed = cfg.seed if seed is None else int(seed)
    snapshot = bundle.snapshot_metadata(seed=effective_seed)
    active_writer = writer if writer is not None else ArtifactWriter()
    dry_run = conn is None

    shared_baseline: BaselineBiasRecommender | None = None
    shared_baseline_fit_ms = 0
    if any(mt in _BASELINE_CONSUMERS for mt in selected):
        t_base = time.perf_counter()
        shared_baseline = BaselineBiasRecommender.from_config(cfg.baseline_bias).fit(
            bundle.ratings_df,
            bundle.movies_df,
        )
        shared_baseline_fit_ms = int(round((time.perf_counter() - t_base) * 1000))

    summaries: list[TrainModelSummary] = []
    for mt in selected:
        if mt == "baseline_bias":
            assert shared_baseline is not None
            model: BaseRecommender = shared_baseline
            fit_ms = shared_baseline_fit_ms
        else:
            t_fit = time.perf_counter()
            model = _fit_single_model(
                mt,
                bundle,
                cfg=cfg,
                effective_seed=effective_seed,
                shared_baseline=shared_baseline,
            )
            fit_ms = int(round((time.perf_counter() - t_fit) * 1000))

        version_id: int | None = None
        version_tag: str | None = None
        write_ms = 0
        if conn is not None:
            version_tag = generate_version_tag(mt)
            t_write = time.perf_counter()
            version_id = active_writer.publish_model(
                conn,
                model,
                dataset_snapshot=snapshot,
                duration_ms=fit_ms,
                bayesian_m=cfg.baseline_bias.bayesian_m,
                version_tag=version_tag,
            )
            write_ms = int(round((time.perf_counter() - t_write) * 1000))

        summaries.append(
            TrainModelSummary(
                model_type=mt,
                version_id=version_id,
                version_tag=version_tag,
                fit_ms=fit_ms,
                write_ms=write_ms,
                total_ms=fit_ms + write_ms,
            )
        )

    total_duration_ms = int(round((time.perf_counter() - run_start) * 1000))
    return TrainRunReport(
        models=tuple(summaries),
        dataset_snapshot=snapshot,
        total_duration_ms=total_duration_ms,
        dry_run=dry_run,
        invalidation=None,
    )


def build_train_parser() -> argparse.ArgumentParser:
    """Create the argument parser for `python -m recsys.train`."""
    parser = argparse.ArgumentParser(
        prog="python -m recsys.train",
        description="Batch train Space-X VOD recommender models and publish Domain B artifacts.",
    )
    parser.add_argument(
        "--models",
        default="all",
        help="Comma-separated model names or 'all' (default: all).",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=None,
        help="Random seed override (default: config.seed = 42).",
    )
    parser.add_argument(
        "--database-url",
        default=None,
        help="PostgreSQL connection URL override.",
    )
    parser.add_argument(
        "--offline-csv",
        action="store_true",
        help="Dry-run training from MovieLens CSV files without opening PostgreSQL.",
    )
    parser.add_argument(
        "--csv-dir",
        type=Path,
        default=None,
        help="Directory containing movies.csv / ratings.csv for --offline-csv.",
    )
    parser.add_argument(
        "--invalidate-url",
        default=None,
        help="Express cache invalidation webhook URL override.",
    )
    parser.add_argument(
        "--skip-invalidate",
        action="store_true",
        help="Skip calling POST /api/internal/cache/invalidate after DB publish.",
    )
    parser.add_argument(
        "--verbose",
        action="store_true",
        help="Enable verbose debug logging.",
    )
    return parser


def _format_summary_table(report: TrainRunReport) -> str:
    lines = [
        f"Training summary (dry_run={report.dry_run}, "
        f"users={report.dataset_snapshot.get('userCount', 0)}, "
        f"movies={report.dataset_snapshot.get('movieCount', 0)}, "
        f"ratings={report.dataset_snapshot.get('ratingCount', 0)}, "
        f"seed={report.dataset_snapshot.get('seed')})",
        f"{'model_type':<16} {'version_id':>10} {'fit_ms':>10} {'write_ms':>10} {'total_ms':>10}",
        "-" * 60,
    ]
    for item in report.models:
        vid_text = str(item.version_id) if item.version_id is not None else "-"
        lines.append(
            f"{item.model_type:<16} {vid_text:>10} {item.fit_ms:>10} {item.write_ms:>10} {item.total_ms:>10}"
        )
    lines.append("-" * 60)
    lines.append(f"Total elapsed: {report.total_duration_ms} ms ({report.total_duration_ms / 1000.0:.2f}s)")
    if report.invalidation is not None:
        lines.append(
            f"Cache invalidation: ok={report.invalidation.ok} "
            f"status={report.invalidation.status_code} ({report.invalidation.message})"
        )
    return "\n".join(lines)


def main(argv: Sequence[str] | None = None) -> int:
    """Run batch model training CLI and return process exit code."""
    parser = build_train_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)
    configure_cli_logging(verbose=bool(args.verbose))

    cfg = load_config()
    selected_models = parse_models_arg(args.models)
    effective_seed = cfg.seed if args.seed is None else int(args.seed)

    if args.offline_csv:
        csv_dir = args.csv_dir or cfg.default_csv_dir
        bundle = load_dataset_from_csv(csv_dir)
        report = train_and_publish_models(
            bundle,
            cfg=cfg,
            model_types=selected_models,
            seed=effective_seed,
            conn=None,
        )
    else:
        db_url = args.database_url or cfg.database_url
        with db_connection(db_url) as conn:
            bundle = load_dataset_from_db(conn, exclude_synthetic=True)
            report = train_and_publish_models(
                bundle,
                cfg=cfg,
                model_types=selected_models,
                seed=effective_seed,
                conn=conn,
            )

        invalidation: CacheInvalidationResult | None = None
        if not args.skip_invalidate:
            invalidate_url = args.invalidate_url or cfg.cache_invalidate_url
            invalidation = notify_cache_invalidation(
                invalidate_url,
                internal_api_token=cfg.internal_api_token,
            )
        report = TrainRunReport(
            models=report.models,
            dataset_snapshot=report.dataset_snapshot,
            total_duration_ms=report.total_duration_ms,
            dry_run=report.dry_run,
            invalidation=invalidation,
        )

    print(_format_summary_table(report))
    return 0


__all__ = [
    "TrainModelSummary",
    "TrainRunReport",
    "build_train_parser",
    "main",
    "train_and_publish_models",
]


if __name__ == "__main__":
    raise SystemExit(main())

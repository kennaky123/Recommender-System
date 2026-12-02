"""CLI entrypoint for offline evaluation, persona simulation, and interleaving analysis (`python -m recsys.eval`)."""

from __future__ import annotations

import argparse
import importlib
import math
import sys
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import pandas as pd
from tabulate import tabulate

from recsys.cli import configure_cli_logging
from recsys.config import load_config
from recsys.db import (
    db_connection,
    load_dataset_from_csv,
    load_dataset_from_db,
)
from recsys.evaluation.runner import (
    DEFAULT_EVAL_ALGORITHMS,
    run_offline_evaluation,
)


def parse_algorithms_arg(raw: str | Sequence[str]) -> tuple[str, ...]:
    """Parse comma-separated algorithm names or `'all'` into canonical `DEFAULT_EVAL_ALGORITHMS` order."""
    raw_items = [raw] if isinstance(raw, str) else list(raw)
    tokens: list[str] = []
    for item in raw_items:
        for part in str(item).split(","):
            cleaned = part.strip().lower()
            if cleaned:
                tokens.append(cleaned)

    if not tokens:
        raise ValueError("At least one algorithm must be specified.")

    unknown = [
        tok for tok in tokens if tok != "all" and tok not in DEFAULT_EVAL_ALGORITHMS
    ]
    if unknown:
        raise ValueError(
            f"Unknown algorithm(s): {', '.join(unknown)}. "
            f"Valid options: all, {', '.join(DEFAULT_EVAL_ALGORITHMS)}."
        )

    if "all" in tokens:
        return DEFAULT_EVAL_ALGORITHMS

    selected_set = set(tokens)
    return tuple(algo for algo in DEFAULT_EVAL_ALGORITHMS if algo in selected_set)


def build_eval_parser() -> argparse.ArgumentParser:
    """Create argument parser for `python -m recsys.eval`."""
    parser = argparse.ArgumentParser(
        prog="python -m recsys.eval",
        description="Run Space-X VOD RecSys offline evaluation, persona simulation, or interleaving analysis.",
    )
    parser.add_argument(
        "--mode",
        choices=("offline", "persona", "interleaving"),
        default="offline",
        help="Evaluation mode to execute (default: offline).",
    )
    parser.add_argument(
        "--protocol",
        choices=("temporal_global_split", "temporal_expanding_5fold"),
        default="temporal_global_split",
        help="Offline temporal split protocol (default: temporal_global_split).",
    )
    parser.add_argument(
        "--algorithms",
        default="all",
        help="Comma-separated algorithm names or 'all' (default: all).",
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
        help="Load MovieLens CSV files directly without opening PostgreSQL.",
    )
    parser.add_argument(
        "--csv-dir",
        type=Path,
        default=None,
        help="Directory containing movies.csv / ratings.csv for --offline-csv.",
    )
    parser.add_argument(
        "--no-db",
        action="store_true",
        help="Skip Domain D PostgreSQL persistence even when reading dataset from DB.",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=None,
        help="Directory for generated CSV, Markdown, and PNG reports (default: recsys/reports).",
    )
    parser.add_argument(
        "--run-name",
        default=None,
        help="Custom run name recorded in Domain D and report filenames.",
    )
    parser.add_argument(
        "--prefix-charts",
        action="store_true",
        help="Prefix output PNG chart filenames with the run name.",
    )
    parser.add_argument(
        "--verbose",
        action="store_true",
        help="Enable verbose debug logging.",
    )
    return parser


def _format_console_summary(summary_df: pd.DataFrame) -> str:
    if summary_df.empty:
        return "(no summary metrics)"

    preferred_cols = [
        col
        for col in (
            "algorithm_name",
            "rmse",
            "mae",
            "ndcg_at_10",
            "recall_at_10",
            "intra_list_diversity",
            "catalog_coverage",
            "avg_latency_ms",
            "ndcg_p_value",
        )
        if col in summary_df.columns
    ]
    view = summary_df[preferred_cols].copy() if preferred_cols else summary_df.copy()
    for col in view.columns:
        if pd.api.types.is_numeric_dtype(view[col]):
            view[col] = view[col].map(
                lambda v: (
                    f"{float(v):.4f}"
                    if v is not None and math.isfinite(float(v))
                    else "-"
                )
            )
    return tabulate(view, headers="keys", tablefmt="github", disable_numparse=True, showindex=False)


def main(argv: Sequence[str] | None = None) -> int:
    """Run evaluation CLI and return process exit code."""
    parser = build_eval_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)
    configure_cli_logging(verbose=bool(args.verbose))

    if args.mode == "persona":
        try:
            persona_mod = importlib.import_module("recsys.simulation.personas")
        except (ModuleNotFoundError, ImportError) as exc:
            print(
                f"Persona simulation mode (--mode persona) is not installed yet (pending Task 15): {exc}",
                file=sys.stderr,
            )
            return 2
        runner_fn: Any = getattr(persona_mod, "run_persona_cli", None) or getattr(
            persona_mod, "main", None
        )
        if callable(runner_fn):
            return int(runner_fn([]))
        print(
            "Persona simulation module is missing an entrypoint (pending Task 15).",
            file=sys.stderr,
        )
        return 2

    if args.mode == "interleaving":
        try:
            interleave_mod = importlib.import_module("recsys.evaluation.interleaving_analyzer")
        except (ModuleNotFoundError, ImportError) as exc:
            print(
                f"Interleaving analysis mode (--mode interleaving) is not installed yet (pending Task 15): {exc}",
                file=sys.stderr,
            )
            return 2
        runner_fn = getattr(interleave_mod, "run_interleaving_cli", None) or getattr(
            interleave_mod, "main", None
        )
        if callable(runner_fn):
            return int(runner_fn([]))
        print(
            "Interleaving analyzer module is missing an entrypoint (pending Task 15).",
            file=sys.stderr,
        )
        return 2

    cfg = load_config()
    selected_algorithms = parse_algorithms_arg(args.algorithms)
    effective_seed = cfg.seed if args.seed is None else int(args.seed)
    output_dir = args.output_dir if args.output_dir is not None else cfg.reports_dir

    if args.offline_csv:
        csv_dir = args.csv_dir if args.csv_dir is not None else cfg.default_csv_dir
        bundle = load_dataset_from_csv(csv_dir)
        result = run_offline_evaluation(
            bundle,
            protocol=args.protocol,
            cfg=cfg,
            conn=None,
            output_dir=output_dir,
            algorithms=selected_algorithms,
            seed=effective_seed,
            run_name=args.run_name,
            export_reports=True,
            prefix_charts=bool(args.prefix_charts),
        )
    else:
        db_url = args.database_url or cfg.database_url
        with db_connection(db_url) as read_conn:
            bundle = load_dataset_from_db(read_conn, exclude_synthetic=True)
        if args.no_db:
            result = run_offline_evaluation(
                bundle,
                protocol=args.protocol,
                cfg=cfg,
                conn=None,
                output_dir=output_dir,
                algorithms=selected_algorithms,
                seed=effective_seed,
                run_name=args.run_name,
                export_reports=True,
                prefix_charts=bool(args.prefix_charts),
            )
        else:
            with db_connection(db_url) as write_conn:
                result = run_offline_evaluation(
                    bundle,
                    protocol=args.protocol,
                    cfg=cfg,
                    conn=write_conn,
                    output_dir=output_dir,
                    algorithms=selected_algorithms,
                    seed=effective_seed,
                    run_name=args.run_name,
                    export_reports=True,
                    prefix_charts=bool(args.prefix_charts),
                )

    print(
        f"Offline Evaluation Complete: protocol={result['protocol']} "
        f"seed={result['seed']} cohort_source={result['cohort_source']} "
        f"run_id={result['run_id'] or 'offline'}"
    )
    print(_format_console_summary(result["summary_df"]))
    print("Generated artifacts:")
    for key, path in result["report_paths"].items():
        print(f"  - {key}: {path}")
    return 0


__all__ = [
    "build_eval_parser",
    "main",
    "parse_algorithms_arg",
]


if __name__ == "__main__":
    raise SystemExit(main())

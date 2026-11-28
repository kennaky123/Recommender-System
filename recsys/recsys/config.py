"""Configuration and TDD-pinned hyperparameters for the offline RecSys plane."""

from __future__ import annotations

import os
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from dotenv import dotenv_values
from pydantic import BaseModel, ConfigDict, Field

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_DATABASE_URL = "postgresql://spacex:spacex_secret@localhost:5433/spacex_vod"
DEFAULT_INTERNAL_API_TOKEN = "spacex_internal_dev_token"


class BaselineBiasConfig(BaseModel):
    """Hyperparameters for Baseline Bias and Bayesian weighted prior (TDD §3.1)."""

    model_config = ConfigDict(frozen=True)

    lambda_item: float = Field(default=10.0, ge=0.0)
    lambda_user: float = Field(default=5.0, ge=0.0)
    n_iters: int = Field(default=5, ge=1)
    bayesian_m: float = Field(default=10.0, ge=0.0)


class UserKnnConfig(BaseModel):
    """Hyperparameters for User-based Pearson kNN CF (TDD §3.2)."""

    model_config = ConfigDict(frozen=True)

    beta_u: float = Field(default=15.0, ge=0.0)
    rho: float = Field(default=2.5, ge=0.0)
    min_co_ratings: int = Field(default=3, ge=1)
    top_k: int = Field(default=50, ge=1)


class ItemKnnConfig(BaseModel):
    """Hyperparameters for Item-based Adjusted Cosine kNN CF (TDD §3.3)."""

    model_config = ConfigDict(frozen=True)

    beta_i: float = Field(default=10.0, ge=0.0)
    min_co_ratings: int = Field(default=3, ge=1)
    top_k: int = Field(default=50, ge=1)


class FunkSvdConfig(BaseModel):
    """Hyperparameters for Funk SVD with Bias via SGD (TDD §3.4)."""

    model_config = ConfigDict(frozen=True)

    k: int = Field(default=32, ge=1)
    lr: float = Field(default=0.005, gt=0.0)
    reg: float = Field(default=0.02, ge=0.0)
    epochs: int = Field(default=30, ge=1)
    patience: int = Field(default=3, ge=1)
    val_ratio: float = Field(default=0.10, ge=0.0, lt=1.0)
    init_std: float = Field(default=0.05, gt=0.0)


class SlopeOneConfig(BaseModel):
    """Hyperparameters for Weighted Slope One CF (TDD §3.5)."""

    model_config = ConfigDict(frozen=True)

    min_co_ratings: int = Field(default=2, ge=1)
    top_k: int = Field(default=50, ge=1)


class TfidfConfig(BaseModel):
    """Hyperparameters for Content-Based TF-IDF (TDD §3.6)."""

    model_config = ConfigDict(frozen=True)

    top_terms: int = Field(default=40, ge=1)
    genre_weight: float = Field(default=2.5, ge=0.0)
    tag_weight: float = Field(default=2.0, ge=0.0)
    title_weight: float = Field(default=2.0, ge=0.0)
    synopsis_weight: float = Field(default=1.0, ge=0.0)
    watch_history_weight: float = Field(default=1.2, ge=0.0)
    watchlist_weight: float = Field(default=1.0, ge=0.0)
    onboarding_weight: float = Field(default=1.5, ge=0.0)
    onboarding_max_ratings: int = Field(default=5, ge=1)


class HybridConfig(BaseModel):
    """Hyperparameters for Switching/Weighted/Borda Hybrid & MMR (TDD §3.7-§3.8)."""

    model_config = ConfigDict(frozen=True)

    cold_start_threshold: int = Field(default=8, ge=1)
    cold_weights: dict[str, float] = Field(
        default_factory=lambda: {"tfidf": 0.65, "bayesian": 0.25, "context": 0.10}
    )
    warm_weights: dict[str, float] = Field(
        default_factory=lambda: {
            "funk_svd": 0.35,
            "item_knn": 0.25,
            "user_knn": 0.15,
            "tfidf": 0.15,
            "context": 0.10,
        }
    )
    mmr_lambda_rel: float = Field(default=0.75, ge=0.0, le=1.0)
    borda_m: int = Field(default=50, ge=1)


class EvalConfig(BaseModel):
    """Hyperparameters for Temporal Evaluation Protocol (TDD §5.1-§5.2)."""

    model_config = ConfigDict(frozen=True)

    test_ratio: float = Field(default=0.20, gt=0.0, lt=1.0)
    n_folds: int = Field(default=5, ge=2)
    min_train_ratings: int = Field(default=5, ge=1)
    relevance_threshold: float = Field(default=4.0, ge=0.5, le=5.0)
    k_values: tuple[int, ...] = (5, 10, 20)


class RecSysConfig(BaseModel):
    """Top-level immutable configuration for offline training, eval, and parity checks."""

    model_config = ConfigDict(frozen=True)

    database_url: str = DEFAULT_DATABASE_URL
    internal_api_token: str = DEFAULT_INTERNAL_API_TOKEN
    cache_invalidate_url: str = "http://localhost:5050/api/internal/cache/invalidate"
    seed: int = Field(default=42, ge=0)
    default_csv_dir: Path = REPO_ROOT / "server" / "data" / "ml-latest-small"
    reports_dir: Path = REPO_ROOT / "recsys" / "reports"

    baseline_bias: BaselineBiasConfig = Field(default_factory=BaselineBiasConfig)
    user_knn: UserKnnConfig = Field(default_factory=UserKnnConfig)
    item_knn: ItemKnnConfig = Field(default_factory=ItemKnnConfig)
    funk_svd: FunkSvdConfig = Field(default_factory=FunkSvdConfig)
    slope_one: SlopeOneConfig = Field(default_factory=SlopeOneConfig)
    tfidf_cb: TfidfConfig = Field(default_factory=TfidfConfig)
    hybrid: HybridConfig = Field(default_factory=HybridConfig)
    evaluation: EvalConfig = Field(default_factory=EvalConfig)

    def get_model_hyperparams(self, model_type: str) -> dict[str, Any]:
        """Return serialized hyperparameters dict for a registered model_type."""
        mapping: dict[str, BaseModel] = {
            "baseline_bias": self.baseline_bias,
            "user_knn": self.user_knn,
            "item_knn": self.item_knn,
            "funk_svd": self.funk_svd,
            "slope_one": self.slope_one,
            "tfidf_cb": self.tfidf_cb,
        }
        if model_type not in mapping:
            raise KeyError(f"Unknown model_type: {model_type!r}")
        return mapping[model_type].model_dump()


def load_config(
    env: Mapping[str, str] | None = None,
    *,
    load_dotenv_files: bool = True,
) -> RecSysConfig:
    """Build RecSysConfig from an explicit env mapping or dotenv + process environment."""
    if env is not None:
        source: dict[str, str] = dict(env)
    else:
        source = {}
        if load_dotenv_files:
            for dotenv_path in (REPO_ROOT / "server" / ".env", REPO_ROOT / ".env"):
                if dotenv_path.is_file():
                    for key, value in dotenv_values(dotenv_path).items():
                        if value is not None:
                            source[key] = value
        source.update(os.environ)

    database_url = source.get("DATABASE_URL", "").strip() or DEFAULT_DATABASE_URL
    # Preserve explicit empty INTERNAL_API_TOKEN="" as disabled (matches server config).
    internal_api_token = (
        source["INTERNAL_API_TOKEN"].strip()
        if "INTERNAL_API_TOKEN" in source
        else DEFAULT_INTERNAL_API_TOKEN
    )
    port = source.get("PORT", "").strip() or "5050"
    cache_invalidate_url = (
        source.get("RECSYS_INVALIDATE_URL", "").strip()
        or f"http://localhost:{port}/api/internal/cache/invalidate"
    )
    seed_raw = source.get("RECSYS_SEED", "").strip()
    seed = int(seed_raw) if seed_raw else 42
    csv_dir_raw = source.get("RECSYS_CSV_DIR", "").strip()
    default_csv_dir = (
        Path(csv_dir_raw)
        if csv_dir_raw
        else REPO_ROOT / "server" / "data" / "ml-latest-small"
    )
    reports_dir_raw = source.get("RECSYS_REPORTS_DIR", "").strip()
    reports_dir = (
        Path(reports_dir_raw)
        if reports_dir_raw
        else REPO_ROOT / "recsys" / "reports"
    )

    return RecSysConfig(
        database_url=database_url,
        internal_api_token=internal_api_token,
        cache_invalidate_url=cache_invalidate_url,
        seed=seed,
        default_csv_dir=default_csv_dir,
        reports_dir=reports_dir,
    )


__all__ = [
    "BaselineBiasConfig",
    "DEFAULT_DATABASE_URL",
    "DEFAULT_INTERNAL_API_TOKEN",
    "EvalConfig",
    "FunkSvdConfig",
    "HybridConfig",
    "ItemKnnConfig",
    "REPO_ROOT",
    "RecSysConfig",
    "SlopeOneConfig",
    "TfidfConfig",
    "UserKnnConfig",
    "load_config",
]

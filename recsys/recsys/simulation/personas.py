"""5 isolated Synthetic Personas and behavioral assertion harness (TDD §5.3, FR-09)."""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from tabulate import tabulate

from recsys.config import RecSysConfig, load_config
from recsys.db.loader import DatasetBundle, filter_real_records, load_dataset_from_db
from recsys.evaluation.runner import (
    MetricRecord,
    create_experiment_run,
    fail_experiment_run,
    finalize_experiment_run,
    get_git_commit_short,
    insert_experiment_metrics,
)
from recsys.evaluation.stats import sanitize_json_floats
from recsys.models import (
    BaselineBiasRecommender,
    FunkSvdBiasRecommender,
    ItemKnnAdjustedCosineRecommender,
    SwitchingHybridRecommender,
    TfidfContentRecommender,
    UserKnnPearsonRecommender,
)

PERSONA_KEYS: tuple[str, ...] = (
    "scifi_purist",
    "short_commuter",
    "classic_drama_critic",
    "family_comedy",
    "cold_start_newcomer",
)


@dataclass(frozen=True)
class PersonaSpec:
    """Declarative specification for one isolated synthetic test persona."""

    key: str
    display_name: str
    email: str
    preferred_genres: tuple[str, ...]
    preferred_moods: tuple[str, ...]
    time_bucket: str
    device: str
    mood: str
    top_k: int


@dataclass(frozen=True)
class PersonaAssertionResult:
    """Outcome and telemetry summary for a single persona evaluation."""

    persona_key: str
    user_id: int
    passed: bool
    tier: str
    top_k: int
    top_movie_ids: tuple[int, ...]
    user_bias: float
    mean_predicted_score: float
    metrics: dict[str, Any]
    checks: list[dict[str, Any]]


@dataclass(frozen=True)
class PersonaSuiteReport:
    """Aggregate report across all 5 synthetic personas."""

    run_id: str | None
    seed: int
    all_passed: bool
    results: tuple[PersonaAssertionResult, ...]
    report_path: Path | None = None


DEFAULT_PERSONA_SPECS: tuple[PersonaSpec, ...] = (
    PersonaSpec(
        key="scifi_purist",
        display_name="Persona: Sci-Fi Purist",
        email="persona.scifi_purist@synthetic.spacex.vod",
        preferred_genres=("Sci-Fi",),
        preferred_moods=("mind-bending",),
        time_bucket="evening",
        device="CABIN DISPLAY 8K",
        mood="mind-bending",
        top_k=10,
    ),
    PersonaSpec(
        key="short_commuter",
        display_name="Persona: Short Commuter",
        email="persona.short_commuter@synthetic.spacex.vod",
        preferred_genres=("Action", "Thriller"),
        preferred_moods=("intense",),
        time_bucket="late_night",
        device="CREW TABLET",
        mood="all",
        top_k=10,
    ),
    PersonaSpec(
        key="classic_drama_critic",
        display_name="Persona: Classic Drama Critic",
        email="persona.classic_drama_critic@synthetic.spacex.vod",
        preferred_genres=("Drama",),
        preferred_moods=("dramatic",),
        time_bucket="evening",
        device="CABIN DISPLAY 8K",
        mood="dramatic",
        top_k=10,
    ),
    PersonaSpec(
        key="family_comedy",
        display_name="Persona: Family Comedy",
        email="persona.family_comedy@synthetic.spacex.vod",
        preferred_genres=("Animation", "Comedy", "Family"),
        preferred_moods=("fun",),
        time_bucket="afternoon",
        device="CABIN DISPLAY 8K",
        mood="fun",
        top_k=10,
    ),
    PersonaSpec(
        key="cold_start_newcomer",
        display_name="Persona: Cold-Start Newcomer",
        email="persona.cold_start_newcomer@synthetic.spacex.vod",
        preferred_genres=("Action", "Thriller"),
        preferred_moods=("intense",),
        time_bucket="evening",
        device="CABIN DISPLAY 8K",
        mood="all",
        top_k=8,
    ),
)

_UPSERT_SYNTHETIC_USER_SQL = """
INSERT INTO users (
  name, email, role, onboarding_completed,
  preferred_genres, preferred_moods, is_synthetic
)
VALUES (%s, %s, 'user', TRUE, %s, %s, TRUE)
ON CONFLICT (email) WHERE email IS NOT NULL DO UPDATE
SET name = EXCLUDED.name,
    onboarding_completed = TRUE,
    preferred_genres = EXCLUDED.preferred_genres,
    preferred_moods = EXCLUDED.preferred_moods,
    is_synthetic = TRUE
RETURNING id
""".strip()

_DELETE_PERSONA_RATINGS_SQL = """
DELETE FROM ratings
WHERE user_id = %s
  AND source = 'persona_sim'
""".strip()

_INSERT_PERSONA_RATING_SQL = """
INSERT INTO ratings (user_id, movie_id, rating, rated_at, source)
VALUES (%s, %s, %s, NOW(), 'persona_sim')
ON CONFLICT (user_id, movie_id) DO UPDATE
SET rating = EXCLUDED.rating,
    rated_at = NOW(),
    source = 'persona_sim'
""".strip()


def _norm_tokens(raw: Any) -> set[str]:
    if raw is None:
        return set()
    if isinstance(raw, str):
        cleaned = raw.strip().lower()
        return {cleaned} if cleaned else set()
    if isinstance(raw, Iterable) and not isinstance(raw, (bytes, bytearray, dict)):
        out: set[str] = set()
        for item in raw:
            if item is None:
                continue
            text = str(item).strip().lower()
            if text:
                out.add(text)
        return out
    return set()


def _safe_int(val: Any, default: int) -> int:
    if val is None or val is pd.NA:
        return default
    try:
        f = float(val)
    except (TypeError, ValueError):
        return default
    if not np.isfinite(f):
        return default
    return int(round(f))


def compute_context_score(
    movie_meta: Mapping[str, Any],
    *,
    time_bucket: str,
    device: str,
    mood: str = "all",
) -> float:
    """Compute passive context score matching `ContextAwareStrategy.ts` and `tdd.md §3.9`."""
    score = 0.5
    runtime = _safe_int(movie_meta.get("runtime_minutes"), 110)
    resolution = str(movie_meta.get("resolution") or "").strip().upper()
    moods = _norm_tokens(movie_meta.get("moods"))

    prefer_compact = time_bucket == "late_night" or device == "CREW TABLET"
    if prefer_compact:
        if runtime <= 115:
            score += 0.08
        elif runtime > 150:
            score -= 0.05

    if device == "CABIN DISPLAY 8K" and (resolution == "8K" or "epic" in moods):
        score += 0.06

    active_mood = str(mood or "all").strip().lower()
    if active_mood != "all" and active_mood in moods:
        score += 0.12

    return float(max(0.0, min(1.0, score)))


def _movie_catalog_records(
    movies_df: pd.DataFrame,
    real_ratings_df: pd.DataFrame,
) -> list[dict[str, Any]]:
    counts: dict[int, int] = {}
    if not real_ratings_df.empty and "movie_id" in real_ratings_df.columns:
        vc = real_ratings_df["movie_id"].astype(int).value_counts()
        counts = {int(mid): int(cnt) for mid, cnt in vc.items()}

    records: list[dict[str, Any]] = []
    for row in movies_df.to_dict(orient="records"):
        mid = int(row["id"])
        genres = _norm_tokens(row.get("genres"))
        moods = _norm_tokens(row.get("moods"))
        runtime = _safe_int(row.get("runtime_minutes"), 110)
        year = _safe_int(row.get("release_year"), 2000)
        age_rating = str(row.get("age_rating") or "15").strip().lower()
        resolution = str(row.get("resolution") or "4K").strip().upper()
        records.append(
            {
                "id": mid,
                "genres": genres,
                "moods": moods,
                "runtime_minutes": runtime,
                "release_year": year,
                "age_rating": age_rating,
                "resolution": resolution,
                "rating_count": max(counts.get(mid, 0), _safe_int(row.get("rating_count"), 0)),
            }
        )
    records.sort(key=lambda r: (-r["rating_count"], r["id"]))
    return records


def build_persona_seed_ratings(
    persona: PersonaSpec,
    movies_df: pd.DataFrame,
    real_ratings_df: pd.DataFrame,
    *,
    seed: int = 42,
) -> list[tuple[int, float]]:
    """Deterministically build seed ratings for a persona prioritizing well-rated catalog films."""
    _ = seed  # Selection order is deterministic via (-rating_count, id)
    catalog = _movie_catalog_records(movies_df, real_ratings_df)

    if persona.key == "cold_start_newcomer":
        return []

    if persona.key == "scifi_purist":
        pos_pool = sorted(
            [
                r
                for r in catalog
                if ("sci-fi" in r["genres"] or "mind-bending" in r["moods"])
                and "comedy" not in r["genres"]
                and "romance" not in r["genres"]
            ],
            key=lambda r: (
                "sci-fi" not in r["genres"],
                "adventure" in r["genres"],
                "horror" in r["genres"],
                -r["rating_count"],
                r["id"],
            ),
        )
        neg_pool = sorted(
            [
                r
                for r in catalog
                if ("comedy" in r["genres"] or "romance" in r["genres"])
                and "sci-fi" not in r["genres"]
                and "mind-bending" not in r["moods"]
            ],
            key=lambda r: (
                "comedy" not in r["genres"],
                -r["rating_count"],
                r["id"],
            ),
        )
        if len(neg_pool) < 5:
            used_pos = {r["id"] for r in pos_pool[:10]}
            neg_pool = [
                r
                for r in catalog
                if r["id"] not in used_pos
                and "sci-fi" not in r["genres"]
                and "mind-bending" not in r["moods"]
            ]
        out: list[tuple[int, float]] = []
        for idx, rec in enumerate(pos_pool[:10]):
            out.append((rec["id"], 5.0 if idx % 2 == 0 else 4.5))
        used = {mid for mid, _ in out}
        for idx, rec in enumerate([r for r in neg_pool if r["id"] not in used][:5]):
            out.append((rec["id"], 1.5 if idx % 2 == 0 else 1.0))
        return out

    if persona.key == "short_commuter":
        under_100 = [r for r in catalog if r["runtime_minutes"] < 100]
        if len(under_100) >= 12:
            chosen = under_100[:12]
        else:
            seen_ids = {r["id"] for r in under_100}
            fallback = [
                r
                for r in sorted(
                    catalog,
                    key=lambda x: (x["runtime_minutes"], -x["rating_count"], x["id"]),
                )
                if r["id"] not in seen_ids and r["runtime_minutes"] <= 115
            ]
            chosen = (under_100 + fallback)[:12]
        return [(rec["id"], 4.5 if idx % 2 == 0 else 4.0) for idx, rec in enumerate(chosen)]

    if persona.key == "classic_drama_critic":
        classic_dramas = [
            r for r in catalog if "drama" in r["genres"] and r["release_year"] < 2005
        ]
        if len(classic_dramas) < 5:
            classic_dramas = [r for r in catalog if "drama" in r["genres"]]
        pos_items = classic_dramas[:5]
        pos_ids = {r["id"] for r in pos_items}
        non_classic = [
            r
            for r in catalog
            if r["id"] not in pos_ids
            and not ("drama" in r["genres"] and r["release_year"] < 2005)
        ]
        if len(non_classic) < 15:
            non_classic = [r for r in catalog if r["id"] not in pos_ids]

        # 5.0 + 4 * 4.5 = 23.0; 13 * 2.0 + 2 * 1.5 = 29.0 -> total 52.0 / 20 = 2.60
        pos_ratings = [5.0, 4.5, 4.5, 4.5, 4.5]
        neg_ratings = [2.0] * 13 + [1.5] * 2
        out = [
            (rec["id"], pos_ratings[idx]) for idx, rec in enumerate(pos_items[:5])
        ] + [
            (rec["id"], neg_ratings[idx]) for idx, rec in enumerate(non_classic[:15])
        ]
        return out

    if persona.key == "family_comedy":
        blocked_genres = {"horror", "thriller", "crime"}
        blocked_ages = {"18", "18+", "r", "nc-17"}
        strict_family = [
            r
            for r in catalog
            if r["genres"].intersection({"animation", "children", "family"})
            and not r["genres"].intersection(blocked_genres)
            and r["age_rating"] not in blocked_ages
        ]
        if len(strict_family) < 10:
            used_strict = {r["id"] for r in strict_family}
            broader_comedy = [
                r
                for r in catalog
                if r["id"] not in used_strict
                and "comedy" in r["genres"]
                and not r["genres"].intersection(blocked_genres)
                and r["age_rating"] not in blocked_ages
            ]
            chosen = (strict_family + broader_comedy)[:10]
        else:
            chosen = strict_family[:10]
        return [(rec["id"], 5.0 if idx % 2 == 0 else 4.5) for idx, rec in enumerate(chosen)]

    raise ValueError(f"Unsupported persona key: {persona.key!r}")


def sync_synthetic_personas_to_db(
    conn: Any,
    persona_specs: Sequence[PersonaSpec],
    ratings_by_key: Mapping[str, Sequence[tuple[int, float]]],
) -> dict[str, int]:
    """Idempotently upsert synthetic personas (`is_synthetic=TRUE`) and replace `persona_sim` ratings."""
    user_ids: dict[str, int] = {}
    try:
        with conn.cursor() as cur:
            for spec in persona_specs:
                cur.execute(
                    _UPSERT_SYNTHETIC_USER_SQL,
                    (
                        spec.display_name,
                        spec.email,
                        list(spec.preferred_genres),
                        list(spec.preferred_moods),
                    ),
                )
                row = cur.fetchone()
                if row is None or not row[0]:
                    raise RuntimeError(f"Failed to upsert synthetic persona {spec.key!r}")
                uid = int(row[0])
                user_ids[spec.key] = uid

                cur.execute(_DELETE_PERSONA_RATINGS_SQL, (uid,))
                for movie_id, rating_val in ratings_by_key.get(spec.key, ()):
                    cur.execute(
                        _INSERT_PERSONA_RATING_SQL,
                        (uid, int(movie_id), float(rating_val)),
                    )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    return user_ids


def _evaluate_persona_assertions(
    spec: PersonaSpec,
    *,
    tier: str,
    user_bias: float,
    recs: Sequence[tuple[int, float]],
    meta_by_id: Mapping[int, dict[str, Any]],
) -> tuple[bool, float, dict[str, Any], list[dict[str, Any]]]:
    top_ids = [mid for mid, _ in recs]
    scores = [float(score) for _, score in recs]
    mean_score = float(np.mean(scores)) if scores else 0.0
    n = len(top_ids)
    checks: list[dict[str, Any]] = []

    def _add_check(name: str, passed: bool, actual: Any, expected: str) -> None:
        checks.append(
            {
                "name": name,
                "passed": bool(passed),
                "actual": actual,
                "expected": expected,
            }
        )

    if spec.key == "scifi_purist":
        scifi_hits = sum(
            1
            for mid in top_ids
            if "sci-fi" in meta_by_id[mid]["genres"]
            or "mind-bending" in meta_by_id[mid]["moods"]
        )
        comedy_count = sum(1 for mid in top_ids if "comedy" in meta_by_id[mid]["genres"])
        share = scifi_hits / n if n > 0 else 0.0
        _add_check("scifiOrMindBendingShare >= 0.70", share >= 0.70, round(share, 4), ">= 0.70")
        _add_check("comedyCount == 0", comedy_count == 0, comedy_count, "== 0")
        metrics = {
            "scifiOrMindBendingShare": round(share, 4),
            "comedyCount": int(comedy_count),
        }
    elif spec.key == "short_commuter":
        short_hits = sum(
            1 for mid in top_ids if meta_by_id[mid]["runtime_minutes"] <= 115
        )
        share = short_hits / n if n > 0 else 0.0
        _add_check("shortRuntimeShare >= 0.70", share >= 0.70, round(share, 4), ">= 0.70")
        metrics = {"shortRuntimeShare": round(share, 4)}
    elif spec.key == "classic_drama_critic":
        classic_hits = sum(
            1
            for mid in top_ids
            if "drama" in meta_by_id[mid]["genres"]
            and meta_by_id[mid]["release_year"] < 2005
        )
        share = classic_hits / n if n > 0 else 0.0
        _add_check("user_bias < 0.0", user_bias < 0.0, round(user_bias, 4), "< 0.0")
        _add_check(
            "mean_predicted_score < 4.95",
            mean_score < 4.95,
            round(mean_score, 4),
            "< 4.95",
        )
        _add_check("classicDramaShare >= 0.60", share >= 0.60, round(share, 4), ">= 0.60")
        metrics = {
            "classicDramaShare": round(share, 4),
            "userBias": round(user_bias, 4),
            "meanPredictedScore": round(mean_score, 4),
        }
    elif spec.key == "family_comedy":
        blocked_ages = {"18", "18+", "nc-17"}
        horror_or_adult = sum(
            1
            for mid in top_ids
            if "horror" in meta_by_id[mid]["genres"]
            or meta_by_id[mid]["age_rating"] in blocked_ages
        )
        _add_check("horrorOrAdultCount == 0", horror_or_adult == 0, horror_or_adult, "== 0")
        metrics = {"horrorOrAdultCount": int(horror_or_adult)}
    elif spec.key == "cold_start_newcomer":
        action_thriller_hits = sum(
            1
            for mid in top_ids
            if meta_by_id[mid]["genres"].intersection({"action", "thriller"})
        )
        share = action_thriller_hits / n if n > 0 else 0.0
        _add_check("tier == 'cold'", tier == "cold", tier, "== 'cold'")
        _add_check("top_k_count == 8", n == 8, n, "== 8")
        _add_check("actionOrThrillerShare >= 0.75", share >= 0.75, round(share, 4), ">= 0.75")
        metrics = {
            "actionOrThrillerShare": round(share, 4),
            "topCount": int(n),
        }
    else:
        raise ValueError(f"Unsupported persona key: {spec.key!r}")

    all_ok = n > 0 and all(bool(c["passed"]) for c in checks)
    return all_ok, mean_score, metrics, checks


def _write_persona_markdown_report(
    output_dir: Path,
    results: Sequence[PersonaAssertionResult],
    *,
    seed: int,
    run_id: str | None,
) -> Path:
    output_dir.mkdir(parents=True, exist_ok=True)
    report_path = output_dir / "persona_simulation_summary.md"
    rows = [
        {
            "persona_key": r.persona_key,
            "user_id": r.user_id,
            "tier": r.tier,
            "top_k": r.top_k,
            "user_bias": r.user_bias,
            "mean_score": r.mean_predicted_score,
            "passed": "PASS" if r.passed else "FAIL",
            "metrics": ", ".join(f"{k}={v}" for k, v in r.metrics.items()),
        }
        for r in results
    ]
    table = tabulate(rows, headers="keys", tablefmt="github", floatfmt=".4f")
    lines = [
        "# Synthetic Persona Simulation Summary",
        "",
        f"- **Seed:** `{seed}`",
        f"- **Run ID:** `{run_id or 'in-memory'}`",
        f"- **All Passed:** `{'YES' if all(r.passed for r in results) else 'NO'}`",
        "",
        table,
        "",
    ]
    report_path.write_text("\n".join(lines), encoding="utf-8")
    return report_path


def run_persona_suite(
    conn: Any | None,
    *,
    dataset: DatasetBundle | None = None,
    cfg: RecSysConfig | None = None,
    seed: int = 42,
    output_dir: Path | None = None,
    specs: Sequence[PersonaSpec] = DEFAULT_PERSONA_SPECS,
) -> PersonaSuiteReport:
    """Run all 5 synthetic personas strictly in RAM (optional Domain D persistence)."""
    resolved_cfg = cfg or load_config()
    if dataset is None:
        if conn is None:
            raise ValueError("Either dataset or conn must be provided to run_persona_suite.")
        dataset = load_dataset_from_db(conn, exclude_synthetic=True)

    clean_users_df, clean_ratings_df = filter_real_records(
        dataset.users_df, dataset.ratings_df
    )
    movies_df = dataset.movies_df.copy()

    ratings_by_key: dict[str, list[tuple[int, float]]] = {
        spec.key: build_persona_seed_ratings(spec, movies_df, clean_ratings_df, seed=seed)
        for spec in specs
    }

    if conn is not None:
        persona_user_ids = sync_synthetic_personas_to_db(conn, specs, ratings_by_key)
    else:
        max_uid = (
            int(clean_users_df["id"].max())
            if not clean_users_df.empty and "id" in clean_users_df.columns
            else 0
        )
        if not clean_ratings_df.empty and "user_id" in clean_ratings_df.columns:
            max_uid = max(max_uid, int(clean_ratings_df["user_id"].max()))
        persona_user_ids = {
            spec.key: max_uid + idx + 1 for idx, spec in enumerate(specs)
        }

    # Build isolated in-memory training frames combining clean real users + 5 synthetic personas.
    synth_user_rows = [
        {
            "id": persona_user_ids[spec.key],
            "name": spec.display_name,
            "role": "user",
            "onboarding_completed": True,
            "preferred_genres": list(spec.preferred_genres),
            "preferred_moods": list(spec.preferred_moods),
            "is_synthetic": True,
        }
        for spec in specs
    ]
    combined_users_df = pd.concat(
        [clean_users_df, pd.DataFrame(synth_user_rows)],
        ignore_index=True,
    )

    now_utc = pd.Timestamp.now(tz="UTC")
    synth_rating_rows = [
        {
            "user_id": persona_user_ids[spec.key],
            "movie_id": int(movie_id),
            "rating": float(rating_val),
            "rated_at": now_utc,
            "source": "persona_sim",
        }
        for spec in specs
        for movie_id, rating_val in ratings_by_key[spec.key]
    ]
    if synth_rating_rows:
        combined_ratings_df = pd.concat(
            [clean_ratings_df, pd.DataFrame(synth_rating_rows)],
            ignore_index=True,
        )
    else:
        combined_ratings_df = clean_ratings_df.copy()

    # Fit component models strictly in memory (never write Domain B model_versions).
    baseline = BaselineBiasRecommender.from_config(resolved_cfg.baseline_bias).fit(
        combined_ratings_df, movies_df
    )
    tfidf_cb = TfidfContentRecommender.from_config(resolved_cfg.tfidf_cb).fit(
        combined_ratings_df,
        movies_df,
        watch_history_df=dataset.watch_history_df,
        watchlist_df=dataset.watchlist_df,
        users_df=combined_users_df,
    )
    funk_svd = FunkSvdBiasRecommender.from_config(
        resolved_cfg.funk_svd, seed=seed
    ).fit(combined_ratings_df, movies_df)
    item_knn = ItemKnnAdjustedCosineRecommender.from_config(
        resolved_cfg.item_knn
    ).fit(combined_ratings_df, movies_df, baseline=baseline)
    user_knn = UserKnnPearsonRecommender.from_config(resolved_cfg.user_knn).fit(
        combined_ratings_df, movies_df, baseline=baseline
    )

    hybrid = SwitchingHybridRecommender.from_config(
        resolved_cfg.hybrid, use_mmr=False, seed=seed
    ).fit(
        combined_ratings_df,
        movies_df,
        baseline=baseline,
        funk_svd=funk_svd,
        item_knn=item_knn,
        user_knn=user_knn,
        tfidf_cb=tfidf_cb,
        watch_history_df=dataset.watch_history_df,
        watchlist_df=dataset.watchlist_df,
        users_df=combined_users_df,
    )

    meta_by_id = {
        r["id"]: r for r in _movie_catalog_records(movies_df, clean_ratings_df)
    }

    all_catalog_ids = [r["id"] for r in _movie_catalog_records(movies_df, clean_ratings_df)]
    is_large_catalog = len(meta_by_id) >= 100
    adult_ratings = {"18", "18+", "nc-17"}

    results: list[PersonaAssertionResult] = []
    for spec in specs:
        uid = persona_user_ids[spec.key]
        rated_ids = {mid for mid, _ in ratings_by_key[spec.key]}
        cands = [mid for mid in all_catalog_ids if mid not in rated_ids]
        if is_large_catalog:
            supported = [mid for mid in cands if meta_by_id[mid]["rating_count"] >= 5]
            if len(supported) >= spec.top_k:
                cands = supported
        if spec.key == "family_comedy":
            cands = [
                mid for mid in cands if meta_by_id[mid]["age_rating"] not in adult_ratings
            ]
        if spec.mood != "all":
            mood_key = spec.mood.strip().lower()
            mood_cands = [mid for mid in cands if mood_key in meta_by_id[mid]["moods"]]
            if len(mood_cands) >= spec.top_k:
                cands = mood_cands

        hybrid.context_score_fn = (
            lambda _uid, mid, s=spec: compute_context_score(
                meta_by_id.get(int(mid), {}),
                time_bucket=s.time_bucket,
                device=s.device,
                mood=s.mood,
            )
        )
        recs = hybrid.recommend_top_k(
            uid,
            spec.top_k,
            exclude_movie_ids=rated_ids,
            candidate_movie_ids=cands,
        )
        tier = hybrid.resolve_tier(uid)
        user_bias = float(baseline.user_biases.get(uid, 0.0))
        passed, mean_score, metrics, checks = _evaluate_persona_assertions(
            spec,
            tier=tier,
            user_bias=user_bias,
            recs=recs,
            meta_by_id=meta_by_id,
        )
        results.append(
            PersonaAssertionResult(
                persona_key=spec.key,
                user_id=uid,
                passed=passed,
                tier=tier,
                top_k=spec.top_k,
                top_movie_ids=tuple(int(mid) for mid, _ in recs),
                user_bias=user_bias,
                mean_predicted_score=mean_score,
                metrics=metrics,
                checks=checks,
            )
        )

    all_passed = all(r.passed for r in results)
    run_id: str | None = None
    if conn is not None:
        run_id = create_experiment_run(
            conn,
            name=f"persona_simulation_seed_{seed}",
            experiment_type="persona_simulation",
            split_config={
                "protocol": "synthetic_personas_v1",
                "randomSeed": int(seed),
                "personaCount": len(results),
                "excludeSynthetic": True,
            },
            dataset_stats={
                "realUserCount": int(len(clean_users_df)),
                "realRatingCount": int(len(clean_ratings_df)),
                "movieCount": int(len(movies_df)),
                "allPassed": all_passed,
            },
            git_commit=get_git_commit_short(),
        )
        try:
            records = [
                MetricRecord(
                    algorithm_name=f"persona:{res.persona_key}",
                    eval_k=res.top_k,
                    hyperparams={
                        "personaKey": res.persona_key,
                        "tier": res.tier,
                        "seed": int(seed),
                    },
                    rmse=None,
                    mae=None,
                    nmae=None,
                    precision_at_k=None,
                    recall_at_k=None,
                    f1_at_k=None,
                    mrr=None,
                    ndcg_at_k=None,
                    catalog_coverage=None,
                    intra_list_diversity=None,
                    novelty=None,
                    serendipity=None,
                    avg_latency_ms=None,
                    extra_metrics=sanitize_json_floats(
                        {
                            "passed": res.passed,
                            "userId": res.user_id,
                            "tier": res.tier,
                            "userBias": res.user_bias,
                            "meanPredictedScore": res.mean_predicted_score,
                            "topMovieIds": list(res.top_movie_ids),
                            "metrics": res.metrics,
                            "checks": res.checks,
                        }
                    ),
                )
                for res in results
            ]
            insert_experiment_metrics(conn, run_id, records)
            finalize_experiment_run(
                conn,
                run_id,
                notes=f"Personas passed: {sum(1 for r in results if r.passed)}/{len(results)}",
            )
        except Exception as exc:
            conn.rollback()
            fail_experiment_run(conn, run_id, str(exc))
            raise

    report_path: Path | None = None
    if output_dir is not None:
        report_path = _write_persona_markdown_report(
            output_dir, results, seed=seed, run_id=run_id
        )

    return PersonaSuiteReport(
        run_id=run_id,
        seed=int(seed),
        all_passed=all_passed,
        results=tuple(results),
        report_path=report_path,
    )

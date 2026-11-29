"""Shared CLI utilities for offline RecSys training, evaluation, and cache invalidation."""

from __future__ import annotations

import http.client
import logging
import urllib.error
import urllib.request
from collections.abc import Sequence
from dataclasses import dataclass

from recsys.db.artifact_writer import MODEL_TYPES

logger = logging.getLogger("recsys.cli")


@dataclass(frozen=True)
class CacheInvalidationResult:
    """Outcome of a non-fatal POST request to Node.js cache invalidation endpoint."""

    ok: bool
    status_code: int | None
    url: str
    message: str


def parse_models_arg(raw: str | Sequence[str]) -> tuple[str, ...]:
    """Parse a comma-separated model selector or sequence into canonical `MODEL_TYPES` order."""
    raw_items = [raw] if isinstance(raw, str) else list(raw)
    tokens: list[str] = []
    for item in raw_items:
        for part in str(item).split(","):
            cleaned = part.strip().lower()
            if cleaned:
                tokens.append(cleaned)

    if not tokens:
        raise ValueError("At least one model must be specified.")

    unknown = [tok for tok in tokens if tok != "all" and tok not in MODEL_TYPES]
    if unknown:
        raise ValueError(
            f"Unknown model(s): {', '.join(unknown)}. Valid options: all, {', '.join(MODEL_TYPES)}."
        )

    if "all" in tokens:
        return MODEL_TYPES

    selected_set = set(tokens)
    return tuple(mt for mt in MODEL_TYPES if mt in selected_set)


def notify_cache_invalidation(
    url: str,
    *,
    internal_api_token: str = "",
    timeout_seconds: float = 5.0,
) -> CacheInvalidationResult:
    """Trigger Node.js `ModelArtifactStore` reload via POST without failing the batch job."""
    headers = {"Content-Type": "application/json"}
    token = internal_api_token.strip()
    if token:
        headers["x-internal-token"] = token

    req = urllib.request.Request(url, data=b"{}", method="POST", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout_seconds) as resp:
            status = getattr(resp, "status", None)
            if status is None:
                status = resp.getcode()
            resp.read()
            status_int = int(status) if status is not None else None
            if status_int is not None and 200 <= status_int < 300:
                return CacheInvalidationResult(
                    ok=True,
                    status_code=status_int,
                    url=url,
                    message="Cache invalidated",
                )
            logger.warning(
                "Cache invalidation returned unexpected HTTP %s from %s",
                status_int,
                url,
            )
            return CacheInvalidationResult(
                ok=False,
                status_code=status_int,
                url=url,
                message=f"Unexpected HTTP status {status_int}",
            )
    except urllib.error.HTTPError as exc:
        try:
            code = int(exc.code)
            reason = exc.reason
        finally:
            exc.close()
        logger.warning(
            "Cache invalidation failed with HTTP %s from %s (%s)",
            code,
            url,
            reason,
        )
        return CacheInvalidationResult(
            ok=False,
            status_code=code,
            url=url,
            message=f"HTTP {code}: {reason}",
        )
    except (urllib.error.URLError, http.client.HTTPException, OSError, ValueError) as exc:
        logger.warning(
            "Cache invalidation skipped (Express server unreachable at %s): %s",
            url,
            exc,
        )
        return CacheInvalidationResult(
            ok=False,
            status_code=None,
            url=url,
            message=str(exc),
        )


def configure_cli_logging(verbose: bool = False) -> None:
    """Configure concise console logging for `recsys` CLI commands."""
    level = logging.DEBUG if verbose else logging.INFO
    logging.basicConfig(
        level=level,
        format="[recsys] %(levelname)s %(message)s",
    )
    logging.getLogger("recsys").setLevel(level)


__all__ = [
    "CacheInvalidationResult",
    "configure_cli_logging",
    "notify_cache_invalidation",
    "parse_models_arg",
]

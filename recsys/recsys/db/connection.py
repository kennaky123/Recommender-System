"""PostgreSQL connection context manager and credential-safe URL redaction."""

from __future__ import annotations

import re
from collections.abc import Iterator
from contextlib import contextmanager
from urllib.parse import unquote, urlsplit, urlunsplit

import psycopg

from recsys.config import load_config

_DSN_PASSWORD_RE = re.compile(
    r"(\bpassword\s*=\s*)('(?:\\.|[^'])*'|[^\s]+)",
    re.IGNORECASE,
)


class DatabaseConnectionError(RuntimeError):
    """Raised when connecting to PostgreSQL fails, without exposing credentials."""


def _redact_dsn_passwords(text: str) -> str:
    def _replace(match: re.Match[str]) -> str:
        prefix, value = match.group(1), match.group(2)
        if value.startswith("'") and value.endswith("'"):
            return f"{prefix}'***'"
        return f"{prefix}***"

    return _DSN_PASSWORD_RE.sub(_replace, text)


def redact_database_url(database_url: str) -> str:
    """Mask passwords in PostgreSQL URI URLs or libpq key=value DSN strings."""
    try:
        parts = urlsplit(database_url)
    except ValueError:
        return _redact_dsn_passwords(database_url)

    if parts.scheme and parts.netloc:
        netloc = parts.netloc
        if "@" in netloc:
            userinfo, hostinfo = netloc.rsplit("@", 1)
            if ":" in userinfo:
                user, _ = userinfo.split(":", 1)
                masked_userinfo = f"{user}:***" if user else "***"
                netloc = f"{masked_userinfo}@{hostinfo}"
        redacted_uri = urlunsplit(
            (parts.scheme, netloc, parts.path, parts.query, parts.fragment)
        )
        return _redact_dsn_passwords(redacted_uri)

    return _redact_dsn_passwords(database_url)


def _extract_secret_candidates(database_url: str) -> list[str]:
    secrets: list[str] = []
    try:
        parts = urlsplit(database_url)
        if parts.netloc and "@" in parts.netloc:
            userinfo, _ = parts.netloc.rsplit("@", 1)
            if ":" in userinfo:
                _, raw_pw = userinfo.split(":", 1)
                if raw_pw:
                    secrets.append(raw_pw)
                    decoded = unquote(raw_pw)
                    if decoded:
                        secrets.append(decoded)
    except ValueError:
        pass

    for match in _DSN_PASSWORD_RE.finditer(database_url):
        val = match.group(2)
        if val.startswith("'") and val.endswith("'"):
            val = val[1:-1]
        if val:
            secrets.append(val)

    return sorted(set(secrets), key=len, reverse=True)


def get_connection(
    database_url: str | None = None,
    *,
    connect_timeout: int = 5,
) -> psycopg.Connection:
    """Open a psycopg v3 connection to PostgreSQL with helpful offline-CSV guidance."""
    url = database_url or load_config().database_url
    safe_url = redact_database_url(url)
    try:
        return psycopg.connect(url, connect_timeout=connect_timeout)
    except (psycopg.Error, ValueError) as exc:
        detail = _redact_dsn_passwords(str(exc))
        for secret in _extract_secret_candidates(url):
            detail = detail.replace(secret, "***")
        raise DatabaseConnectionError(
            f"Unable to connect to PostgreSQL at {safe_url} ({detail}). "
            "Start PostgreSQL with `npm run db:up` or run with `--offline-csv`."
        ) from exc


@contextmanager
def db_connection(
    database_url: str | None = None,
    *,
    connect_timeout: int = 5,
) -> Iterator[psycopg.Connection]:
    """Context manager that opens and reliably closes a PostgreSQL connection."""
    conn = get_connection(database_url, connect_timeout=connect_timeout)
    try:
        yield conn
    finally:
        conn.close()


__all__ = [
    "DatabaseConnectionError",
    "db_connection",
    "get_connection",
    "redact_database_url",
]

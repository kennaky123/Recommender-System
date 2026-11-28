"""PostgreSQL connection context manager and credential-safe URL redaction."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from urllib.parse import urlsplit, urlunsplit

import psycopg

from recsys.config import load_config


class DatabaseConnectionError(RuntimeError):
    """Raised when connecting to PostgreSQL fails, without exposing credentials."""


def redact_database_url(database_url: str) -> str:
    """Mask the password component of a PostgreSQL connection URL."""
    parts = urlsplit(database_url)
    if parts.password is None:
        return database_url

    host = parts.hostname or ""
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    port = f":{parts.port}" if parts.port is not None else ""
    user = parts.username or ""
    auth = f"{user}:***@" if user else "***@"
    netloc = f"{auth}{host}{port}"
    return urlunsplit((parts.scheme, netloc, parts.path, parts.query, parts.fragment))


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
    except psycopg.OperationalError as exc:
        detail = str(exc)
        password = urlsplit(url).password
        if password:
            detail = detail.replace(password, "***")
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

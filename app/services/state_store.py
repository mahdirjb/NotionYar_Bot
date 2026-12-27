"""Lightweight PostgreSQL JSONB key-value store for persistent app state.

Replaces Railway Volume files (reminder_settings.json, web_credentials.json,
web_session_secret.txt) when DATABASE_URL is configured so the service stays
completely stateless across Railway deployments and account migrations.
"""

from __future__ import annotations

import copy
import logging
import threading
import time
from typing import Any, Dict, Optional
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from app.config import DATABASE_URL, DB_CONNECT_TIMEOUT

logger = logging.getLogger(__name__)

STATE_TABLE = "notionyar_app_state"
CACHE_TTL_SECONDS = 60.0

_lock = threading.RLock()
_schema_initialized_for: Optional[str] = None
_cache: Dict[str, tuple[float, Optional[Dict[str, Any]]]] = {}


def get_database_url() -> str:
    return (DATABASE_URL or "").strip()


def is_db_configured() -> bool:
    return bool(get_database_url())


def normalize_database_url(raw_url: str) -> str:
    """Normalize PostgreSQL URLs and ensure SSL for remote hosts like Supabase."""
    url = raw_url.strip()
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://"):]

    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    query_params = dict(parse_qsl(parsed.query, keep_blank_values=True))

    if host and host not in {"localhost", "127.0.0.1", "::1"} and "sslmode" not in query_params:
        query_params["sslmode"] = "require"
        url = urlunparse(parsed._replace(query=urlencode(query_params)))

    return url


def _connect():
    import psycopg

    dsn = normalize_database_url(get_database_url())
    if not dsn:
        raise RuntimeError("DATABASE_URL is not configured.")
    # prepare_threshold=None ensures compatibility with Supabase Transaction
    # Pooler (port 6543) as well as Session Pooler (port 5432).
    return psycopg.connect(
        dsn,
        connect_timeout=DB_CONNECT_TIMEOUT,
        prepare_threshold=None,
        autocommit=True,
    )


def ensure_schema() -> None:
    """Create the state table if it does not yet exist."""
    global _schema_initialized_for
    current_url = get_database_url()
    if not current_url:
        return
    with _lock:
        if _schema_initialized_for == current_url:
            return
        with _connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    f"""
                    CREATE TABLE IF NOT EXISTS public.{STATE_TABLE} (
                        key TEXT PRIMARY KEY,
                        value JSONB NOT NULL,
                        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                    )
                    """
                )
                cur.execute(
                    f"ALTER TABLE public.{STATE_TABLE} ENABLE ROW LEVEL SECURITY"
                )
        _schema_initialized_for = current_url
        logger.info("PostgreSQL state table '%s' is ready.", STATE_TABLE)


def get_json(key: str, *, force_refresh: bool = False) -> Optional[Dict[str, Any]]:
    """Read a JSON object by key from PostgreSQL (with short in-memory cache)."""
    if not is_db_configured():
        return None

    now = time.monotonic()
    with _lock:
        cached = _cache.get(key)
        if not force_refresh and cached is not None and (now - cached[0]) < CACHE_TTL_SECONDS:
            return copy.deepcopy(cached[1])

    ensure_schema()
    with _connect() as conn:
        with conn.cursor() as cur:
            cur.execute(f"SELECT value FROM {STATE_TABLE} WHERE key = %s", (key,))
            row = cur.fetchone()

    value: Optional[Dict[str, Any]] = row[0] if row and isinstance(row[0], dict) else None
    with _lock:
        _cache[key] = (time.monotonic(), copy.deepcopy(value))
    return copy.deepcopy(value)


def set_json(key: str, value: Dict[str, Any]) -> None:
    """Upsert a JSON object by key into PostgreSQL and refresh the local cache."""
    if not is_db_configured():
        raise RuntimeError("DATABASE_URL is not configured.")

    from psycopg.types.json import Jsonb

    ensure_schema()
    payload = copy.deepcopy(value)
    with _connect() as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                INSERT INTO {STATE_TABLE} (key, value, updated_at)
                VALUES (%s, %s, NOW())
                ON CONFLICT (key)
                DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
                """,
                (key, Jsonb(payload)),
            )

    with _lock:
        _cache[key] = (time.monotonic(), copy.deepcopy(payload))


def ping() -> bool:
    """Execute a lightweight query to verify connectivity and keep free-tier DBs active."""
    if not is_db_configured():
        return False
    try:
        ensure_schema()
        with _connect() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1")
                cur.fetchone()
        return True
    except Exception as error:
        logger.warning("PostgreSQL state store ping failed: %s", error)
        return False


def clear_cache() -> None:
    """Reset in-memory cache and schema flag (primarily for tests)."""
    global _schema_initialized_for
    with _lock:
        _cache.clear()
        _schema_initialized_for = None

"""Small Postgres helpers shared by the service and the jobs. psycopg is imported lazily."""

from __future__ import annotations

import json
import os
import re
from typing import Any

KINDS = ("substitutes", "ranker", "taste")
_VERSION_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")


def valid_version(version: str) -> bool:
    """A model version is also a directory name under MODEL_DIR, so keep it to a safe alphabet."""
    return bool(_VERSION_RE.match(version)) and ".." not in version


def connect(url: str, **kwargs: Any):
    import psycopg

    return psycopg.connect(url, **kwargs)


def jobs_url() -> str:
    url = os.environ.get("DATABASE_URL_JOBS", "")
    if not url:
        raise SystemExit("DATABASE_URL_JOBS is not set.")
    return url


SQL_LIVE_VERSIONS = "SELECT kind, version FROM rec_models WHERE status = 'live'"

SQL_INSERT_CANDIDATE = (
    "INSERT INTO rec_models (version, kind, status, metrics) VALUES (%s, %s, 'candidate', %s::jsonb) "
    "ON CONFLICT (version) DO UPDATE SET metrics = EXCLUDED.metrics, trained_at = now() "
    "WHERE rec_models.status = 'candidate'"
)


def read_live_versions(conn) -> dict[str, str]:
    """Live model version by kind, e.g. {"ranker": "ranker-2026.12.1"}."""
    with conn.cursor() as cur:
        cur.execute(SQL_LIVE_VERSIONS)
        return {str(kind): str(version) for kind, version in cur.fetchall()}


def insert_candidate(conn, version: str, kind: str, metrics: dict[str, Any]) -> None:
    """Insert (or refresh, while still a candidate) a rec_models row. Never touches a live or retired row."""
    if kind not in KINDS:
        raise ValueError(f"unknown model kind: {kind}")
    if not valid_version(version):
        raise ValueError(f"unsafe model version: {version!r}")
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(SQL_INSERT_CANDIDATE, (version, kind, json.dumps(metrics, allow_nan=False)))


def register_candidate(version: str, kind: str, metrics: dict[str, Any]) -> bool:
    """Insert the candidate row using DATABASE_URL_JOBS. Returns False (and says so) when it is not set."""
    url = os.environ.get("DATABASE_URL_JOBS", "")
    if not url:
        print(f"DATABASE_URL_JOBS is not set: no rec_models row was inserted for {version}.")
        return False
    with connect(url) as conn:
        insert_candidate(conn, version, kind, metrics)
    print(f"Inserted rec_models row: {version} ({kind}, candidate).")
    return True

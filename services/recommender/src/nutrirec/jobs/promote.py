"""Promote a candidate model to live.

    python -m nutrirec.jobs.promote <version> [--force]

One transaction: the current live row of that kind becomes 'retired', the named row becomes 'live'.
A ranker whose stored metrics do not meet the release rule is refused unless --force is passed.
"""

from __future__ import annotations

import argparse
import json
from collections.abc import Sequence
from typing import Any

from nutrirec.db import connect, jobs_url
from nutrirec.models.ranker import RELEASE_RULE, meets_release_rule

SQL_SELECT = "SELECT kind, status, metrics FROM rec_models WHERE version = %s FOR UPDATE"
SQL_RETIRE = "UPDATE rec_models SET status = 'retired' WHERE kind = %s AND status = 'live' AND version <> %s"
SQL_PROMOTE = "UPDATE rec_models SET status = 'live' WHERE version = %s"


class PromotionRefused(Exception):
    pass


def check_promotable(version: str, kind: str, status: str, metrics: Any, force: bool = False) -> None:
    """Raises PromotionRefused when the row may not go live."""
    if isinstance(metrics, str):
        try:
            metrics = json.loads(metrics)
        except ValueError:
            metrics = None
    if status == "live":
        raise PromotionRefused(f"{version} is already live.")
    if kind == "ranker" and not force and not meets_release_rule(metrics):
        raise PromotionRefused(
            f"{version} does not meet the release rule ({RELEASE_RULE}). It stays a candidate. "
            "Pass --force only if you have decided to ship it anyway."
        )


def promotion_statements(kind: str, version: str) -> list[tuple[str, tuple[str, ...]]]:
    """The two writes, in the order the 'one live row per kind' index needs: retire first, then promote."""
    return [(SQL_RETIRE, (kind, version)), (SQL_PROMOTE, (version,))]


def promote(conn, version: str, force: bool = False) -> str:
    """Runs the promotion in one transaction and returns the model kind. Raises PromotionRefused otherwise."""
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(SQL_SELECT, (version,))
        row = cur.fetchone()
        if row is None:
            raise PromotionRefused(f"No rec_models row for version {version}.")
        kind, status, metrics = row
        check_promotable(version, kind, status, metrics, force)
        for sql, params in promotion_statements(kind, version):
            cur.execute(sql, params)
        return str(kind)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("version")
    parser.add_argument("--force", action="store_true", help="promote a ranker that does not meet the release rule")
    args = parser.parse_args(argv)
    try:
        with connect(jobs_url()) as conn:
            kind = promote(conn, args.version, args.force)
    except PromotionRefused as refusal:
        print(f"Not promoted: {refusal}")
        return 1
    print(f"{args.version} is now the live {kind} model. Restart the service so it loads the new version.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

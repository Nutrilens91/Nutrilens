"""Against a real Postgres. Skipped unless TEST_DATABASE_URL is set (a scratch database: tables are created in it).

Both pass against Postgres 17 on Linux (2026-12-05). Not yet run on the Windows development machine.
"""

import os

import pytest

from nutrirec import db
from nutrirec.jobs import nightly, promote

URL = os.environ.get("TEST_DATABASE_URL", "")
pytestmark = pytest.mark.skipif(not URL, reason="TEST_DATABASE_URL is not set: no Postgres to test against")

SCHEMA = """
CREATE SCHEMA nutrirec_test;
SET search_path TO nutrirec_test;
CREATE TABLE product_neighbours (
  product_id text NOT NULL,
  neighbour_id text NOT NULL,
  similarity real NOT NULL CHECK (similarity BETWEEN -1 AND 1),
  rank smallint NOT NULL CHECK (rank BETWEEN 1 AND 50),
  model_version text NOT NULL,
  PRIMARY KEY (product_id, neighbour_id),
  CHECK (product_id <> neighbour_id)
);
CREATE TABLE rec_models (
  version text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('substitutes', 'ranker', 'taste')),
  status text NOT NULL DEFAULT 'candidate' CHECK (status IN ('candidate', 'live', 'retired')),
  metrics jsonb NOT NULL DEFAULT '{}',
  trained_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX rec_models_one_live ON rec_models (kind) WHERE status = 'live';
"""


@pytest.fixture()
def conn():
    with db.connect(URL, autocommit=True) as connection:
        connection.execute("DROP SCHEMA IF EXISTS nutrirec_test CASCADE")
        connection.execute(SCHEMA)
        yield connection
        connection.execute("DROP SCHEMA IF EXISTS nutrirec_test CASCADE")


def test_neighbours_are_replaced_and_a_second_run_is_identical(conn):
    import numpy as np

    from helpers import make_catalogue

    products = make_catalogue(copies=5)
    vectors = np.random.default_rng(0).normal(size=(len(products), 8)).astype("float32")
    rows = nightly.build_rows(products, vectors, "substitutes-test.1")
    query = "SELECT product_id, neighbour_id, similarity, rank, model_version FROM product_neighbours ORDER BY 1, 4"
    nightly.replace_neighbours(conn, rows)
    first = conn.execute(query).fetchall()
    assert len(first) == len(rows)
    nightly.replace_neighbours(conn, rows)
    assert conn.execute(query).fetchall() == first


def test_candidate_then_promote_keeps_one_live_row_per_kind(conn):
    good = {"release": {"ships": True}, "diff_ranker_minus_rule_sort": {"ndcg@3": {"lo": 0.01}}}
    bad = {"release": {"ships": False}, "diff_ranker_minus_rule_sort": {"ndcg@3": {"lo": -0.01}}}
    db.insert_candidate(conn, "ranker-1", "ranker", good)
    db.insert_candidate(conn, "ranker-2", "ranker", good)
    db.insert_candidate(conn, "ranker-3", "ranker", bad)
    db.insert_candidate(conn, "substitutes-1", "substitutes", {})
    assert db.read_live_versions(conn) == {}
    promote.promote(conn, "ranker-1")
    promote.promote(conn, "substitutes-1")
    promote.promote(conn, "ranker-2")
    assert db.read_live_versions(conn) == {"ranker": "ranker-2", "substitutes": "substitutes-1"}
    status = dict(conn.execute("SELECT version, status FROM rec_models").fetchall())
    assert status == {"ranker-1": "retired", "ranker-2": "live", "ranker-3": "candidate", "substitutes-1": "live"}
    with pytest.raises(promote.PromotionRefused):
        promote.promote(conn, "ranker-3")
    assert db.read_live_versions(conn)["ranker"] == "ranker-2"
    # a live row is never overwritten by a re-run of training
    db.insert_candidate(conn, "ranker-2", "ranker", bad)
    assert conn.execute("SELECT metrics FROM rec_models WHERE version = 'ranker-2'").fetchone()[0] == good

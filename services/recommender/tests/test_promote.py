import pytest

from helpers import FakeConnection
from nutrirec.jobs import promote

GOOD = {"release": {"ships": True}, "diff_ranker_minus_rule_sort": {"ndcg@3": {"mean": 0.05, "lo": 0.01, "hi": 0.09}}}
BAD = {"release": {"ships": False}, "diff_ranker_minus_rule_sort": {"ndcg@3": {"mean": 0.01, "lo": -0.02, "hi": 0.04}}}


def test_release_rule_reading():
    from nutrirec.models.ranker import meets_release_rule

    assert meets_release_rule(GOOD)
    assert not meets_release_rule(BAD)
    assert not meets_release_rule({})
    assert not meets_release_rule(None)
    assert not meets_release_rule({"release": {"ships": "true"}})
    # the flag alone is not enough: the stored interval must agree with it
    assert not meets_release_rule({"release": {"ships": True}})
    assert not meets_release_rule({**GOOD, "diff_ranker_minus_rule_sort": {"ndcg@3": {"lo": 0.0}}})
    assert not meets_release_rule({**GOOD, "diff_ranker_minus_rule_sort": {"ndcg@3": {"lo": None}}})


def test_statements_retire_first_then_promote():
    statements = promote.promotion_statements("ranker", "ranker-2026.12.2")
    assert [s for s, _ in statements] == [promote.SQL_RETIRE, promote.SQL_PROMOTE]
    assert statements[0][1] == ("ranker", "ranker-2026.12.2")
    assert statements[1][1] == ("ranker-2026.12.2",)
    assert "status = 'retired'" in promote.SQL_RETIRE and "status = 'live'" in promote.SQL_RETIRE
    assert "kind = %s" in promote.SQL_RETIRE
    for sql in (promote.SQL_SELECT, promote.SQL_RETIRE, promote.SQL_PROMOTE):
        assert "rec_models" in sql and "product" not in sql


def test_promote_runs_in_one_transaction():
    conn = FakeConnection(rows=[("ranker", "candidate", GOOD)])
    assert promote.promote(conn, "ranker-2026.12.2") == "ranker"
    assert [e[0] for e in conn.log] == ["begin", "execute", "execute", "execute", "commit"]
    assert conn.log[1][1:] == (promote.SQL_SELECT, ("ranker-2026.12.2",))
    assert conn.log[2][1] == promote.SQL_RETIRE and conn.log[3][1] == promote.SQL_PROMOTE


def test_ranker_below_the_release_rule_is_refused_without_force():
    conn = FakeConnection(rows=[("ranker", "candidate", BAD)])
    with pytest.raises(promote.PromotionRefused, match="release rule"):
        promote.promote(conn, "ranker-2026.12.2")
    assert [e[0] for e in conn.log] == ["begin", "execute", "rollback"]  # nothing was written

    forced = FakeConnection(rows=[("ranker", "candidate", BAD)])
    assert promote.promote(forced, "ranker-2026.12.2", force=True) == "ranker"
    assert forced.log[-1] == ("commit",)


def test_metrics_stored_as_text_are_understood():
    import json

    promote.check_promotable("v", "ranker", "candidate", json.dumps(GOOD))
    with pytest.raises(promote.PromotionRefused):
        promote.check_promotable("v", "ranker", "candidate", "not json")


def test_other_kinds_have_no_release_rule_and_unknown_or_live_versions_are_refused():
    conn = FakeConnection(rows=[("substitutes", "candidate", {})])
    assert promote.promote(conn, "substitutes-2026.12.1") == "substitutes"
    with pytest.raises(promote.PromotionRefused, match="No rec_models row"):
        promote.promote(FakeConnection(rows=[]), "ranker-nope")
    with pytest.raises(promote.PromotionRefused, match="already live"):
        promote.promote(FakeConnection(rows=[("ranker", "live", GOOD)]), "ranker-2026.12.2")
    retired = FakeConnection(rows=[("ranker", "retired", GOOD)])  # rolling back to an older model is allowed
    assert promote.promote(retired, "ranker-2026.11.1") == "ranker"


def test_cli_says_plainly_when_it_does_not_promote(monkeypatch, capsys):
    conn = FakeConnection(rows=[("ranker", "candidate", BAD)])

    class Ctx:
        def __enter__(self):
            return conn

        def __exit__(self, *exc):
            return False

    monkeypatch.setenv("DATABASE_URL_JOBS", "postgresql://unused")
    monkeypatch.setattr(promote, "connect", lambda url: Ctx())
    assert promote.main(["ranker-2026.12.2"]) == 1
    assert "Not promoted" in capsys.readouterr().out
    assert promote.main(["ranker-2026.12.2", "--force"]) == 0
    assert "now the live ranker model" in capsys.readouterr().out


def test_candidate_insert_never_overwrites_a_live_row():
    from nutrirec import db

    conn = FakeConnection()
    db.insert_candidate(conn, "ranker-2026.12.1", "ranker", {"a": 1})
    assert [e[0] for e in conn.log] == ["begin", "execute", "commit"]
    sql, params = conn.log[1][1], conn.log[1][2]
    assert "'candidate'" in sql and "WHERE rec_models.status = 'candidate'" in sql
    assert params == ("ranker-2026.12.1", "ranker", '{"a": 1}')
    with pytest.raises(ValueError):
        db.insert_candidate(conn, "ranker-2026.12.1", "wrong-kind", {})
    with pytest.raises(ValueError):
        db.insert_candidate(conn, "../escape", "ranker", {})
    assert db.valid_version("substitutes-2026.12.1") and not db.valid_version("a/b") and not db.valid_version("")

import json
from pathlib import Path

from nutrirec.features.names import MONOTONE_UP, NAMES, SERVICE_NAMES
from nutrirec.models.ranker import monotone_constraints

ROOT = Path(__file__).resolve().parents[1]


def test_names_equal_the_json_file_in_order():
    assert NAMES == json.loads((ROOT / "feature-names.json").read_text(encoding="utf-8"))


def test_names_are_47_and_unique():
    assert len(NAMES) == 47
    assert len(set(NAMES)) == 47


def test_service_names_are_separate():
    assert SERVICE_NAMES == ["taste_score", "seen_before"]
    assert not set(SERVICE_NAMES) & set(NAMES)


def test_monotone_constraints_cover_the_four_rule_scores():
    assert MONOTONE_UP == {"score_delta", "cand_score", "general_delta", "cand_general"}
    assert MONOTONE_UP <= set(NAMES)
    mono = monotone_constraints()
    assert len(mono) == len(NAMES)
    assert [n for n, c in zip(NAMES, mono, strict=True) if c == 1] == [n for n in NAMES if n in MONOTONE_UP]
    assert set(mono) == {0, 1}

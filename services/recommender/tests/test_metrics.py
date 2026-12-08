import math

import numpy as np
import pytest

from nutrirec.eval import metrics


def test_dcg_hand_computed():
    # gains 2^g - 1 = 7, 3, 0, 1 ; discounts 1, 1/log2(3), 1/2, 1/log2(5)
    expected = 7 + 3 / math.log2(3) + 0 + 1 / math.log2(5)
    assert metrics.dcg_at_k([3, 2, 0, 1], 4) == pytest.approx(expected)
    assert metrics.dcg_at_k([3, 2, 0, 1], 2) == pytest.approx(7 + 3 / math.log2(3))


def test_ndcg_hand_computed():
    # ranked [0, 3, 1]: DCG@3 = 0 + 7/log2(3) + 1/2 ; ideal [3, 1, 0] = 7 + 1/log2(3)
    dcg = 7 / math.log2(3) + 0.5
    ideal = 7 + 1 / math.log2(3)
    assert metrics.ndcg_at_k([0, 3, 1], 3) == pytest.approx(dcg / ideal)
    assert metrics.ndcg_at_k([3, 2, 1, 0], 3) == pytest.approx(1.0)
    assert metrics.ndcg_at_k([0, 0, 0], 3) == 0.0
    assert metrics.ndcg_at_k([], 3) == 0.0
    # the ideal looks at every candidate, not only the first k
    assert metrics.ndcg_at_k([0, 0, 0, 3], 3) == 0.0


def test_reciprocal_rank_and_mrr():
    assert metrics.reciprocal_rank([0, 1, 2, 3]) == pytest.approx(1 / 3)  # grade 2 is the first relevant
    assert metrics.reciprocal_rank([3, 0]) == 1.0
    assert metrics.reciprocal_rank([1, 1, 0]) == 0.0
    assert metrics.reciprocal_rank([0, 1], relevant_grade=1) == 0.5
    assert metrics.mrr([[3, 0], [0, 2], [0, 0]]) == pytest.approx((1 + 0.5 + 0) / 3)
    assert metrics.mrr([]) == 0.0


def test_recall_at_k():
    assert metrics.recall_at_k(["a", "b", "c", "d"], {"b", "d", "z"}, 2) == pytest.approx(1 / 3)
    assert metrics.recall_at_k(["a", "b", "c", "d"], {"b", "d", "z"}, 4) == pytest.approx(2 / 3)
    assert metrics.recall_at_k(["a"], set(), 5) == 0.0


def test_coverage():
    assert metrics.coverage([["a", "b"], ["b", "c"]], 6) == pytest.approx(0.5)
    assert metrics.coverage([], 6) == 0.0
    assert metrics.coverage([["a"]], 0) == 0.0


def test_bootstrap_interval_sanity():
    values = np.random.default_rng(0).normal(loc=0.6, scale=0.1, size=400)
    out = metrics.bootstrap_interval(values, n_boot=1000, seed=1)
    assert out["lo"] < out["mean"] < out["hi"]
    assert out["mean"] == pytest.approx(values.mean())
    # about 1.96 standard errors either side
    assert out["hi"] - out["lo"] == pytest.approx(2 * 1.96 * 0.1 / math.sqrt(400), rel=0.25)
    assert metrics.bootstrap_interval(values, seed=1) == metrics.bootstrap_interval(values, seed=1)


def test_bootstrap_interval_edge_cases():
    assert metrics.bootstrap_interval([]) == {"mean": None, "lo": None, "hi": None}
    constant = metrics.bootstrap_interval([0.5] * 20)
    assert constant["lo"] == constant["hi"] == constant["mean"] == 0.5


def test_bootstrap_diff_is_paired():
    rng = np.random.default_rng(2)
    base = rng.normal(size=300)
    better = base + 0.05  # always better by the same amount: the paired interval is a point
    out = metrics.bootstrap_diff_interval(better, base)
    assert out["lo"] == pytest.approx(0.05) and out["hi"] == pytest.approx(0.05)
    same = metrics.bootstrap_diff_interval(base, base)
    assert same["lo"] == same["hi"] == 0.0
    with pytest.raises(ValueError):
        metrics.bootstrap_diff_interval([1.0, 2.0], [1.0])

import numpy as np
import pytest

from nutrirec.models.taste import (
    RECENCY_DECAY,
    TASTE_BAND,
    VectorStore,
    apply_taste_band,
    taste_profile,
    taste_scores,
)


def store():
    return VectorStore(["a", "b", "c", "zero"], np.array([[1, 0], [0, 1], [3, 0], [0, 0]], dtype="float32"))


def test_profile_weights_the_newest_highest():
    profile = taste_profile(["a", "b"], store())  # a is newest
    expected = np.array([1.0, RECENCY_DECAY]) / np.linalg.norm([1.0, RECENCY_DECAY])
    assert profile == pytest.approx(expected)
    assert profile[0] > profile[1]


def test_profile_is_none_without_history_or_vectors():
    assert taste_profile([], store()) is None
    assert taste_profile(["a"], None) is None
    assert taste_profile(["unknown", "zero"], store()) is None


def test_scores_are_cosines():
    profile = taste_profile(["a"], store())
    assert taste_scores(profile, ["a", "b", "c", "zero", "nope"], store()) == [
        pytest.approx(1.0),
        pytest.approx(0.0),
        pytest.approx(1.0),
        None,
        None,
    ]
    assert taste_scores(None, ["a"], store()) == [None]


def test_band_reorders_only_close_scores():
    # range 1.0, band 0.02: the first two are within the band, the third is not
    order, moved = apply_taste_band([1.0, 0.99, 0.5, 0.0], [0.1, 0.9, 1.0, 1.0])
    assert order == [1, 0, 2, 3]
    assert moved == {0, 1}


def test_band_is_anchored_not_chained():
    # each neighbour is within the band of the next, but the ends are not: they must not swap
    scores = [1.0, 0.985, 0.97, 0.0]
    order, _ = apply_taste_band(scores, [0.0, 0.5, 1.0, 0.0])
    assert order.index(0) < order.index(2)
    assert order == [1, 0, 2, 3]


def test_no_taste_means_no_change():
    assert apply_taste_band([3.0, 2.0, 1.0], [None, None, None]) == ([0, 1, 2], set())
    assert apply_taste_band([], []) == ([], set())
    assert apply_taste_band([1.0], [0.5]) == ([0], set())


def test_equal_taste_keeps_the_order():
    order, moved = apply_taste_band([1.0, 1.0, 1.0], [0.3, 0.3, 0.3])
    assert order == [0, 1, 2] and moved == set()


@pytest.mark.parametrize("seed", range(200))
def test_band_never_moves_a_candidate_past_a_larger_gap(seed):
    rng = np.random.default_rng(seed)
    n = int(rng.integers(2, 60))
    # clustered scores, so plenty of pairs sit close to the band edge
    scores = np.sort(rng.choice([0.0, 0.5, 1.0], size=n) + rng.normal(scale=0.01, size=n))[::-1]
    taste = [None if rng.random() < 0.2 else float(rng.uniform(-1, 1)) for _ in range(n)]
    order, moved = apply_taste_band(list(scores), taste)
    assert sorted(order) == list(range(n))
    width = TASTE_BAND * (scores[0] - scores[-1])
    position = {index: place for place, index in enumerate(order)}
    for i in range(n):
        for j in range(i + 1, n):
            if position[j] < position[i]:  # j overtook i
                assert scores[i] - scores[j] <= width + 1e-12
    assert moved == {i for i in range(n) if position[i] != i}

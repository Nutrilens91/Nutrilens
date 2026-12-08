import numpy as np
import pytest

from helpers import make_catalogue
from nutrirec.data.catalogue import NUTRIENTS
from nutrirec.models import substitutes as sub


def test_top_neighbours_no_self_no_cross_kind_at_most_k():
    rng = np.random.default_rng(0)
    vecs = rng.normal(size=(120, 16))
    kinds = ["food" if i % 3 else "drink" for i in range(120)]
    out = sub.top_neighbours(vecs, kinds, k=50)
    assert len(out) == 120
    for i, found in enumerate(out):
        indices = [j for j, _ in found]
        assert i not in indices
        assert len(indices) == len(set(indices)) <= 50
        assert all(kinds[j] == kinds[i] for j in indices)
        sims = [s for _, s in found]
        assert sims == sorted(sims, reverse=True)
        assert all(np.isfinite(s) and -1.0 <= s <= 1.0 for s in sims)
    # 40 drinks: each has only 39 valid neighbours, and only those are returned
    assert all(len(out[i]) == 39 for i in range(120) if kinds[i] == "drink")
    assert all(len(out[i]) == 50 for i in range(120) if kinds[i] == "food")


def test_top_neighbours_matches_brute_force():
    rng = np.random.default_rng(1)
    vecs = rng.normal(size=(30, 5))
    unit = vecs / np.linalg.norm(vecs, axis=1, keepdims=True)
    out = sub.top_neighbours(vecs, ["food"] * 30, k=4)
    for i in range(30):
        sims = unit @ unit[i]
        sims[i] = -np.inf
        assert [j for j, _ in out[i]] == list(np.argsort(-sims)[:4])
        assert [s for _, s in out[i]] == pytest.approx(list(np.sort(sims)[::-1][:4]))


def test_top_neighbours_zero_vector_is_safe():
    vecs = np.array([[0.0, 0.0], [1.0, 0.0], [0.0, 1.0], [0.0, 0.0]])
    out = sub.top_neighbours(vecs, ["food"] * 4, k=50)
    assert [len(found) for found in out] == [3, 3, 3, 3]
    assert all(np.isfinite(s) for found in out for _, s in found)
    assert all(s == 0.0 for _, s in out[0])


def test_top_neighbours_ties_break_by_index_and_small_inputs():
    vecs = np.ones((6, 3))
    out = sub.top_neighbours(vecs, ["food"] * 6, k=2)
    assert [j for j, _ in out[0]] == [1, 2]
    assert [j for j, _ in out[5]] == [0, 1]
    assert sub.top_neighbours(np.ones((1, 3)), ["food"], k=5) == [[]]
    assert sub.top_neighbours(np.ones((2, 3)), ["food", "drink"], k=5) == [[], []]
    assert sub.top_neighbours(np.zeros((0, 3)), [], k=5) == []
    with pytest.raises(ValueError):
        sub.top_neighbours(np.ones((2, 3)), ["food"], k=5)


def test_nutrient_vector_shape_scaling_and_missing_flags():
    raw = sub.nutrient_matrix(
        [[100, 1, 0.5, 2, 0.1, 10, 3, 1], [400, 20, 9, None, 1.5, 50, 8, None], [250, 5, 2, 30, -1, 0, 0, 4]]
    )
    assert raw.shape == (3, len(NUTRIENTS)) and np.isnan(raw[1, 3]) and np.isnan(raw[2, 4])  # negative is missing
    scaler = sub.fit_scaler(raw)
    vectors = sub.nutrient_vectors(raw, scaler)
    assert vectors.shape == (3, 16)
    assert np.all(np.isfinite(vectors))
    assert list(vectors[1, 1::2]) == [0, 0, 0, 1, 0, 0, 0, 1]
    assert vectors[1, 6] == 0.0 and vectors[1, 14] == 0.0  # missing -> 0
    energy = np.log1p([100, 400, 250])
    assert vectors[:, 0] == pytest.approx((energy - energy.mean()) / energy.std())
    assert sub.nutrient_vectors(sub.nutrient_matrix([[None] * 8]), scaler)[0, 0::2] == pytest.approx(np.zeros(8))


def test_scaler_handles_constant_and_all_missing_columns(tmp_path):
    raw = sub.nutrient_matrix([[5, None, 1, 1, 1, 1, 1, 1], [5, None, 2, 2, 2, 2, 2, 2]])
    scaler = sub.fit_scaler(raw)
    assert scaler["std"][0] == 1.0 and scaler["std"][1] == 1.0 and scaler["mean"][1] == 0.0
    assert np.all(np.isfinite(sub.nutrient_vectors(raw, scaler)))
    sub.save_scaler(scaler, tmp_path)
    assert sub.load_scaler(tmp_path) == scaler


def test_joined_vector_is_two_normalised_parts():
    text = np.array([[3.0, 4.0], [0.0, 0.0]])
    nutrients = np.array([[0.0, 2.0, 0.0], [1.0, 0.0, 0.0]])
    joined = sub.joined_vectors(text, nutrients, 0.5)
    assert joined.shape == (2, 5)
    assert joined[0] == pytest.approx([0.6, 0.8, 0.0, 0.5, 0.0])
    assert joined[1] == pytest.approx([0.0, 0.0, 0.5, 0.0, 0.0])
    assert sub.joined_vectors(text, nutrients, 0.0)[:, 2:] == pytest.approx(np.zeros((2, 3)))


def test_category_recall_hand_case():
    # two tight clusters and one stray
    vecs = np.array([[1, 0], [0.99, 0.1], [0.98, 0.15], [0, 1], [0.1, 0.99], [0.7, 0.7]], dtype=float)
    categories = ["a", "a", "a", "b", "b", None]
    recall, n = sub.category_recall_at_k(vecs, categories, k=2)
    assert n == 5 and recall == pytest.approx(1.0)
    # wrong labels on purpose: product 3 is labelled 'a' but sits with the 'b' cluster
    recall, n = sub.category_recall_at_k(vecs, ["a", "a", "a", "a", "b", None], k=1, queries=[3])
    assert n == 1 and recall == 0.0
    assert sub.category_recall_at_k(vecs, [None] * 6) == (None, 0)
    assert sub.category_recall_at_k(vecs, ["a", "b", "c", "d", "e", "f"]) == (None, 0)


def test_pick_weight_prefers_the_part_that_carries_the_category():
    rng = np.random.default_rng(3)
    categories = ["a"] * 20 + ["b"] * 20
    text = rng.normal(size=(40, 6))  # noise
    nutrients = np.vstack([np.tile([1.0, 0.0], (20, 1)), np.tile([0.0, 1.0], (20, 1))]) + rng.normal(
        scale=0.05, size=(40, 2)
    )
    weight, grid = sub.pick_weight(text, nutrients, categories)
    assert set(grid) == {"0.0", "0.25", "0.5", "1.0"}
    assert weight == 1.0 and grid["1.0"] > grid["0.0"]


def test_tfidf_baseline_and_embedder_round_trip(tmp_path):
    pytest.importorskip("sklearn", reason="scikit-learn (train extra) is not installed")
    products = make_catalogue()
    names = [p.name for p in products]
    vectoriser = sub.fit_tfidf(names)
    assert vectoriser.analyzer == "char_wb" and vectoriser.ngram_range == (2, 4)
    recall, n = sub.category_recall_at_k(vectoriser.transform(names), [p.category_id for p in products], k=10)
    assert n == len(products) and recall > 0.6  # sparse input path; copies of one name share a category

    embedder = sub.TfidfEmbedder.fit(names, max_dims=16)
    vectors = embedder.encode(names)
    assert vectors.shape == (len(names), 16) and vectors.dtype == np.float32
    embedder.save(tmp_path)
    assert (tmp_path / "baseline.json").exists()
    loaded = sub.load_embedder(tmp_path)
    assert loaded.field == "name"
    assert loaded.encode(names) == pytest.approx(vectors, abs=1e-6)

    scaler = sub.fit_scaler(sub.nutrient_matrix([p.nutrients() for p in products]))
    joined = sub.product_vectors(loaded, products, scaler, 0.5)
    assert joined.shape == (len(products), 16 + 16) and np.all(np.isfinite(joined))


def test_stateless_embedder_fits_nothing():
    pytest.importorskip("sklearn", reason="scikit-learn (train extra) is not installed")
    embedder = sub.TfidfEmbedder.stateless(n_features=256)
    vectors = embedder.encode(["Tomato paste", "Tomato stew", "Malt drink"])
    assert vectors.shape == (3, 256)
    unit = sub.l2_normalise(vectors)
    assert unit[0] @ unit[1] > unit[0] @ unit[2]


def test_load_embedder_needs_a_model(tmp_path):
    with pytest.raises(FileNotFoundError):
        sub.load_embedder(tmp_path)

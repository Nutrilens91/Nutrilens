import csv
import dataclasses
import random

import numpy as np
import pytest

from helpers import DRINKS, FOODS, FakeConnection, make_catalogue
from nutrirec.jobs import nightly


def vectors_for_catalogue(products, seed=0, dims=12):
    rng = np.random.default_rng(seed)
    by_id = {p.id: rng.normal(size=dims).astype("float32") for p in sorted(products, key=lambda p: p.id)}
    return np.vstack([by_id[p.id] for p in products])


def test_build_rows_respects_every_table_constraint():
    products = make_catalogue(copies=6)
    rows = nightly.build_rows(products, vectors_for_catalogue(products), "substitutes-test.1")
    kind = {p.id: p.kind for p in products}
    assert rows
    assert len({(r[0], r[1]) for r in rows}) == len(rows)  # primary key
    per_product: dict[str, list] = {}
    for product_id, neighbour_id, similarity, rank, version in rows:
        assert product_id != neighbour_id
        assert kind[product_id] == kind[neighbour_id]
        assert -1.0 <= similarity <= 1.0
        assert 1 <= rank <= 50
        assert version == "substitutes-test.1"
        per_product.setdefault(product_id, []).append((rank, similarity, neighbour_id))
    n_food = sum(1 for p in products if p.kind == "food")
    n_drink = len(products) - n_food
    for product_id, found in per_product.items():
        assert [r for r, _, _ in found] == list(range(1, len(found) + 1))
        assert len(found) == min(50, (n_food if kind[product_id] == "food" else n_drink) - 1)
        keys = [(-s, n) for _, s, n in found]
        assert keys == sorted(keys)  # similarity descending, then neighbour id


def test_build_rows_is_deterministic_and_ignores_input_order():
    products = make_catalogue(copies=5)
    vectors = vectors_for_catalogue(products)
    first = nightly.build_rows(products, vectors, "v1")
    assert nightly.build_rows(products, vectors, "v1") == first
    order = list(range(len(products)))
    random.Random(4).shuffle(order)
    shuffled = nightly.build_rows([products[i] for i in order], vectors[order], "v1")
    assert shuffled == first


def test_build_rows_breaks_ties_by_neighbour_id_and_handles_zero_vectors():
    products = make_catalogue(copies=1)[:6]
    vectors = np.ones((6, 4), dtype="float32")
    vectors[2] = 0.0
    rows = nightly.build_rows(list(reversed(products)), vectors[::-1], "v1", k=3)
    first = [r for r in rows if r[0] == products[0].id]
    assert [r[1] for r in first] == [products[1].id, products[3].id, products[4].id]
    assert [r[2] for r in first] == [1.0, 1.0, 1.0]
    zero = [r for r in rows if r[0] == products[2].id]
    assert [r[2] for r in zero] == [0.0, 0.0, 0.0]
    assert all(np.isfinite(r[2]) for r in rows)


def test_build_rows_edge_cases():
    assert nightly.build_rows([], np.zeros((0, 0)), "v1") == []
    products = make_catalogue(copies=1)[:3]
    assert len(nightly.build_rows(products, np.eye(3), "v1", k=500)) == 6  # k is capped; only valid neighbours
    with pytest.raises(ValueError):
        nightly.build_rows(products, np.eye(2), "v1")
    with pytest.raises(ValueError):
        nightly.build_rows([products[0], products[0]], np.eye(2), "v1")


def test_only_changed_versions_are_encoded(tmp_path):
    products = make_catalogue(copies=2)
    calls: list[list[str]] = []

    def encode(changed):
        calls.append([p.id for p in changed])
        return np.vstack([np.full(4, float(int(p.id[2:])) + len(p.name), dtype="float32") for p in changed])

    vectors, encoded = nightly.vectors_for(products, nightly.load_cache(tmp_path, "v1"), encode)
    assert encoded == len(products) and len(calls) == 1
    nightly.save_cache(tmp_path, "v1", products, vectors)

    with np.load(tmp_path / "vectors.npz", allow_pickle=False) as data:  # the layout the service reads
        assert list(data["ids"]) == [p.id for p in products]
        assert data["vectors"].shape == (len(products), 4)

    again, encoded = nightly.vectors_for(products, nightly.load_cache(tmp_path, "v1"), encode)
    assert encoded == 0 and len(calls) == 1
    assert np.array_equal(again, vectors)

    changed = dataclasses.replace(products[3], version_id="11111111-1111-1111-1111-111111111111", name="New name")
    new = make_catalogue(copies=3)[-1]
    updated = [*products[:3], changed, *products[5:], new]  # one changed, one removed, one added
    third, encoded = nightly.vectors_for(updated, nightly.load_cache(tmp_path, "v1"), encode)
    assert encoded == 2 and sorted(calls[-1]) == sorted([changed.id, new.id])
    assert third.shape == (len(updated), 4)
    assert np.array_equal(third[0], vectors[0]) and not np.array_equal(third[3], vectors[3])

    assert nightly.load_cache(tmp_path, "another-model") == {}  # a cache never crosses model versions


def test_replace_neighbours_is_one_transaction_on_one_table():
    conn = FakeConnection()
    rows = [("a", "b", 0.5, 1, "v1"), ("b", "a", 0.5, 1, "v1")]
    nightly.replace_neighbours(conn, rows)
    assert [entry[0] for entry in conn.log] == ["begin", "execute", "executemany", "commit"]
    assert conn.log[1][1] == "DELETE FROM product_neighbours"
    assert conn.log[2][1].startswith("INSERT INTO product_neighbours (product_id, neighbour_id, similarity, rank, ")
    assert conn.log[2][2] == rows
    for statement in (nightly.SQL_DELETE, nightly.SQL_INSERT):
        assert "product_neighbours" in statement
        assert not any(t in statement for t in ("rec_models", "products ", "product_versions", "users"))

    empty = FakeConnection()
    nightly.replace_neighbours(empty, [])
    assert [entry[0] for entry in empty.log] == ["begin", "execute", "commit"]


def test_category_suggestions(tmp_path):
    products = make_catalogue(copies=4)
    # vectors that carry the category: one axis per (kind, category), read from the product name
    labels = sorted({(p.kind, p.name.rsplit(" ", 1)[0]) for p in products})
    full = {
        (kind, name): category for kind, items in (("food", FOODS), ("drink", DRINKS)) for name, category, _ in items
    }
    categories = sorted(set(full.values()))
    vectors = np.zeros((len(products), len(categories) + len(labels)), dtype="float32")
    for i, p in enumerate(products):
        key = (p.kind, p.name.rsplit(" ", 1)[0])
        vectors[i, categories.index(full[key])] = 1.0
        vectors[i, len(categories) + labels.index(key)] = 0.2
    suggestions = nightly.category_suggestions(products, vectors)
    uncategorised = [p for p in products if not p.categorised]
    assert uncategorised and len(suggestions) == len(uncategorised)
    for s, p in zip(suggestions, sorted(uncategorised, key=lambda p: p.id), strict=True):
        assert s["product_id"] == p.id
        assert s["suggested_category"] == full[(p.kind, p.name.rsplit(" ", 1)[0])]
        assert s["suggested_category"] != "uncategorised"
        assert 0 < s["vote_share"] <= 1 and s["neighbours"] <= 10 and s["votes"] <= s["neighbours"]
    assert nightly.category_suggestions(products, vectors) == suggestions

    path = tmp_path / "out" / "category-suggestions.csv"
    nightly.write_suggestions(path, suggestions)
    with open(path, newline="", encoding="utf-8") as fh:
        read = list(csv.DictReader(fh))
    assert [r["product_id"] for r in read] == [s["product_id"] for s in suggestions]
    assert list(read[0]) == ["product_id", "name", "kind", "suggested_category", "votes", "neighbours", "vote_share"]


def test_refresh_twice_with_a_baseline_model_writes_identical_rows(tmp_path):
    pytest.importorskip("sklearn", reason="scikit-learn (train extra) is not installed")
    from nutrirec.jobs.train_substitutes import run_baseline

    products = make_catalogue(copies=5)
    run_baseline(products, tmp_path, "substitutes-test.9")
    model_path = tmp_path / "substitutes-test.9"

    vectors, rows, encoded = nightly.refresh(products, model_path, "substitutes-test.9")
    assert encoded == len(products) and rows
    nightly.save_cache(model_path, "substitutes-test.9", products, vectors)

    vectors2, rows2, encoded2 = nightly.refresh(products, model_path, "substitutes-test.9")
    assert encoded2 == 0
    assert rows2 == rows
    assert np.array_equal(vectors2, vectors)

    # near-identical names should be each other's neighbours
    by_id = {p.id: p for p in products}
    top = {r[0]: r[1] for r in rows if r[3] == 1}
    same_base = sum(by_id[a].name.rsplit(" ", 1)[0] == by_id[b].name.rsplit(" ", 1)[0] for a, b in top.items())
    assert same_base / len(top) > 0.8

    # the service can read what the job saved
    from nutrirec.models.taste import VectorStore

    assert len(VectorStore.load(str(model_path / "vectors.npz"))) == len(products)

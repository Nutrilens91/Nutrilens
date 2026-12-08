"""Builders shared by the tests."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np

from nutrirec.data.catalogue import Product
from nutrirec.features.names import MONOTONE_UP, NAMES

SECRET = "test-secret-0123456789abcdef0123456789abcdef"
AUTH = {"Authorization": "Bearer " + SECRET}
ALPHABET = np.array(list("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-"))


def random_id(rng: np.random.Generator) -> str:
    return "".join(rng.choice(ALPHABET, size=int(rng.integers(2, 81))))


def random_features(rng: np.random.Generator, none_rate: float = 0.1) -> dict[str, float | None]:
    values = rng.normal(size=len(NAMES))
    return {n: (None if rng.random() < none_rate else float(v)) for n, v in zip(NAMES, values, strict=True)}


def rank_body(ids: list[str], rng: np.random.Generator, history: list[str] | None = None) -> dict:
    return {
        "scanned": {"id": "scanned-1", "kind": "food"},
        "profile": {"conditions": ["hypertension"]},
        "history": history or [],
        "candidates": [{"id": i, "features": random_features(rng)} for i in ids],
    }


def synthetic_ranking(n_queries: int, per_query: int, seed: int, signal: str = "score_delta"):
    """(X, grades, group). The grade follows one feature plus noise."""
    rng = np.random.default_rng(seed)
    X = rng.normal(size=(n_queries * per_query, len(NAMES)))
    X[rng.random(X.shape) < 0.05] = np.nan
    driver = np.nan_to_num(X[:, NAMES.index(signal)]) + 0.3 * rng.normal(size=X.shape[0])
    grades = np.digitize(driver, [-0.5, 0.4, 1.2]).astype(int)
    return X, grades, [per_query] * n_queries


def train_tiny_booster(seed: int = 7):
    """A small lambdarank model through LightGBM's native interface (no scikit-learn needed)."""
    import lightgbm as lgb

    X, y, group = synthetic_ranking(80, 10, seed)
    params = {
        "objective": "lambdarank",
        "num_leaves": 7,
        "min_data_in_leaf": 5,
        "learning_rate": 0.1,
        "monotone_constraints": [1 if n in MONOTONE_UP else 0 for n in NAMES],
        "verbose": -1,
        "seed": seed,
        "num_threads": 1,
    }
    return lgb.train(params, lgb.Dataset(X, y, group=group, feature_name=list(NAMES)), num_boost_round=25)


def write_judgments(path: Path, n_queries: int = 300, per_query: int = 8, seed: int = 3, signal: str = "score_delta"):
    X, grades, _ = synthetic_ranking(n_queries, per_query, seed, signal)
    with open(path, "w", encoding="utf-8") as fh:
        for row in range(X.shape[0]):
            q = row // per_query
            features = {n: (None if np.isnan(v) else float(v)) for n, v in zip(NAMES, X[row], strict=True)}
            line = {
                "query_id": f"q{q:04d}",
                "scanned_id": f"scan-{q:04d}",
                "candidate_id": f"cand-{row:05d}",
                "grade": int(grades[row]),
                "features": features,
            }
            fh.write(json.dumps(line) + "\n")
    return path


FOODS = [
    ("Golden Morn maize cereal", "cereals", "maize, sugar, soya, salt"),
    ("Corn flakes breakfast cereal", "cereals", "maize, sugar, malt, salt"),
    ("Oat porridge instant", "cereals", "oats, sugar"),
    ("Chocolate cereal balls", "cereals", "wheat, cocoa, sugar"),
    ("Tomato paste sachet", "sauces", "tomato, salt"),
    ("Tomato stew base", "sauces", "tomato, pepper, onion, oil"),
    ("Pepper sauce hot", "sauces", "pepper, oil, salt"),
    ("Salted peanuts roasted", "snacks", "peanuts, salt"),
    ("Plantain chips salted", "snacks", "plantain, palm oil, salt"),
    ("Chin chin crunchy snack", "snacks", "wheat flour, sugar, oil"),
]
DRINKS = [
    ("Orange juice drink", "juices", "water, orange, sugar"),
    ("Pineapple juice drink", "juices", "water, pineapple, sugar"),
    ("Malt drink classic", "malts", "water, malt, sugar"),
    ("Malt drink extra", "malts", "water, malt, sugar, caramel"),
]


def make_catalogue(copies: int = 4, seed: int = 5) -> list[Product]:
    """A small mixed catalogue: three sources, two kinds, a few uncategorised products."""
    rng = np.random.default_rng(seed)
    products: list[Product] = []
    n = 0
    for copy in range(copies):
        for kind, items in (("food", FOODS), ("drink", DRINKS)):
            for name, category, ingredients in items:
                source = ("nutrilens", "off", "foodinfo")[n % 3]
                values = [float(abs(v)) for v in rng.normal(loc=10, scale=5, size=8)]
                if n % 7 == 0:
                    values[7] = None  # type: ignore[call-overload]
                products.append(
                    Product(
                        id=f"p-{n:04d}",
                        version_id=f"00000000-0000-0000-0000-{n:012d}",
                        source=source,
                        category_id="uncategorised" if n % 11 == 5 else category,
                        kind=kind,
                        name=f"{name} {copy + 1}",
                        brand="Brand",
                        ingredients_text=ingredients,
                        energy_kcal=values[0] * 20,
                        fat_g=values[1],
                        saturates_g=values[2] / 2,
                        sugars_g=values[3],
                        salt_g=values[4] / 10,
                        carbs_g=values[5] * 3,
                        protein_g=values[6],
                        fibre_g=values[7],
                    )
                )
                n += 1
    return products


class FakeCursor:
    def __init__(self, log: list, rows: list | None = None) -> None:
        self.log = log
        self.rows = rows or []

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, sql, params=None):
        self.log.append(("execute", sql, params))

    def executemany(self, sql, rows):
        self.log.append(("executemany", sql, list(rows)))

    def fetchone(self):
        return self.rows[0] if self.rows else None

    def fetchall(self):
        return list(self.rows)


class FakeTransaction:
    def __init__(self, log: list) -> None:
        self.log = log

    def __enter__(self):
        self.log.append(("begin",))
        return self

    def __exit__(self, exc_type, *exc):
        self.log.append(("rollback",) if exc_type else ("commit",))
        return False


class FakeConnection:
    """Records what would be sent to Postgres."""

    def __init__(self, rows: list | None = None) -> None:
        self.log: list = []
        self.rows = rows

    def cursor(self):
        return FakeCursor(self.log, self.rows)

    def transaction(self):
        return FakeTransaction(self.log)

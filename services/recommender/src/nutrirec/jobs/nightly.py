"""Nightly job: refresh ``product_neighbours`` and write category suggestions.

    python -m nutrirec.jobs.nightly [--version substitutes-2026.12.1]

Reads the live catalogue with DATABASE_URL_JOBS, encodes only products whose current version changed since
the last run, and replaces the contents of ``product_neighbours`` in one transaction. It writes to no other
table and calls no outside service. Category suggestions go to a CSV for a person to review; nothing is filed.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
from collections import defaultdict
from collections.abc import Callable, Sequence
from pathlib import Path

import numpy as np

from nutrirec.data.catalogue import Product, load_live_products
from nutrirec.db import connect, jobs_url, read_live_versions, valid_version
from nutrirec.models.substitutes import (
    DEFAULT_WEIGHT,
    TOP_K,
    l2_normalise,
    load_embedder,
    load_scaler,
    product_vectors,
    top_neighbours,
)

VECTORS_FILE = "vectors.npz"
INDEX_FILE = "vectors.index.json"
SUGGESTIONS_FILE = "category-suggestions.csv"
SUGGESTION_NEIGHBOURS = 10

SQL_DELETE = "DELETE FROM product_neighbours"
SQL_INSERT = (
    "INSERT INTO product_neighbours (product_id, neighbour_id, similarity, rank, model_version) "
    "VALUES (%s, %s, %s, %s, %s)"
)

Row = tuple[str, str, float, int, str]
Cache = dict[tuple[str, str], np.ndarray]


# ----------------------------------------------------------------------------------------------------------------------
# Vector cache: keyed by product id + version id
# ----------------------------------------------------------------------------------------------------------------------


def load_cache(model_path: str | Path, model_version: str) -> Cache:
    """Vectors from the last run, or an empty cache when there is none or it belongs to another model."""
    model_path = Path(model_path)
    try:
        index = json.loads((model_path / INDEX_FILE).read_text(encoding="utf-8"))
        if index.get("model_version") != model_version:
            return {}
        with np.load(model_path / VECTORS_FILE, allow_pickle=False) as data:
            ids = [str(i) for i in data["ids"]]
            vectors = np.asarray(data["vectors"], dtype=np.float32)
        versions = index["versions"]
        return {(pid, str(versions[pid])): vectors[i] for i, pid in enumerate(ids) if pid in versions}
    except (OSError, ValueError, KeyError):
        return {}


def save_cache(model_path: str | Path, model_version: str, products: Sequence[Product], vectors: np.ndarray) -> None:
    """``vectors.npz`` (arrays ``ids`` and ``vectors``; the service reads it) and the small json index."""
    model_path = Path(model_path)
    model_path.mkdir(parents=True, exist_ok=True)
    tmp = model_path / "vectors.tmp.npz"
    np.savez(tmp, ids=np.array([p.id for p in products], dtype=str), vectors=np.asarray(vectors, dtype=np.float32))
    os.replace(tmp, model_path / VECTORS_FILE)
    index = {"model_version": model_version, "versions": {p.id: p.version_id for p in products}}
    tmp_index = model_path / (INDEX_FILE + ".tmp")
    tmp_index.write_text(json.dumps(index), encoding="utf-8")
    os.replace(tmp_index, model_path / INDEX_FILE)


def vectors_for(
    products: Sequence[Product], cache: Cache, encode: Callable[[list[Product]], np.ndarray]
) -> tuple[np.ndarray, int]:
    """One vector per product: from the cache when its version is unchanged, freshly encoded otherwise.

    Returns (matrix aligned with ``products``, number of products that were encoded).
    """
    changed = [p for p in products if (p.id, p.version_id) not in cache]
    fresh: dict[str, np.ndarray] = {}
    if changed:
        encoded = np.asarray(encode(changed), dtype=np.float32)
        if encoded.shape[0] != len(changed):
            raise ValueError("the encoder returned a different number of vectors than products")
        fresh = {p.id: encoded[i] for i, p in enumerate(changed)}
    rows = [fresh[p.id] if p.id in fresh else cache[(p.id, p.version_id)] for p in products]
    if not rows:
        return np.zeros((0, 0), dtype=np.float32), 0
    if len({r.shape for r in rows}) != 1:
        raise ValueError("cached and new vectors have different sizes; delete the vector cache and run again")
    return np.vstack(rows).astype(np.float32), len(changed)


# ----------------------------------------------------------------------------------------------------------------------
# Pure core
# ----------------------------------------------------------------------------------------------------------------------


def build_rows(products: Sequence[Product], vectors: np.ndarray, model_version: str, k: int = TOP_K) -> list[Row]:
    """Rows for product_neighbours: (product_id, neighbour_id, similarity, rank, model_version).

    Same kind only, never a self-pair, at most ``k`` (and never more than 50) per product, rank from 1.
    Similarity is clamped into [-1, 1] and rounded to 6 places; pairs without a finite similarity are skipped.
    Order within a product: similarity descending, then neighbour id. The input order does not matter, so two
    runs over the same catalogue give identical rows.
    """
    if len(products) != (vectors.shape[0] if len(products) else 0):
        raise ValueError("one vector per product is required")
    if len({p.id for p in products}) != len(products):
        raise ValueError("duplicate product ids")
    k = max(0, min(int(k), 50))
    order = sorted(range(len(products)), key=lambda i: products[i].id)
    if not order or k == 0:
        return []
    ordered = [products[i] for i in order]
    neighbours = top_neighbours(np.asarray(vectors, dtype=float)[order], [p.kind for p in ordered], k)
    rows: list[Row] = []
    for i, found in enumerate(neighbours):
        cleaned: list[tuple[float, str]] = []
        for j, similarity in found:
            if j == i or not np.isfinite(similarity) or ordered[j].kind != ordered[i].kind:
                continue
            cleaned.append((round(min(1.0, max(-1.0, float(similarity))), 6), ordered[j].id))
        cleaned.sort(key=lambda pair: (-pair[0], pair[1]))
        for rank, (similarity, neighbour_id) in enumerate(cleaned[:k], start=1):
            rows.append((ordered[i].id, neighbour_id, similarity, rank, model_version))
    return rows


def category_suggestions(
    products: Sequence[Product], vectors: np.ndarray, k: int = SUGGESTION_NEIGHBOURS
) -> list[dict[str, object]]:
    """For each uncategorised product: the category most of its k nearest categorised neighbours share."""
    order = sorted(range(len(products)), key=lambda i: products[i].id)
    ordered = [products[i] for i in order]
    if not ordered:
        return []
    unit = l2_normalise(np.asarray(vectors, dtype=float)[order])
    out: list[dict[str, object]] = []
    for i, p in enumerate(ordered):
        if p.categorised:
            continue
        pool = [j for j, q in enumerate(ordered) if q.categorised and q.kind == p.kind]
        if not pool:
            continue
        sims = np.nan_to_num(unit[pool] @ unit[i], nan=0.0)
        nearest = sorted(range(len(pool)), key=lambda n: (-float(sims[n]), ordered[pool[n]].id))[:k]
        votes: dict[str, int] = defaultdict(int)
        weight: dict[str, float] = defaultdict(float)
        for n in nearest:
            category = str(ordered[pool[n]].category_id)
            votes[category] += 1
            weight[category] += float(sims[n])
        best = min(votes, key=lambda c: (-votes[c], -weight[c], c))
        out.append(
            {
                "product_id": p.id,
                "name": p.name,
                "kind": p.kind,
                "suggested_category": best,
                "votes": votes[best],
                "neighbours": len(nearest),
                "vote_share": round(votes[best] / len(nearest), 3),
            }
        )
    return out


def write_suggestions(path: str | Path, suggestions: Sequence[dict[str, object]]) -> None:
    columns = ["product_id", "name", "kind", "suggested_category", "votes", "neighbours", "vote_share"]
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=columns)
        writer.writeheader()
        writer.writerows(suggestions)


# ----------------------------------------------------------------------------------------------------------------------
# Database
# ----------------------------------------------------------------------------------------------------------------------


def replace_neighbours(conn, rows: Sequence[Row]) -> None:
    """Delete everything and insert the new rows, in ONE transaction. Touches product_neighbours only."""
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(SQL_DELETE)
        if rows:
            cur.executemany(SQL_INSERT, rows)


# ----------------------------------------------------------------------------------------------------------------------
# Entry point
# ----------------------------------------------------------------------------------------------------------------------


def refresh(
    products: Sequence[Product], model_path: str | Path, model_version: str, k: int = TOP_K
) -> tuple[np.ndarray, list[Row], int]:
    """Vectors (cached where possible), neighbour rows and the number of products encoded. No database access."""
    model_path = Path(model_path)
    cache = load_cache(model_path, model_version)

    def encode(changed: list[Product]) -> np.ndarray:
        scaler = load_scaler(model_path)
        weight = float(scaler.get("nutrient_weight", DEFAULT_WEIGHT))
        return product_vectors(load_embedder(model_path), changed, scaler, weight)

    vectors, encoded = vectors_for(products, cache, encode)
    return vectors, build_rows(products, vectors, model_version, k), encoded


def run(model_dir: str | Path, version: str | None = None, allow_empty: bool = False) -> int:
    url = jobs_url()
    with connect(url) as conn:
        products = load_live_products(conn)
        version = version or read_live_versions(conn).get("substitutes")
    if not version:
        raise SystemExit("No live substitutes model in rec_models. Train one and promote it, or pass --version.")
    if not valid_version(version):
        raise SystemExit(f"Unsafe model version name: {version!r}")
    model_path = Path(model_dir) / version
    if not model_path.is_dir():
        raise SystemExit(f"Model directory not found: {model_path}")

    vectors, rows, encoded = refresh(products, model_path, version)
    if not rows and not allow_empty:
        raise SystemExit(
            f"Refusing to empty product_neighbours: {len(products)} live products gave no neighbour rows. "
            "Pass --allow-empty if that is intended."
        )
    with connect(url) as conn:
        replace_neighbours(conn, rows)
    save_cache(model_path, version, products, vectors)
    suggestions = category_suggestions(products, vectors)
    write_suggestions(Path(model_dir) / SUGGESTIONS_FILE, suggestions)
    print(
        f"{version}: {len(products)} live products, {encoded} encoded, {len(products) - encoded} from cache, "
        f"{len(rows)} neighbour rows written, {len(suggestions)} category suggestions "
        f"in {Path(model_dir) / SUGGESTIONS_FILE}."
    )
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--version", help="substitutes model version (default: the live one in rec_models)")
    parser.add_argument("--model-dir", default=os.environ.get("MODEL_DIR", "./artifacts"))
    parser.add_argument("--allow-empty", action="store_true", help="allow a run that writes no neighbour rows")
    args = parser.parse_args(argv)
    return run(args.model_dir, args.version, args.allow_empty)


if __name__ == "__main__":
    raise SystemExit(main())

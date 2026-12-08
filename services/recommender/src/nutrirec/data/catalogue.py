"""Live products from Postgres. Read-only: this module never writes and never calls an outside API."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Iterable
from dataclasses import asdict, dataclass, fields
from pathlib import Path

UNCATEGORISED = "uncategorised"
SOURCE_FOODINFO = "foodinfo"
FOODINFO_TEST_SHARE = 0.20

NUTRIENTS: tuple[str, ...] = (
    "energy_kcal",
    "fat_g",
    "saturates_g",
    "sugars_g",
    "salt_g",
    "carbs_g",
    "protein_g",
    "fibre_g",
)


@dataclass(frozen=True)
class Product:
    id: str
    version_id: str
    source: str
    category_id: str | None
    kind: str
    name: str
    brand: str | None = None
    ingredients_text: str | None = None
    energy_kcal: float | None = None
    fat_g: float | None = None
    saturates_g: float | None = None
    sugars_g: float | None = None
    salt_g: float | None = None
    carbs_g: float | None = None
    protein_g: float | None = None
    fibre_g: float | None = None

    @property
    def categorised(self) -> bool:
        return bool(self.category_id) and self.category_id != UNCATEGORISED

    def nutrients(self) -> list[float | None]:
        return [getattr(self, n) for n in NUTRIENTS]


_COLUMNS = [f.name for f in fields(Product)]

# The definition of a live product is fixed by the app; keep it in one place.
# The category is the current version's, as in the app's results (apps/web/src/server/catalogue.ts).
LIVE_SQL = """
SELECT p.id, v.id::text AS version_id, p.source, COALESCE(v.category_id, p.category_id) AS category_id,
       v.kind, v.name, v.brand, v.ingredients_text,
       v.energy_kcal, v.fat_g, v.saturates_g, v.sugars_g, v.salt_g, v.carbs_g, v.protein_g, v.fibre_g
FROM products p
JOIN product_versions v ON v.id = p.current_version_id
WHERE p.merged_into_id IS NULL
  AND p.status IN ('verified', 'unverified')
  AND p.is_demo = false
ORDER BY p.id
""".strip()


def _row_to_product(row: Iterable[object]) -> Product:
    values = dict(zip(_COLUMNS, row, strict=True))
    for n in NUTRIENTS:
        values[n] = None if values[n] is None else float(values[n])  # type: ignore[arg-type]
    values["id"] = str(values["id"])
    values["version_id"] = str(values["version_id"])
    values["name"] = str(values["name"] or "")
    values["kind"] = str(values["kind"] or "food")
    return Product(**values)  # type: ignore[arg-type]


def load_live_products(conn) -> list[Product]:
    """Every live product with its current version, ordered by id."""
    with conn.cursor() as cur:
        cur.execute(LIVE_SQL)
        return [_row_to_product(row) for row in cur.fetchall()]


def hash_fraction(key: str, salt: str = "") -> float:
    """Deterministic number in [0, 1) from a string. Stable across runs, machines and Python versions."""
    digest = hashlib.sha256(f"{salt}:{key}".encode()).digest()
    return int.from_bytes(digest[:8], "big") / 2**64


def is_foodinfo_test(product: Product) -> bool:
    """True for the 20% of categorised Foodinfo products held out as the Foodinfo test set."""
    return (
        product.source == SOURCE_FOODINFO
        and product.categorised
        and hash_fraction(product.id, "foodinfo-test") < FOODINFO_TEST_SHARE
    )


def split_foodinfo(products: Iterable[Product]) -> tuple[list[Product], list[Product]]:
    """(rest, foodinfo_test). The test set never takes part in fitting anything."""
    rest: list[Product] = []
    test: list[Product] = []
    for p in products:
        (test if is_foodinfo_test(p) else rest).append(p)
    return rest, test


def dump_jsonl(products: Iterable[Product], path: str | Path) -> None:
    with open(path, "w", encoding="utf-8") as fh:
        for p in products:
            fh.write(json.dumps(asdict(p), ensure_ascii=False) + "\n")


def load_jsonl(path: str | Path) -> list[Product]:
    """Products from a JSON Lines export (same fields as ``Product``). For offline runs and tests."""
    out: list[Product] = []
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            if line.strip():
                raw = json.loads(line)
                out.append(Product(**{k: raw.get(k) for k in _COLUMNS if k in raw}))
    return sorted(out, key=lambda p: p.id)

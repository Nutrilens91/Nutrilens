"""Open Food Facts Parquet -> training texts and positive pairs.

The export's column shapes differ between releases, so nothing is assumed: the file is DESCRIBEd first and
the extraction SQL is built from the shapes found. Open Food Facts data is under the ODbL (attribution,
share-alike); a model trained on it must say so in its model card.

duckdb and pandas are imported lazily: the serving image does not have them.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from typing import Any

from nutrirec.data.catalogue import hash_fraction

OFF_TEST_SHARE = 0.05
MAX_INGREDIENTS = 8
MIN_CATEGORY_SIZE = 5
MAX_CATEGORY_SIZE = 5000
DEFAULT_PAIRS = 100_000

# our column -> Open Food Facts nutriment name
OFF_NUTRIENTS: dict[str, str] = {
    "energy_kcal": "energy-kcal",
    "fat_g": "fat",
    "saturates_g": "saturated-fat",
    "sugars_g": "sugars",
    "salt_g": "salt",
    "carbs_g": "carbohydrates",
    "protein_g": "proteins",
    "fibre_g": "fiber",
}
REQUIRED_NUTRIENTS = ("energy_kcal", "sugars_g", "salt_g")


class OffSchemaError(ValueError):
    """The parquet file does not have a column shape this loader understands."""


# ----------------------------------------------------------------------------------------------------------------------
# Pure text helpers
# ----------------------------------------------------------------------------------------------------------------------

_SPLIT_RE = re.compile(r"[,;]")
_PAREN_RE = re.compile(r"\([^()]*\)|\[[^\[\]]*\]")
_SPACE_RE = re.compile(r"\s+")


def split_ingredients(text: str | None) -> list[str]:
    """An ingredients statement as a list, in label order. Bracketed sub-lists and percentages are dropped."""
    if not text:
        return []
    flat = str(text)
    for _ in range(4):  # nested brackets, a few levels deep
        flat, n = _PAREN_RE.subn(" ", flat)
        if n == 0:
            break
    out: list[str] = []
    for piece in _SPLIT_RE.split(flat):
        piece = re.sub(r"\d+([.,]\d+)?\s*%", " ", piece)
        piece = _SPACE_RE.sub(" ", piece).strip(" .:*_-").lower()
        if piece:
            out.append(piece)
    return out


def training_text(name: str | None, ingredients: Sequence[str] | str | None = None) -> str:
    """Name, then the first eight ingredients. The brand is deliberately left out."""
    if isinstance(ingredients, str):
        ingredients = split_ingredients(ingredients)
    parts = [_SPACE_RE.sub(" ", str(name or "")).strip()]
    parts.extend(str(i).strip() for i in list(ingredients or [])[:MAX_INGREDIENTS] if str(i).strip())
    return ", ".join(p for p in parts if p)


def is_off_test(product_id: str, share: float = OFF_TEST_SHARE) -> bool:
    """Deterministic 5% hold-out by product id."""
    return hash_fraction(str(product_id), "off-test") < share


def is_off_validation(product_id: str, share: float = OFF_TEST_SHARE) -> bool:
    """A second, disjoint slice of the training side, used only to pick the nutrient weight."""
    return (not is_off_test(product_id)) and hash_fraction(str(product_id), "off-val") < share


# ----------------------------------------------------------------------------------------------------------------------
# Pure frame helpers (pandas frames with columns id, name, ingredients_text, category, nutrients)
# ----------------------------------------------------------------------------------------------------------------------


def add_text(df):
    """Adds the ``text`` column."""
    out = df.copy()
    ingredients = out["ingredients_text"] if "ingredients_text" in out.columns else [None] * len(out)
    out["text"] = [
        training_text(n, i if isinstance(i, str) else None) for n, i in zip(out["name"], ingredients, strict=True)
    ]
    return out


def split_frame(df, share: float = OFF_TEST_SHARE):
    """(train, test) by product id. A product is in exactly one of them, the same one every run."""
    mask = df["id"].map(lambda i: is_off_test(i, share)).astype(bool)
    return df[~mask].reset_index(drop=True), df[mask].reset_index(drop=True)


def build_pairs(
    df,
    n_pairs: int = DEFAULT_PAIRS,
    seed: int = 7,
    min_size: int = MIN_CATEGORY_SIZE,
    max_size: int = MAX_CATEGORY_SIZE,
) -> list[tuple[str, str]]:
    """Positive pairs: two different products that share the same deepest category tag.

    Only categories with ``min_size`` to ``max_size`` products are used. Categories are drawn in proportion to
    their size. Same seed and same frame give the same pairs.
    """
    import numpy as np

    if "text" not in df.columns:
        df = add_text(df)
    ordered = df.sort_values("id", kind="stable")
    texts = ordered["text"].to_numpy()
    groups: list[np.ndarray] = []
    for _, positions in sorted(ordered.groupby("category", sort=True).indices.items()):
        if min_size <= len(positions) <= max_size:
            groups.append(np.asarray(positions))
    if not groups or n_pairs <= 0:
        return []
    rng = np.random.default_rng(seed)
    sizes = np.array([len(g) for g in groups], dtype=float)
    picks = rng.choice(len(groups), size=n_pairs, p=sizes / sizes.sum())
    pairs: list[tuple[str, str]] = []
    for g in picks:
        members = groups[int(g)]
        a = int(rng.integers(0, len(members)))
        b = (a + int(rng.integers(1, len(members)))) % len(members)  # never equal to a
        pairs.append((str(texts[members[a]]), str(texts[members[b]])))
    return pairs


# ----------------------------------------------------------------------------------------------------------------------
# DuckDB extraction
# ----------------------------------------------------------------------------------------------------------------------


def _sql_str(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def _q(identifier: str) -> str:
    return '"' + identifier.replace('"', '""') + '"'


def _shape(column_type: str) -> str:
    """One of: text, list_text, list_struct, other."""
    t = column_type.strip().upper()
    if t in ("VARCHAR", "TEXT", "STRING"):
        return "text"
    if t in ("VARCHAR[]", "TEXT[]", "STRING[]"):
        return "list_text"
    if t.startswith("STRUCT(") and t.endswith("[]"):
        return "list_struct"
    return "other"


def _has_field(column_type: str, field: str) -> bool:
    return re.search(r'(?:\(|,\s*)"?' + re.escape(field) + r'"?\s', column_type, flags=re.IGNORECASE) is not None


def _lang_text_expr(column: str, column_type: str) -> str | None:
    """SQL for a column that is either plain text or a list of {lang, text} structs."""
    shape = _shape(column_type)
    c = _q(column)
    if shape == "text":
        return f"NULLIF(TRIM({c}), '')"
    if shape == "list_struct" and _has_field(column_type, "text"):
        first = f'NULLIF(TRIM({c}[1]."text"), \'\')'
        if _has_field(column_type, "lang"):
            return f"COALESCE(NULLIF(TRIM([x.\"text\" FOR x IN {c} IF x.lang = 'main'][1]), ''), {first})"
        return first
    return None


def describe_parquet(con: Any, path: str) -> dict[str, str]:
    rows = con.execute(f"DESCRIBE SELECT * FROM read_parquet({_sql_str(path)})").fetchall()
    return {str(r[0]): str(r[1]) for r in rows}


def build_select_sql(schema: dict[str, str], path: str, limit: int | None = None) -> str:
    """The extraction query for the column shapes in ``schema``. Raises OffSchemaError naming the columns found."""

    def fail(what: str) -> OffSchemaError:
        found = ", ".join(f"{k} {v}" for k, v in sorted(schema.items()))
        return OffSchemaError(f"Open Food Facts parquet: {what}. Columns found: {found}")

    if "code" not in schema:
        raise fail("no 'code' column to use as the product id")

    if "product_name" not in schema:
        raise fail("no 'product_name' column")
    name_expr = _lang_text_expr("product_name", schema["product_name"])
    if name_expr is None:
        raise fail(f"'product_name' has an unsupported type ({schema['product_name']})")

    ingredients_expr = "NULL"
    for column in ("ingredients_text", "ingredients"):
        if column not in schema:
            continue
        expr = _lang_text_expr(column, schema[column])
        if expr is not None and column == "ingredients" and _shape(schema[column]) == "list_struct":
            if not _has_field(schema[column], "lang"):
                # A parsed ingredient list: one struct per ingredient, in label order.
                expr = f"array_to_string([x.\"text\" FOR x IN {_q(column)}], ', ')"
        if expr is not None:
            ingredients_expr = expr
            break

    if "categories_tags" not in schema:
        raise fail("no 'categories_tags' column")
    tags_shape = _shape(schema["categories_tags"])
    if tags_shape == "list_text":
        category_expr = 'NULLIF(TRIM("categories_tags"[-1]), \'\')'
    elif tags_shape == "text":
        category_expr = "NULLIF(TRIM(string_split(\"categories_tags\", ',')[-1]), '')"
    else:
        raise fail(f"'categories_tags' has an unsupported type ({schema['categories_tags']})")

    nutrient_exprs: dict[str, str] = {}
    nutriments_type = schema.get("nutriments", "")
    nested = (
        _shape(nutriments_type) == "list_struct"
        and _has_field(nutriments_type, "name")
        and _has_field(nutriments_type, "100g")
    )
    for ours, theirs in OFF_NUTRIENTS.items():
        flat = f"{theirs}_100g"
        if nested:
            nutrient_exprs[ours] = (
                f'TRY_CAST([x."100g" FOR x IN "nutriments" IF x."name" = {_sql_str(theirs)}][1] AS DOUBLE)'
            )
        elif flat in schema:
            nutrient_exprs[ours] = f"TRY_CAST({_q(flat)} AS DOUBLE)"
        elif ours in REQUIRED_NUTRIENTS:
            raise fail(
                f"cannot find nutrient '{theirs}': expected a 'nutriments' list of structs with 'name' and '100g' "
                f"fields, or a flat '{flat}' column"
            )
        else:
            nutrient_exprs[ours] = "CAST(NULL AS DOUBLE)"

    columns = ",\n         ".join(f"{expr} AS {ours}" for ours, expr in nutrient_exprs.items())
    required = " AND ".join(f"{n} IS NOT NULL" for n in REQUIRED_NUTRIENTS)
    sql = f"""
SELECT * FROM (
  SELECT CAST("code" AS VARCHAR) AS id,
         {name_expr} AS name,
         {ingredients_expr} AS ingredients_text,
         {category_expr} AS category,
         {columns}
  FROM read_parquet({_sql_str(path)})
) t
WHERE id IS NOT NULL AND name IS NOT NULL AND category IS NOT NULL AND {required}
""".strip()
    if limit is not None:
        sql += f"\nLIMIT {int(limit)}"
    return sql


def load_off(path: str, limit: int | None = None):
    """Products with a name, a category tag and at least energy, sugars and salt, as a pandas frame.

    Columns: id, name, ingredients_text, category (deepest tag), the eight nutrients, text.
    """
    import duckdb

    con = duckdb.connect()
    try:
        schema = describe_parquet(con, path)
        df = con.execute(build_select_sql(schema, path, limit)).df()
    finally:
        con.close()
    df = df.drop_duplicates("id", keep="first").sort_values("id", kind="stable").reset_index(drop=True)
    return add_text(df)

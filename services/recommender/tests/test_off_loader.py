import pytest

from nutrirec.data import off_loader
from nutrirec.data.off_loader import OffSchemaError, build_select_sql, split_ingredients, training_text


def test_split_ingredients():
    text = "Maize (65%), Sugar, Soya [soya lecithin (E322)], Salt 2.5%; Vitamins (A, B1), * Iron."
    assert split_ingredients(text) == ["maize", "sugar", "soya", "salt", "vitamins", "iron"]
    assert split_ingredients(None) == [] and split_ingredients("") == []


def test_training_text_is_name_then_first_eight_ingredients_without_brand():
    ingredients = [f"ing{i}" for i in range(12)]
    text = training_text("  Golden   Morn ", ingredients)
    assert text == "Golden Morn, " + ", ".join(ingredients[:8])
    assert training_text("Milk", None) == "Milk"
    assert training_text("Milk", "milk, vitamin d") == "Milk, milk, vitamin d"
    assert training_text(None, ["a"]) == "a"


def test_test_split_is_deterministic_and_about_five_percent():
    ids = [f"{i:013d}" for i in range(20000)]
    flags = [off_loader.is_off_test(i) for i in ids]
    assert flags == [off_loader.is_off_test(i) for i in ids]
    assert 0.04 < sum(flags) / len(flags) < 0.06
    validation = [off_loader.is_off_validation(i) for i in ids]
    assert not any(t and v for t, v in zip(flags, validation, strict=True))
    assert 0.035 < sum(validation) / len(validation) < 0.06


def frame(n_per_category=(3, 5, 8, 40), seed=0):
    pd = pytest.importorskip("pandas", reason="pandas (train extra) is not installed")
    rows = []
    for c, size in enumerate(n_per_category):
        for i in range(size):
            rows.append(
                {
                    "id": f"{c:02d}{i:05d}",
                    "name": f"product {c}-{i}",
                    "ingredients_text": "water, sugar",
                    "category": f"en:cat-{c}",
                    "energy_kcal": 100.0,
                    "sugars_g": 5.0,
                    "salt_g": 0.1,
                }
            )
    return pd.DataFrame(rows)


def test_split_frame_keeps_each_product_on_one_side():
    df = frame((500, 500))
    train, test = off_loader.split_frame(df)
    assert len(train) + len(test) == len(df)
    assert not set(train["id"]) & set(test["id"])
    assert all(off_loader.is_off_test(i) for i in test["id"])
    again_train, again_test = off_loader.split_frame(df.sample(frac=1.0, random_state=1))
    assert set(again_test["id"]) == set(test["id"])
    assert 20 < len(test) < 85


def test_build_pairs_same_category_sized_categories_only_and_seeded():
    df = off_loader.add_text(frame((3, 5, 8, 40)))
    category = dict(zip(df["text"], df["category"], strict=True))
    pairs = off_loader.build_pairs(df, n_pairs=500, seed=7, min_size=5, max_size=10)
    assert len(pairs) == 500
    for a, b in pairs:
        assert a != b
        assert category[a] == category[b]
        assert category[a] in ("en:cat-1", "en:cat-2")  # 3 is too small, 40 is too big
    assert off_loader.build_pairs(df, n_pairs=500, seed=7, min_size=5, max_size=10) == pairs
    assert (
        off_loader.build_pairs(df.sample(frac=1.0, random_state=3), n_pairs=500, seed=7, min_size=5, max_size=10)
        == pairs
    )
    assert off_loader.build_pairs(df, n_pairs=500, seed=8, min_size=5, max_size=10) != pairs
    assert off_loader.build_pairs(df, n_pairs=10, min_size=100) == []
    # default limits: 5 to 5,000 products
    used = {category[a] for a, _ in off_loader.build_pairs(df, n_pairs=300)}
    assert used == {"en:cat-1", "en:cat-2", "en:cat-3"}


NESTED_SCHEMA = {
    "code": "VARCHAR",
    "product_name": 'STRUCT(lang VARCHAR, "text" VARCHAR)[]',
    "ingredients_text": 'STRUCT(lang VARCHAR, "text" VARCHAR)[]',
    "categories_tags": "VARCHAR[]",
    "nutriments": 'STRUCT("name" VARCHAR, "value" FLOAT, "100g" FLOAT, serving FLOAT, unit VARCHAR)[]',
}


def test_sql_builder_adapts_to_shapes_and_names_the_columns_on_failure():
    nested = build_select_sql(NESTED_SCHEMA, "x.parquet")
    assert "IF x.lang = 'main'" in nested and '"categories_tags"[-1]' in nested and "'energy-kcal'" in nested
    flat = build_select_sql(
        {
            "code": "VARCHAR",
            "product_name": "VARCHAR",
            "categories_tags": "VARCHAR",
            "energy-kcal_100g": "DOUBLE",
            "sugars_100g": "DOUBLE",
            "salt_100g": "DOUBLE",
        },
        "it's.parquet",
        limit=10,
    )
    assert "string_split" in flat and '"energy-kcal_100g"' in flat and "'it''s.parquet'" in flat and "LIMIT 10" in flat
    assert "CAST(NULL AS DOUBLE) AS fibre_g" in flat

    with pytest.raises(OffSchemaError, match="Columns found: .*brands VARCHAR"):
        build_select_sql({"brands": "VARCHAR", "code": "VARCHAR"}, "x.parquet")
    with pytest.raises(OffSchemaError, match="no 'code' column"):
        build_select_sql({k: v for k, v in NESTED_SCHEMA.items() if k != "code"}, "x.parquet")
    with pytest.raises(OffSchemaError, match="unsupported type"):
        build_select_sql({**NESTED_SCHEMA, "product_name": "INTEGER"}, "x.parquet")
    with pytest.raises(OffSchemaError, match="categories_tags"):
        build_select_sql({**NESTED_SCHEMA, "categories_tags": "INTEGER"}, "x.parquet")
    with pytest.raises(OffSchemaError, match="cannot find nutrient 'energy-kcal'"):
        build_select_sql({**NESTED_SCHEMA, "nutriments": "VARCHAR"}, "x.parquet")


def write_nested_parquet(path, n=60):
    pa = pytest.importorskip("pyarrow", reason="pyarrow (train extra) is not installed")
    import pyarrow.parquet as pq

    lang_text = pa.list_(pa.struct([("lang", pa.string()), ("text", pa.string())]))
    nutriment = pa.list_(
        pa.struct(
            [
                ("name", pa.string()),
                ("value", pa.float32()),
                ("100g", pa.float32()),
                ("serving", pa.float32()),
                ("unit", pa.string()),
            ]
        )
    )
    schema = pa.schema(
        [
            ("code", pa.string()),
            ("product_name", lang_text),
            ("ingredients_text", lang_text),
            ("brands", pa.string()),
            ("categories_tags", pa.list_(pa.string())),
            ("nutriments", nutriment),
        ]
    )

    def nutrient(name, value):
        return {"name": name, "value": value, "100g": value, "serving": None, "unit": "g"}

    rows = []
    for i in range(n):
        category = f"en:deep-{i % 4}"
        rows.append(
            {
                "code": f"{i:013d}",
                # 'main' is deliberately not first
                "product_name": [{"lang": "fr", "text": f"Produit {i}"}, {"lang": "main", "text": f"Product {i}"}],
                "ingredients_text": [{"lang": "main", "text": "Water, Sugar (10%), Salt"}],
                "brands": "SECRETBRAND",
                "categories_tags": ["en:foods", "en:middle", category],
                "nutriments": [
                    nutrient("energy-kcal", 100.0 + i),
                    nutrient("sugars", 5.0),
                    nutrient("salt", 0.5),
                    nutrient("proteins", 2.0),
                ],
            }
        )
    # rows the loader must drop
    rows.append({**rows[0], "code": "no-name", "product_name": [{"lang": "main", "text": "  "}]})
    rows.append({**rows[0], "code": "no-name-list", "product_name": []})
    rows.append({**rows[0], "code": "no-category", "categories_tags": []})
    rows.append({**rows[0], "code": "no-salt", "nutriments": [nutrient("energy-kcal", 1.0), nutrient("sugars", 1.0)]})
    rows.append({**rows[0], "code": "null-nutriments", "nutriments": None})
    rows.append({**rows[1], "product_name": [{"lang": "main", "text": "Duplicate code"}]})
    pq.write_table(pa.Table.from_pylist(rows, schema=schema), path)
    return n


def test_duckdb_path_on_a_nested_parquet(tmp_path):
    pytest.importorskip("duckdb", reason="duckdb (train extra) is not installed")
    pytest.importorskip("pandas", reason="pandas (train extra) is not installed")
    path = tmp_path / "off.parquet"
    n = write_nested_parquet(path)

    df = off_loader.load_off(str(path))
    assert len(df) == n
    assert df["id"].is_unique and list(df["id"]) == sorted(df["id"])
    first = df.iloc[0]
    assert first["name"] == "Product 0"  # the 'main' language entry
    assert first["category"] == "en:deep-0"  # deepest tag
    assert first["text"] == "Product 0, water, sugar, salt"
    assert "SECRETBRAND" not in " ".join(df["text"])
    assert first["energy_kcal"] == pytest.approx(100.0)
    assert first["sugars_g"] == pytest.approx(5.0) and first["salt_g"] == pytest.approx(0.5)
    assert first["protein_g"] == pytest.approx(2.0)
    assert df["fibre_g"].isna().all()
    assert not {"no-name", "no-name-list", "no-category", "no-salt", "null-nutriments"} & set(df["id"])
    assert len(off_loader.load_off(str(path), limit=7)) <= 7

    pairs = off_loader.build_pairs(df, n_pairs=50)
    category = dict(zip(df["text"], df["category"], strict=True))
    assert len(pairs) == 50 and all(category[a] == category[b] and a != b for a, b in pairs)


def test_duckdb_path_reports_an_unknown_layout(tmp_path):
    pytest.importorskip("duckdb", reason="duckdb (train extra) is not installed")
    pa = pytest.importorskip("pyarrow", reason="pyarrow (train extra) is not installed")
    import pyarrow.parquet as pq

    path = tmp_path / "odd.parquet"
    pq.write_table(pa.table({"code": ["1"], "title": ["x"]}), path)
    with pytest.raises(OffSchemaError, match="Columns found: code VARCHAR, title VARCHAR"):
        off_loader.load_off(str(path))

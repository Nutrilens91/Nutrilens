import json

import numpy as np
import pytest

from helpers import make_catalogue
from nutrirec.data import catalogue


def test_foodinfo_test_split_is_deterministic_and_about_a_fifth():
    products = [
        catalogue.Product(id=f"fi-{i}", version_id="v", source="foodinfo", category_id="snacks", kind="food", name="x")
        for i in range(5000)
    ]
    rest, test = catalogue.split_foodinfo(products)
    assert len(rest) + len(test) == 5000 and 0.17 < len(test) / 5000 < 0.23
    assert [p.id for p in catalogue.split_foodinfo(products)[1]] == [p.id for p in test]
    # only categorised Foodinfo products can be in the test set
    other = catalogue.Product(id="fi-1", version_id="v", source="off", category_id="snacks", kind="food", name="x")
    none = catalogue.Product(
        id="fi-1", version_id="v", source="foodinfo", category_id="uncategorised", kind="food", name="x"
    )
    assert not catalogue.is_foodinfo_test(other) and not catalogue.is_foodinfo_test(none)
    assert not none.categorised and other.categorised


def test_live_product_query_and_row_mapping():
    from helpers import FakeConnection

    sql = " ".join(catalogue.LIVE_SQL.split())
    assert "p.merged_into_id IS NULL" in sql
    assert "p.status IN ('verified', 'unverified')" in sql
    assert "p.is_demo = false" in sql
    assert "JOIN product_versions v ON v.id = p.current_version_id" in sql
    row = (
        "p1",
        "0b0e6f0e-0000-0000-0000-000000000001",
        "foodinfo",
        "snacks",
        "food",
        "Chin chin",
        "Brand",
        "flour",
        450,
        20.5,
        9,
        12,
        0.4,
        60,
        7,
        None,
    )
    conn = FakeConnection(rows=[row])
    (product,) = catalogue.load_live_products(conn)
    assert conn.log[0][1] == catalogue.LIVE_SQL
    assert product.id == "p1" and product.kind == "food" and product.energy_kcal == 450.0 and product.fibre_g is None
    assert product.nutrients() == [450.0, 20.5, 9.0, 12.0, 0.4, 60.0, 7.0, None]


def test_jsonl_round_trip(tmp_path):
    products = make_catalogue(copies=1)
    catalogue.dump_jsonl(products, tmp_path / "c.jsonl")
    assert catalogue.load_jsonl(tmp_path / "c.jsonl") == sorted(products, key=lambda p: p.id)


def test_baseline_only_end_to_end_without_database_or_off_file(tmp_path, monkeypatch, capsys):
    pytest.importorskip("sklearn", reason="scikit-learn (train extra) is not installed")
    from nutrirec.jobs import train_substitutes
    from nutrirec.models import substitutes as sub

    products = make_catalogue(copies=6)
    catalogue.dump_jsonl(products, tmp_path / "catalogue.jsonl")
    monkeypatch.delenv("DATABASE_URL_JOBS", raising=False)
    monkeypatch.delenv("OFF_PARQUET", raising=False)
    args = ["--baseline-only", "--catalogue-jsonl", str(tmp_path / "catalogue.jsonl"), "--model-dir", str(tmp_path)]
    assert train_substitutes.main([*args, "--version", "substitutes-2026.12.1"]) == 0
    out = capsys.readouterr().out
    assert "Foodinfo training rows: 0" in out and "no rec_models row was inserted" in out

    folder = tmp_path / "substitutes-2026.12.1"
    assert {p.name for p in folder.iterdir()} == {"baseline.json", "baseline.joblib", "scaler.json", "model_card.json"}
    card = json.loads((folder / "model_card.json").read_text(encoding="utf-8"))
    assert card["shipped"] == "tfidf-baseline" and card["kind"] == "substitutes"
    assert card["data"]["foodinfo_training_rows"] == 0
    assert "foodinfo" not in card["data"]["fitted_rows_by_source"]
    assert card["data"]["fitted_rows"] == sum(p.source != "foodinfo" for p in products)
    assert card["data"]["catalogue_live_products_by_source"]["foodinfo"] == sum(
        p.source == "foodinfo" for p in products
    )
    assert card["data"]["foodinfo_test_rows"] == sum(catalogue.is_foodinfo_test(p) for p in products) > 0
    assert (
        "ODbL" in card["licences"]["open_food_facts"] or "Open Database Licence" in card["licences"]["open_food_facts"]
    )
    assert card["git_commit"]
    assert card["baselines"]["tfidf_names_foodinfo_test"]["recall@10"] > 0.5
    assert card["results"]["shipped_vectors_foodinfo_test"]["queries"] > 0
    scaler = sub.load_scaler(folder)
    assert scaler["nutrient_weight"] in sub.WEIGHT_GRID and len(scaler["mean"]) == 8

    # a second run takes the next free version name
    from nutrirec.jobs._common import next_version

    assert next_version("substitutes", tmp_path).rsplit(".", 1)[0].startswith("substitutes-")
    assert not (tmp_path / next_version("substitutes", tmp_path)).exists()


def test_nothing_is_fitted_when_the_catalogue_is_all_foodinfo(tmp_path):
    pytest.importorskip("sklearn", reason="scikit-learn (train extra) is not installed")
    import dataclasses

    from nutrirec.jobs import nightly
    from nutrirec.jobs.train_substitutes import run_baseline
    from nutrirec.models import substitutes as sub

    products = [dataclasses.replace(p, source="foodinfo") for p in make_catalogue(copies=3)]
    card = run_baseline(products, tmp_path, "substitutes-2026.12.1")
    assert card["data"]["fitted_rows"] == 0 and card["data"]["fitted_rows_by_source"] == {}
    assert card["data"]["foodinfo_training_rows"] == 0
    folder = tmp_path / "substitutes-2026.12.1"
    assert "nothing fitted" in sub.load_embedder(folder).description
    scaler = sub.load_scaler(folder)
    assert scaler["mean"] == [0.0] * 8 and scaler["std"] == [1.0] * 8
    _, rows, encoded = nightly.refresh(products, folder, "substitutes-2026.12.1")
    assert encoded == len(products) and rows


def test_cli_refuses_contradictory_or_incomplete_arguments(tmp_path, monkeypatch):
    from nutrirec.jobs import train_substitutes

    monkeypatch.delenv("DATABASE_URL_JOBS", raising=False)
    monkeypatch.delenv("OFF_PARQUET", raising=False)
    with pytest.raises(SystemExit, match="OFF_PARQUET"):
        train_substitutes.main(["--model-dir", str(tmp_path)])
    with pytest.raises(SystemExit, match="DATABASE_URL_JOBS"):
        train_substitutes.main(["--baseline-only", "--model-dir", str(tmp_path)])
    with pytest.raises(SystemExit):
        train_substitutes.main(
            ["--no-foodinfo-training", "--foodinfo-training-confirmed", "--model-dir", str(tmp_path)]
        )
    with pytest.raises(SystemExit, match="no meaning"):
        train_substitutes.main(["--baseline-only", "--foodinfo-training-confirmed", "--model-dir", str(tmp_path)])


class FakeEncoder:
    """Stands in for the sentence-transformers encoder: hashed character trigrams. No download, no GPU."""

    field = "text"

    def __init__(self, description="fake encoder", bonus=None):
        self.description = description
        self.bonus = bonus or {}

    def encode(self, texts):
        out = np.zeros((len(texts), 64), dtype="float32")
        for row, text in enumerate(texts):
            lowered = str(text).lower()
            for i in range(len(lowered) - 2):
                out[row, sum(map(ord, lowered[i : i + 3])) % 64] += 1.0
        return out

    def save(self, model_dir):
        from pathlib import Path

        Path(model_dir, "encoder").mkdir(parents=True, exist_ok=True)
        Path(model_dir, "encoder", "fake.txt").write_text(self.description, encoding="utf-8")


def off_frame(n=600):
    pd = pytest.importorskip("pandas", reason="pandas (train extra) is not installed")
    from nutrirec.data import off_loader

    words = ["maize cereal", "tomato paste", "malt drink", "peanut butter", "orange juice", "plantain chips"]
    rng = np.random.default_rng(0)
    rows = []
    for i in range(n):
        c = i % len(words)
        rows.append(
            {
                "id": f"{i:013d}",
                "name": f"{words[c]} {i}",
                "ingredients_text": f"{words[c].split()[0]}, salt",
                "category": f"en:{words[c].replace(' ', '-')}",
                "energy_kcal": float(100 + 50 * c + rng.normal()),
                "fat_g": float(c),
                "saturates_g": None if i % 9 == 0 else float(c) / 2,
                "sugars_g": float(5 * c),
                "salt_g": 0.1 * c,
                "carbs_g": float(10 * c),
                "protein_g": float(c),
                "fibre_g": None,
            }
        )
    return off_loader.add_text(pd.DataFrame(rows))


def run_full_with(tmp_path, trainer, confirmed=False, version="substitutes-2026.12.1"):
    from nutrirec.jobs.train_substitutes import run_full

    return run_full(
        off_frame(),
        make_catalogue(copies=6),
        tmp_path,
        version,
        trainer,
        n_pairs=200,
        foodinfo_training_confirmed=confirmed,
    )


def test_full_run_orchestration_with_a_stand_in_encoder(tmp_path):
    """The real encoder is not trained here. This checks the steps around it: splits, pairs, choice, model card."""
    pytest.importorskip("sklearn", reason="scikit-learn (train extra) is not installed")
    calls = []

    def trainer(pairs, work_dir, base):
        calls.append((len(pairs), str(base)))
        return FakeEncoder()

    card = run_full_with(tmp_path, trainer)
    assert calls == [(200, "paraphrase-multilingual-MiniLM-L12-v2")]  # no Foodinfo fine-tuning by default
    assert card["data"]["foodinfo_training_rows"] == 0
    assert card["foodinfo_training"] == {"confirmed": False, "attempted": False, "kept": False, "rows": 0}
    rows = card["data"]["open_food_facts_rows"]
    assert rows["fit"] + rows["validation"] + rows["test"] == rows["kept"] == 600
    assert card["shipped"] in ("encoder", "tfidf-baseline")
    for key in ("tfidf_names_open_food_facts_test", "tfidf_names_foodinfo_test"):
        assert card["baselines"][key]["queries"] > 0
    assert set(card["results"]["weight_grid_recall@10"]) == {"0.0", "0.25", "0.5", "1.0"}
    folder = tmp_path / "substitutes-2026.12.1"
    written = {p.name for p in folder.iterdir()}
    assert {"scaler.json", "model_card.json"} <= written and "_work" not in written
    assert ("encoder" in written) != ("baseline.json" in written)
    assert ("baseline.json" in written) == (card["shipped"] == "tfidf-baseline")
    on_disk = json.loads((folder / "model_card.json").read_text(encoding="utf-8"))
    assert on_disk["data"]["foodinfo_training_rows"] == 0 and on_disk["shipped"] == card["shipped"]


def test_foodinfo_fine_tuning_only_with_the_flag_and_only_kept_if_it_helps(tmp_path):
    pytest.importorskip("sklearn", reason="scikit-learn (train extra) is not installed")

    class Worse(FakeEncoder):
        def encode(self, texts):
            return np.random.default_rng(0).normal(size=(len(texts), 8)).astype("float32")

    calls = []

    def trainer(pairs, work_dir, base):
        calls.append(str(base))
        return FakeEncoder() if len(calls) == 1 else Worse("fine-tuned on foodinfo")

    card = run_full_with(tmp_path, trainer, confirmed=True)
    assert len(calls) == 2 and calls[1].replace("\\", "/").endswith("_work/stage1/encoder")
    info = card["foodinfo_training"]
    assert info["confirmed"] and info["attempted"] and not info["kept"] and info["rows"] == 0
    assert info["recall@10_after"] <= info["recall@10_before"]
    assert card["data"]["foodinfo_training_rows"] == 0

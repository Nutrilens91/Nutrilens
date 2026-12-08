"""Train the substitutes model.

    python -m nutrirec.jobs.train_substitutes --baseline-only
        TF-IDF + nutrient vectors from the live catalogue alone. No encoder, no Open Food Facts file.

    python -m nutrirec.jobs.train_substitutes --off-parquet food.parquet
        Fine-tunes the encoder on Open Food Facts pairs. Needs the train extra and a GPU: run it in a notebook.

Foodinfo rows are NOT used for training (fitting) by default: the licence for training use is unconfirmed.
They are only encoded and used as a held-out test set. Fine-tuning on Foodinfo rows happens only with
--foodinfo-training-confirmed, and is kept only if Recall@10 on the Foodinfo test set rises.
"""

from __future__ import annotations

import argparse
import os
import shutil
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

import numpy as np

from nutrirec.data import off_loader
from nutrirec.data.catalogue import (
    NUTRIENTS,
    SOURCE_FOODINFO,
    Product,
    hash_fraction,
    is_foodinfo_test,
    load_jsonl,
    load_live_products,
)
from nutrirec.db import connect, register_candidate, valid_version
from nutrirec.jobs._common import LICENCES, git_commit, next_version, now_iso, write_json
from nutrirec.models import substitutes as sub

MIN_FIT_ROWS = 20  # fewer non-Foodinfo rows than this: use the stateless hashed vectoriser, fit nothing
MIN_VALIDATION_QUERIES = 10
MIN_FOODINFO_QUERIES = 20  # the Foodinfo test set decides encoder-vs-baseline only when it is at least this big
EVAL_MAX = 20_000
BASELINE_FIT_MAX = 200_000

Trainer = Callable[[Sequence[tuple[str, str]], Path, "str | Path"], Any]


# ----------------------------------------------------------------------------------------------------------------------
# Shared pieces
# ----------------------------------------------------------------------------------------------------------------------


def _source_counts(products: Sequence[Product]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for p in products:
        counts[p.source] = counts.get(p.source, 0) + 1
    return dict(sorted(counts.items()))


def _catalogue_eval_set(products: Sequence[Product]) -> tuple[list[Product], list[int]]:
    """(categorised live products, positions of the Foodinfo test products among them)."""
    corpus = [p for p in products if p.categorised]
    return corpus, [i for i, p in enumerate(corpus) if is_foodinfo_test(p)]


def foodinfo_recall(text_vectors: Any, corpus: Sequence[Product], queries: Sequence[int]) -> dict[str, Any]:
    """Recall@10 of the Foodinfo test products against the categorised catalogue (same kind only)."""
    if not queries:
        return {"recall@10": None, "queries": 0}
    recall, n = sub.category_recall_at_k(
        text_vectors, [p.category_id for p in corpus], [p.kind for p in corpus], 10, queries
    )
    return {"recall@10": recall, "queries": n}


def _cap(df, n: int, salt: str):
    """At most n rows, chosen by a hash of the id (the same rows every run)."""
    if len(df) <= n:
        return df.reset_index(drop=True)
    keys = df["id"].map(lambda i: hash_fraction(str(i), salt))
    return df.loc[keys.sort_values(kind="stable").index[:n]].reset_index(drop=True)


def _frame_texts(embedder: Any, df) -> list[str]:
    column = "name" if getattr(embedder, "field", "text") == "name" else "text"
    return [str(t) for t in df[column]]


def _frame_nutrients(df) -> np.ndarray:
    return sub.nutrient_matrix(df[list(NUTRIENTS)].to_numpy(dtype=float))


def _better(a: float | None, b: float | None) -> bool:
    return a is not None and (b is None or a > b)


def _write_model(
    out: Path, embedder: Any, scaler: dict[str, Any], weight: float, card: dict[str, Any], version: str
) -> None:
    out.mkdir(parents=True, exist_ok=True)
    embedder.save(out)
    sub.save_scaler({**scaler, "nutrient_weight": float(weight)}, out)
    write_json(
        out / "model_card.json",
        {
            "version": version,
            "kind": "substitutes",
            "created_at": now_iso(),
            "git_commit": git_commit(),
            "text_vectors": getattr(embedder, "description", type(embedder).__name__),
            "nutrient_vector": "log1p, standardised, 0 + missing flag per nutrient (16 dims): " + ", ".join(NUTRIENTS),
            "nutrient_weight": float(weight),
            "neighbours": "cosine, same kind only (food never pairs with drink), top 50",
            "licences": LICENCES,
            **card,
        },
    )


# ----------------------------------------------------------------------------------------------------------------------
# Baseline-only: catalogue alone
# ----------------------------------------------------------------------------------------------------------------------


def run_baseline(products: Sequence[Product], model_dir: str | Path, version: str) -> dict[str, Any]:
    """TF-IDF + nutrient vectors from the live catalogue. Nothing is fitted on a Foodinfo row."""
    if not products:
        raise SystemExit("The catalogue has no live products.")
    fit_rows = [p for p in products if p.source != SOURCE_FOODINFO]
    if len(fit_rows) >= MIN_FIT_ROWS:
        embedder = sub.TfidfEmbedder.fit([p.name for p in fit_rows])
        raw_vectoriser = embedder.vectoriser
        scaler = sub.fit_scaler(sub.nutrient_matrix([p.nutrients() for p in fit_rows]))
        fitted_on = len(fit_rows)
    else:
        embedder = sub.TfidfEmbedder.stateless()
        raw_vectoriser = embedder.vectoriser
        scaler = sub.identity_scaler()
        fit_rows, fitted_on = [], 0

    corpus, test_queries = _catalogue_eval_set(products)
    text = sub.embed_products(embedder, corpus) if corpus else np.zeros((0, 1))
    nutrients = sub.nutrient_vectors(sub.nutrient_matrix([p.nutrients() for p in corpus]), scaler)
    categories = [p.category_id for p in corpus]
    kinds = [p.kind for p in corpus]

    # The weight is picked on categorised non-Foodinfo products only.
    validation = [i for i, p in enumerate(corpus) if p.source != SOURCE_FOODINFO]
    weight, grid = sub.DEFAULT_WEIGHT, {}
    weight_note = f"default {sub.DEFAULT_WEIGHT}: too few categorised non-Foodinfo products to pick one"
    if len(validation) >= MIN_VALIDATION_QUERIES:
        picked, grid = sub.pick_weight(text, nutrients, categories, kinds, validation)
        if any(v is not None for v in grid.values()):
            weight, weight_note = picked, "best Recall@10 on categorised non-Foodinfo catalogue products"

    names_matrix = raw_vectoriser.transform([p.name for p in corpus]) if corpus else None
    baseline = foodinfo_recall(names_matrix, corpus, test_queries) if corpus else {"recall@10": None, "queries": 0}
    shipped = (
        foodinfo_recall(sub.joined_vectors(text, nutrients, weight), corpus, test_queries)
        if corpus
        else {"recall@10": None, "queries": 0}
    )

    card = {
        "shipped": "tfidf-baseline",
        "reason": "baseline-only run: no encoder was trained",
        "data": {
            "catalogue_live_products_by_source": _source_counts(products),
            "fitted_rows_by_source": _source_counts(fit_rows),
            "fitted_rows": fitted_on,
            "foodinfo_training_rows": 0,
            "open_food_facts_parquet_rows": 0,
            "foodinfo_test_rows": len(test_queries),
        },
        "baselines": {
            "tfidf_names_open_food_facts_test": None,
            "tfidf_names_foodinfo_test": baseline,
        },
        "results": {"shipped_vectors_foodinfo_test": shipped, "weight_grid_recall@10": grid, "weight": weight_note},
        "foodinfo_training": {"confirmed": False, "attempted": False, "kept": False, "rows": 0},
        "notes": [
            "Foodinfo rows are encoded and used as a held-out test set; none is used to fit anything.",
            "Catalogue rows with source 'off' come from Open Food Facts and carry its licence.",
        ],
    }
    _write_model(Path(model_dir) / version, embedder, scaler, weight, card, version)
    return card


# ----------------------------------------------------------------------------------------------------------------------
# Full run: Open Food Facts pairs -> encoder (GPU notebook)
# ----------------------------------------------------------------------------------------------------------------------


def run_full(
    off_df,
    products: Sequence[Product],
    model_dir: str | Path,
    version: str,
    trainer: Trainer,
    n_pairs: int = off_loader.DEFAULT_PAIRS,
    foodinfo_training_confirmed: bool = False,
    eval_max: int = EVAL_MAX,
    seed: int = 7,
) -> dict[str, Any]:
    """Baseline, encoder, weight grid, optional (confirmed-only) Foodinfo fine-tuning, and the choice between them.

    ``trainer(pairs, work_dir, base)`` returns an embedder; the default is ``substitutes.train_encoder``.
    """
    out = Path(model_dir) / version
    work = out / "_work"
    work.mkdir(parents=True, exist_ok=True)

    train_df, test_df = off_loader.split_frame(off_df)
    val_mask = train_df["id"].map(off_loader.is_off_validation).astype(bool)
    val_df, fit_df = train_df[val_mask].reset_index(drop=True), train_df[~val_mask].reset_index(drop=True)
    if len(fit_df) == 0 or len(test_df) == 0:
        raise SystemExit(f"Open Food Facts split is empty (fit {len(fit_df)}, test {len(test_df)}).")
    test_eval = _cap(test_df, eval_max, "off-eval")
    val_eval = _cap(val_df, eval_max, "off-val-eval")
    test_categories = list(test_eval["category"])
    corpus, fi_queries = _catalogue_eval_set(products)

    def off_test_recall(vectors: Any) -> dict[str, Any]:
        recall, n = sub.category_recall_at_k(vectors, test_categories, None, 10)
        return {"recall@10": recall, "queries": n}

    # Baseline: TF-IDF on names, fitted on the Open Food Facts training side only.
    vectoriser = sub.fit_tfidf(_cap(fit_df, BASELINE_FIT_MAX, "tfidf-fit")["name"])
    baseline_off = off_test_recall(vectoriser.transform(list(test_eval["name"])))
    baseline_fi = (
        foodinfo_recall(vectoriser.transform([p.name for p in corpus]), corpus, fi_queries)
        if corpus
        else {
            "recall@10": None,
            "queries": 0,
        }
    )

    scaler = sub.fit_scaler(_frame_nutrients(fit_df))

    # Encoder.
    pairs = off_loader.build_pairs(fit_df, n_pairs=n_pairs, seed=seed)
    if not pairs:
        raise SystemExit("No positive pairs: no category has 5 to 5,000 products in the training side.")
    encoder = trainer(pairs, work / "off", sub.BASE_ENCODER)
    encoder_off = off_test_recall(encoder.encode(_frame_texts(encoder, test_eval)))

    def encoder_foodinfo(model: Any) -> dict[str, Any]:
        if not corpus:
            return {"recall@10": None, "queries": 0}
        return foodinfo_recall(sub.embed_products(model, corpus), corpus, fi_queries)

    encoder_fi = encoder_foodinfo(encoder)

    # Foodinfo fine-tuning: only with the explicit flag, kept only if the Foodinfo test Recall@10 rises.
    foodinfo = {"confirmed": bool(foodinfo_training_confirmed), "attempted": False, "kept": False, "rows": 0}
    if foodinfo_training_confirmed:
        import pandas as pd

        rows = [p for p in corpus if p.source == SOURCE_FOODINFO and not is_foodinfo_test(p)]
        frame = pd.DataFrame(
            {
                "id": [p.id for p in rows],
                "category": [p.category_id for p in rows],
                "text": [sub.product_text(p) for p in rows],
            }
        )
        fi_pairs = off_loader.build_pairs(frame, n_pairs=min(n_pairs, 20 * len(rows)), seed=seed, min_size=2)
        if fi_pairs:
            foodinfo["attempted"] = True
            encoder.save(work / "stage1")
            tuned = trainer(fi_pairs, work / "foodinfo", work / "stage1" / sub.ENCODER_DIR)
            tuned_fi = encoder_foodinfo(tuned)
            foodinfo["recall@10_before"] = encoder_fi["recall@10"]
            foodinfo["recall@10_after"] = tuned_fi["recall@10"]
            if _better(tuned_fi["recall@10"], encoder_fi["recall@10"]) and encoder_fi["recall@10"] is not None:
                encoder, encoder_fi = tuned, tuned_fi
                encoder_off = off_test_recall(encoder.encode(_frame_texts(encoder, test_eval)))
                foodinfo.update(kept=True, rows=len(rows))

    # Encoder against baseline, on the Foodinfo test set when it is big enough, else on the OFF test set.
    if (baseline_fi["queries"] or 0) >= MIN_FOODINFO_QUERIES:
        decided_on = "foodinfo_test"
        encoder_wins = _better(encoder_fi["recall@10"], baseline_fi["recall@10"])
    else:
        decided_on = "open_food_facts_test"
        encoder_wins = _better(encoder_off["recall@10"], baseline_off["recall@10"])

    if encoder_wins:
        shipped, embedder, reason = "encoder", encoder, f"encoder beat the TF-IDF baseline on {decided_on}"
    else:
        shipped, reason = "tfidf-baseline", f"encoder did not beat the TF-IDF baseline on {decided_on}"
        embedder = sub.TfidfEmbedder.fit(list(_cap(fit_df, BASELINE_FIT_MAX, "tfidf-fit")["name"]))
        if foodinfo["kept"]:
            foodinfo.update(kept=False, rows=0, note="fine-tuned encoder discarded: the baseline is shipped")

    # Nutrient weight, on the validation slice of the training side.
    weight, grid = sub.DEFAULT_WEIGHT, {}
    if len(val_eval) >= MIN_VALIDATION_QUERIES:
        weight, grid = sub.pick_weight(
            np.asarray(embedder.encode(_frame_texts(embedder, val_eval))),
            sub.nutrient_vectors(_frame_nutrients(val_eval), scaler),
            list(val_eval["category"]),
        )
    shipped_off = off_test_recall(
        sub.joined_vectors(
            np.asarray(embedder.encode(_frame_texts(embedder, test_eval))),
            sub.nutrient_vectors(_frame_nutrients(test_eval), scaler),
            weight,
        )
    )
    shipped_fi = (
        foodinfo_recall(sub.product_vectors(embedder, corpus, scaler, weight), corpus, fi_queries)
        if corpus
        else {"recall@10": None, "queries": 0}
    )

    card = {
        "shipped": shipped,
        "reason": reason,
        "base_model": sub.BASE_ENCODER,
        "loss": "MultipleNegativesRankingLoss on same-deepest-category pairs",
        "data": {
            "open_food_facts_rows": {
                "kept": int(len(off_df)),
                "fit": int(len(fit_df)),
                "validation": int(len(val_df)),
                "test": int(len(test_df)),
                "test_rows_evaluated": int(len(test_eval)),
            },
            "pairs": len(pairs),
            "foodinfo_training_rows": int(foodinfo["rows"]),
            "catalogue_live_products_by_source": _source_counts(products),
            "foodinfo_test_rows": len(fi_queries),
        },
        "baselines": {"tfidf_names_open_food_facts_test": baseline_off, "tfidf_names_foodinfo_test": baseline_fi},
        "results": {
            "encoder_text_only_open_food_facts_test": encoder_off,
            "encoder_text_only_foodinfo_test": encoder_fi,
            "shipped_vectors_open_food_facts_test": shipped_off,
            "shipped_vectors_foodinfo_test": shipped_fi,
            "weight_grid_recall@10": grid,
            "decided_on": decided_on,
        },
        "foodinfo_training": foodinfo,
        "notes": ["Recall@10 on Open Food Facts is measured among the evaluated test rows only."],
    }
    _write_model(out, embedder, scaler, weight, card, version)
    shutil.rmtree(work, ignore_errors=True)
    return card


# ----------------------------------------------------------------------------------------------------------------------
# Entry point
# ----------------------------------------------------------------------------------------------------------------------


def _load_catalogue(path: str | None, required: bool) -> list[Product]:
    if path:
        return load_jsonl(path)
    url = os.environ.get("DATABASE_URL_JOBS", "")
    if not url:
        if required:
            raise SystemExit("Set DATABASE_URL_JOBS (or pass --catalogue-jsonl) to read the live catalogue.")
        print("DATABASE_URL_JOBS is not set: no catalogue, so no Foodinfo test set in this run.")
        return []
    with connect(url) as conn:
        return load_live_products(conn)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--baseline-only", action="store_true", help="TF-IDF + nutrients from the catalogue alone")
    parser.add_argument("--off-parquet", default=os.environ.get("OFF_PARQUET"))
    parser.add_argument("--off-limit", type=int, help="read at most this many Open Food Facts rows (for a dry run)")
    parser.add_argument("--catalogue-jsonl", help="read the catalogue from a JSON Lines export instead of Postgres")
    parser.add_argument("--pairs", type=int, default=off_loader.DEFAULT_PAIRS)
    parser.add_argument("--epochs", type=float, default=1.0)
    parser.add_argument("--batch-size", type=int, default=64)
    parser.add_argument("--version")
    parser.add_argument("--model-dir", default=os.environ.get("MODEL_DIR", "./artifacts"))
    parser.add_argument("--no-register", action="store_true", help="do not insert the rec_models row")
    group = parser.add_mutually_exclusive_group()
    group.add_argument(
        "--no-foodinfo-training",
        action="store_true",
        help="no Foodinfo rows in training. This is already the default; the flag only states it.",
    )
    group.add_argument(
        "--foodinfo-training-confirmed",
        action="store_true",
        help="fine-tune on Foodinfo rows. Only after written confirmation that training use is allowed.",
    )
    args = parser.parse_args(argv)

    version = args.version or next_version("substitutes", args.model_dir)
    if not valid_version(version):
        raise SystemExit(f"Unsafe version name: {version!r}")

    if args.baseline_only:
        if args.foodinfo_training_confirmed:
            raise SystemExit("--foodinfo-training-confirmed has no meaning with --baseline-only.")
        card = run_baseline(_load_catalogue(args.catalogue_jsonl, required=True), args.model_dir, version)
    else:
        if not args.off_parquet:
            raise SystemExit("No Open Food Facts file: set OFF_PARQUET or pass --off-parquet, or use --baseline-only.")
        off_df = off_loader.load_off(args.off_parquet, args.off_limit)

        def trainer(pairs: Sequence[tuple[str, str]], work_dir: Path, base: str | Path) -> Any:
            return sub.train_encoder(pairs, work_dir, base=base, epochs=args.epochs, batch_size=args.batch_size)

        card = run_full(
            off_df,
            _load_catalogue(args.catalogue_jsonl, required=False),
            args.model_dir,
            version,
            trainer,
            n_pairs=args.pairs,
            foodinfo_training_confirmed=args.foodinfo_training_confirmed,
        )

    print(f"{version}: shipped {card['shipped']} ({card['reason']}).")
    print(f"  Foodinfo training rows: {card['data']['foodinfo_training_rows']}")
    for name, value in {**card["baselines"], **card["results"]}.items():
        if isinstance(value, dict) and "recall@10" in value:
            shown = "n/a" if value["recall@10"] is None else f"{value['recall@10']:.4f}"
            print(f"  {name}: Recall@10 {shown} over {value['queries']} queries")
    print(f"  written to {Path(args.model_dir) / version}")
    if not args.no_register:
        register_candidate(version, "substitutes", card)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

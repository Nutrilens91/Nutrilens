"""Train the LightGBM ranker from a judgments export and evaluate it once on the test split.

    python -m nutrirec.jobs.train_ranker judgments.jsonl [--version ranker-2026.12.1]

Writes MODEL_DIR/<version>/model.txt, metrics.json and model_card.json and inserts a 'candidate' row in
rec_models. The model only becomes live through ``python -m nutrirec.jobs.promote``.
"""

from __future__ import annotations

import argparse
import os
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from nutrirec.db import register_candidate, valid_version
from nutrirec.features.names import NAMES, SERVICE_NAMES
from nutrirec.jobs._common import git_commit, next_version, now_iso, write_json
from nutrirec.models import ranker


def train_and_save(judgments: str | Path, model_dir: str | Path, version: str) -> dict[str, Any]:
    """Train, evaluate on the test split, write the artifacts. Returns the metrics."""
    df = ranker.load_judgments(judgments)
    splits = ranker.split_frames(df)
    sizes = {
        name: {"judgments": int(len(part)), "queries": int(part["query_id"].nunique())} for name, part in splits.items()
    }
    for name in ("train", "val", "test"):
        if sizes[name]["queries"] == 0:
            raise SystemExit(f"The {name} split has no queries ({sizes}). More judged scans are needed.")

    model = ranker.train(splits["train"], splits["val"])
    booster = model.booster_
    if list(booster.feature_name()) != list(NAMES):
        raise SystemExit("The trained model's feature names differ from NAMES; not saved.")

    metrics = ranker.evaluate(splits["test"], booster)
    metrics["version"] = version
    metrics["splits"] = sizes
    metrics["best_iteration"] = int(model.best_iteration_ or 0)

    out = Path(model_dir) / version
    out.mkdir(parents=True, exist_ok=True)
    booster.save_model(str(out / "model.txt"))
    write_json(out / "metrics.json", metrics)
    write_json(
        out / "model_card.json",
        {
            "version": version,
            "kind": "ranker",
            "created_at": now_iso(),
            "git_commit": git_commit(),
            "algorithm": "LightGBM LGBMRanker, lambdarank",
            "params": ranker.RANKER_PARAMS,
            "early_stopping_rounds": ranker.EARLY_STOPPING_ROUNDS,
            "best_iteration": metrics["best_iteration"],
            "features": list(NAMES),
            "features_not_used": list(SERVICE_NAMES),
            "monotone_increasing": sorted(n for n, c in zip(NAMES, ranker.monotone_constraints(), strict=True) if c),
            "data": {
                "source": "graded judgments export (query, candidate, grade 0..3)",
                "split": "by scanned product id, 60/20/20, hash-based",
                **sizes,
            },
            "evaluation": "once, on the test split; see metrics.json",
            "release": metrics["release"],
            "limits": [
                "Orders only candidates the rules engine declared eligible; it holds no allergen or condition rule.",
                "taste_score and seen_before are not model features in this version.",
            ],
        },
    )
    return metrics


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("judgments", help="judgments export, JSON Lines")
    parser.add_argument("--version")
    parser.add_argument("--model-dir", default=os.environ.get("MODEL_DIR", "./artifacts"))
    parser.add_argument("--no-register", action="store_true", help="do not insert the rec_models row")
    args = parser.parse_args(argv)

    version = args.version or next_version("ranker", args.model_dir)
    if not valid_version(version):
        raise SystemExit(f"Unsafe version name: {version!r}")
    metrics = train_and_save(args.judgments, args.model_dir, version)

    ndcg = f"ndcg@{ranker.EVAL_AT}"
    print(f"{version}: {metrics['n_test_queries']} test queries.")
    for system in ranker.SYSTEMS:
        m = metrics["systems"][system][ndcg]
        print(f"  {system:<11} {ndcg} {m['mean']:.4f}  [{m['lo']:.4f}, {m['hi']:.4f}]")
    d = metrics["diff_ranker_minus_rule_sort"][ndcg]
    print(f"  ranker - rule_sort: {d['mean']:+.4f}  [{d['lo']:+.4f}, {d['hi']:+.4f}]")
    if metrics["release"]["ships"]:
        print("Release rule MET. The model is a candidate; promote it with: python -m nutrirec.jobs.promote " + version)
    else:
        print(
            "Release rule NOT met: the interval for ranker minus rule_sort does not lie above 0. "
            "The model stays a candidate and should not be promoted."
        )
    if not args.no_register:
        register_candidate(version, "ranker", metrics)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

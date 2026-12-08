"""LightGBM ranker: training, the one-off test evaluation, prediction and per-candidate top features.

Prediction helpers use numpy and lightgbm only (they run in the service). Training and evaluation need
pandas and scikit-learn (the ``train`` extra) and import them inside the functions.
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import numpy as np

from nutrirec.data.catalogue import hash_fraction
from nutrirec.eval.metrics import bootstrap_diff_interval, bootstrap_interval, ndcg_at_k, reciprocal_rank
from nutrirec.features.names import MONOTONE_UP, NAMES

RANKER_PARAMS: dict[str, Any] = {
    "objective": "lambdarank",
    "n_estimators": 500,
    "learning_rate": 0.05,
    "num_leaves": 15,
    "min_child_samples": 10,
    "colsample_bytree": 0.8,
    "random_state": 7,
}
EARLY_STOPPING_ROUNDS = 50
EVAL_AT = 3
N_BOOT = 1000
RELEASE_RULE = "lower bound of the 95% bootstrap interval of NDCG@3(ranker) - NDCG@3(rule_sort) is above 0"
SYSTEMS = ("rule_sort", "popularity", "similarity", "ranker")
META_COLUMNS = ("query_id", "scanned_id", "candidate_id", "grade")


def monotone_constraints(names: Sequence[str] = NAMES) -> list[int]:
    """+1 for the rule-engine scores (a better rule score may never lower the model score), 0 elsewhere."""
    return [1 if n in MONOTONE_UP else 0 for n in names]


# ----------------------------------------------------------------------------------------------------------------------
# Prediction (service side)
# ----------------------------------------------------------------------------------------------------------------------


def predict(booster: Any, X: np.ndarray) -> np.ndarray:
    return np.asarray(booster.predict(np.asarray(X, dtype=float)), dtype=float)


def top_features(booster: Any, X: np.ndarray, names: Sequence[str], n: int = 3) -> list[list[str]]:
    """For each row, the names of the up-to-``n`` largest strictly positive contributions (bias column dropped)."""
    X = np.asarray(X, dtype=float)
    if X.shape[0] == 0:
        return []
    contrib = np.asarray(booster.predict(X, pred_contrib=True), dtype=float)[:, :-1]
    out: list[list[str]] = []
    for row in contrib:
        order = np.lexsort((np.arange(row.size), -row))[:n]
        out.append([names[int(i)] for i in order if row[int(i)] > 0])
    return out


# ----------------------------------------------------------------------------------------------------------------------
# Data
# ----------------------------------------------------------------------------------------------------------------------


def split_of(scanned_id: str) -> str:
    """train / val / test, 60/20/20, by a hash of the scanned product id: a product is in one split only."""
    f = hash_fraction(str(scanned_id), "ranker-split")
    if f < 0.6:
        return "train"
    return "val" if f < 0.8 else "test"


def load_judgments(path: str | Path):
    """Judgments export (JSON Lines) -> frame sorted by query id with one float column per feature name."""
    import pandas as pd

    expected = set(NAMES)
    meta: list[dict[str, Any]] = []
    rows: list[list[float]] = []
    with open(path, encoding="utf-8") as fh:
        for line_no, line in enumerate(fh, start=1):
            if not line.strip():
                continue
            raw = json.loads(line)
            features = raw.get("features")
            if not isinstance(features, dict) or set(features) != expected:
                got = set(features) if isinstance(features, dict) else set()
                raise ValueError(
                    f"{path}:{line_no}: feature names differ from NAMES "
                    f"(missing {sorted(expected - got)}, unknown {sorted(got - expected)})"
                )
            grade = raw.get("grade")
            if isinstance(grade, bool) or not isinstance(grade, int) or not 0 <= grade <= 3:
                raise ValueError(f"{path}:{line_no}: grade must be an integer 0..3")
            meta.append(
                {
                    "query_id": str(raw["query_id"]),
                    "scanned_id": str(raw["scanned_id"]),
                    "candidate_id": str(raw["candidate_id"]),
                    "grade": grade,
                }
            )
            rows.append([np.nan if features[n] is None else float(features[n]) for n in NAMES])
    if not meta:
        raise ValueError(f"{path}: no judgments")
    df = pd.concat([pd.DataFrame(meta), pd.DataFrame(rows, columns=NAMES, dtype=float)], axis=1)
    per_query = df.groupby("query_id")["scanned_id"].nunique()
    if (per_query > 1).any():
        raise ValueError(f"query ids with more than one scanned_id: {list(per_query[per_query > 1].index[:5])}")
    return df.sort_values("query_id", kind="stable").reset_index(drop=True)


def split_frames(df) -> dict[str, Any]:
    labels = df["scanned_id"].map(split_of)
    return {name: df[labels == name].reset_index(drop=True) for name in ("train", "val", "test")}


def to_arrays(df) -> tuple[Any, np.ndarray, list[int]]:
    """(X in NAMES order, y = grade, group = candidates per query). ``df`` must be sorted by query id."""
    group = df.groupby("query_id", sort=False).size().tolist()
    return df[NAMES], df["grade"].to_numpy(dtype=int), group


# ----------------------------------------------------------------------------------------------------------------------
# Training
# ----------------------------------------------------------------------------------------------------------------------


def train(train_df, val_df, **overrides: Any):
    """Fit the LGBMRanker with monotone constraints and early stopping on NDCG@3 of the validation split."""
    import lightgbm as lgb

    if len(train_df) == 0 or len(val_df) == 0:
        raise ValueError("the train and validation splits must both have judgments")
    X_train, y_train, group_train = to_arrays(train_df)
    X_val, y_val, group_val = to_arrays(val_df)
    params = {**RANKER_PARAMS, "monotone_constraints": monotone_constraints(NAMES), "verbose": -1, **overrides}
    model = lgb.LGBMRanker(**params)
    model.fit(
        X_train,
        y_train,
        group=group_train,
        eval_set=[(X_val, y_val)],
        eval_group=[group_val],
        eval_at=[EVAL_AT],
        callbacks=[lgb.early_stopping(EARLY_STOPPING_ROUNDS, verbose=False)],
    )
    return model


# ----------------------------------------------------------------------------------------------------------------------
# Evaluation (run once, on the test split)
# ----------------------------------------------------------------------------------------------------------------------


def _desc(values: np.ndarray) -> np.ndarray:
    """Sort key for 'descending, missing last'."""
    return -np.where(np.isfinite(values), values, -np.inf)


def system_orders(features: dict[str, np.ndarray], ranker_scores: np.ndarray) -> dict[str, np.ndarray]:
    """Candidate order (indices) of every system for one query. Ties keep the export order."""
    position = np.arange(ranker_scores.size)
    return {
        "rule_sort": np.lexsort((position, _desc(features["cand_general"]), _desc(features["cand_score"]))),
        "popularity": np.lexsort((position, _desc(features["demand_30d_log"]))),
        "similarity": np.lexsort((position, _desc(features["similarity"]))),
        "ranker": np.lexsort((position, _desc(ranker_scores))),
    }


def per_query_scores(test_df, booster: Any) -> dict[str, dict[str, list[float]]]:
    """{system: {"ndcg@3": [one per query], "mrr": [one per query]}}"""
    scores = predict(booster, test_df[NAMES].to_numpy(dtype=float))
    out: dict[str, dict[str, list[float]]] = {s: {f"ndcg@{EVAL_AT}": [], "mrr": []} for s in SYSTEMS}
    grades_all = test_df["grade"].to_numpy(dtype=float)
    baseline_features = ("cand_score", "cand_general", "demand_30d_log", "similarity")
    needed = {n: test_df[n].to_numpy(dtype=float) for n in baseline_features}
    for positions in test_df.groupby("query_id", sort=False).indices.values():
        positions = np.sort(np.asarray(positions))
        grades = grades_all[positions]
        orders = system_orders({n: v[positions] for n, v in needed.items()}, scores[positions])
        for system, order in orders.items():
            ranked = grades[order]
            out[system][f"ndcg@{EVAL_AT}"].append(ndcg_at_k(ranked, EVAL_AT))
            out[system]["mrr"].append(reciprocal_rank(ranked))
    return out


def evaluate(test_df, booster: Any, n_boot: int = N_BOOT, seed: int = 7) -> dict[str, Any]:
    """NDCG@3 and MRR per system with 95% bootstrap intervals over queries, and the release decision."""
    ndcg = f"ndcg@{EVAL_AT}"
    per_query = per_query_scores(test_df, booster)
    n_queries = len(per_query["ranker"][ndcg])
    systems: dict[str, Any] = {
        system: {metric: bootstrap_interval(values, n_boot, seed) for metric, values in metrics.items()}
        for system, metrics in per_query.items()
    }
    systems["ranker_plus_taste"] = None
    diff = {
        metric: bootstrap_diff_interval(per_query["ranker"][metric], per_query["rule_sort"][metric], n_boot, seed)
        for metric in (ndcg, "mrr")
    }
    lower = diff[ndcg]["lo"]
    return {
        "metrics": [ndcg, "mrr"],
        "n_test_queries": n_queries,
        "n_test_judgments": int(len(test_df)),
        "bootstrap_resamples": n_boot,
        "interval": 0.95,
        "systems": systems,
        "notes": {"ranker_plus_taste": "pending event data"},
        "diff_ranker_minus_rule_sort": diff,
        "release": {"rule": RELEASE_RULE, "ships": bool(lower is not None and lower > 0)},
    }


def meets_release_rule(metrics: Any) -> bool:
    """True only when stored metrics say, unambiguously, that the release rule was met."""
    if not isinstance(metrics, dict):
        return False
    release = metrics.get("release")
    if not isinstance(release, dict) or release.get("ships") is not True:
        return False
    try:
        lower = metrics["diff_ranker_minus_rule_sort"][f"ndcg@{EVAL_AT}"]["lo"]
    except (KeyError, TypeError):
        return False
    return isinstance(lower, int | float) and not isinstance(lower, bool) and lower > 0

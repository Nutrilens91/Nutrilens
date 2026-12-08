"""Ranking metrics: NDCG@k, MRR, Recall@k, coverage and bootstrap intervals. numpy only."""

from __future__ import annotations

from collections.abc import Iterable, Sequence

import numpy as np

# A candidate graded at or above this counts as "relevant" for MRR.
RELEVANT_GRADE = 2


def dcg_at_k(grades: Sequence[float], k: int) -> float:
    """Discounted cumulative gain of grades given in ranked order, gain 2^grade - 1."""
    g = np.asarray(grades, dtype=float)[:k]
    if g.size == 0:
        return 0.0
    discounts = 1.0 / np.log2(np.arange(2, g.size + 2))
    return float(np.sum((np.power(2.0, g) - 1.0) * discounts))


def ndcg_at_k(grades: Sequence[float], k: int) -> float:
    """NDCG@k of grades in ranked order. 0.0 when no candidate has a grade above zero."""
    ideal = dcg_at_k(sorted(grades, reverse=True), k)
    if ideal <= 0.0:
        return 0.0
    return dcg_at_k(grades, k) / ideal


def reciprocal_rank(grades: Sequence[float], relevant_grade: float = RELEVANT_GRADE) -> float:
    """1 / rank of the first relevant candidate, 0.0 when there is none."""
    for position, grade in enumerate(grades, start=1):
        if grade >= relevant_grade:
            return 1.0 / position
    return 0.0


def mrr(grade_lists: Iterable[Sequence[float]], relevant_grade: float = RELEVANT_GRADE) -> float:
    values = [reciprocal_rank(g, relevant_grade) for g in grade_lists]
    return float(np.mean(values)) if values else 0.0


def recall_at_k(ranked_ids: Sequence[object], relevant_ids: Iterable[object], k: int) -> float:
    """Share of the relevant ids found in the first k ranked ids. 0.0 when nothing is relevant."""
    relevant = set(relevant_ids)
    if not relevant:
        return 0.0
    return len(relevant.intersection(ranked_ids[:k])) / len(relevant)


def coverage(recommended_lists: Iterable[Iterable[object]], catalogue_size: int) -> float:
    """Share of the catalogue that appears in at least one recommendation list."""
    if catalogue_size <= 0:
        return 0.0
    seen: set[object] = set()
    for items in recommended_lists:
        seen.update(items)
    return len(seen) / catalogue_size


def bootstrap_interval(
    values: Sequence[float], n_boot: int = 1000, seed: int = 7, level: float = 0.95
) -> dict[str, float | None]:
    """Mean and percentile interval of per-query values, resampling queries with replacement."""
    v = np.asarray(values, dtype=float)
    if v.size == 0:
        return {"mean": None, "lo": None, "hi": None}
    rng = np.random.default_rng(seed)
    idx = rng.integers(0, v.size, size=(n_boot, v.size))
    means = v[idx].mean(axis=1)
    tail = (1.0 - level) / 2.0
    lo, hi = np.quantile(means, [tail, 1.0 - tail])
    return {"mean": float(v.mean()), "lo": float(lo), "hi": float(hi)}


def bootstrap_diff_interval(
    a: Sequence[float], b: Sequence[float], n_boot: int = 1000, seed: int = 7, level: float = 0.95
) -> dict[str, float | None]:
    """Interval for mean(a) - mean(b), paired: the same resampled queries are used for both systems."""
    va = np.asarray(a, dtype=float)
    vb = np.asarray(b, dtype=float)
    if va.shape != vb.shape:
        raise ValueError("paired bootstrap needs one value per query for both systems")
    return bootstrap_interval(va - vb, n_boot=n_boot, seed=seed, level=level)

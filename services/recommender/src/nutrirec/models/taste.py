"""Content taste profile: a recency-weighted average of the vectors of products the person looked at.

Until event data exists the taste score is NOT a model feature. It only orders candidates whose model scores
are within a small band of each other, and it can never move a candidate past one whose score differs by
more than that band.
"""

from __future__ import annotations

from collections.abc import Sequence

import numpy as np

# Share of the score range (max - min over the request) inside which taste may reorder candidates.
TASTE_BAND = 0.02
# Weight of the i-th newest history item is RECENCY_DECAY ** i (history is ordered newest first).
RECENCY_DECAY = 0.85
_EPS = 1e-12


class VectorStore:
    """Product vectors by id, as saved by the nightly job (arrays ``ids`` and ``vectors``)."""

    def __init__(self, ids: Sequence[str], vectors: np.ndarray) -> None:
        vectors = np.asarray(vectors, dtype=np.float32)
        if vectors.ndim != 2 or vectors.shape[0] != len(ids):
            raise ValueError("vectors must be a 2-d array with one row per id")
        self._index = {str(pid): i for i, pid in enumerate(ids)}
        self._vectors = vectors

    @classmethod
    def load(cls, path: str) -> VectorStore:
        with np.load(path, allow_pickle=False) as data:
            return cls([str(i) for i in data["ids"]], data["vectors"])

    def __len__(self) -> int:
        return len(self._index)

    def get(self, product_id: str) -> np.ndarray | None:
        i = self._index.get(product_id)
        return None if i is None else self._vectors[i]


def _unit(v: np.ndarray) -> np.ndarray | None:
    norm = float(np.linalg.norm(v))
    if not np.isfinite(norm) or norm <= _EPS:
        return None
    return np.asarray(v, dtype=float) / norm


def taste_profile(history: Sequence[str], store: VectorStore | None) -> np.ndarray | None:
    """Weighted average of the history's unit vectors, newest weighted highest. None when nothing is known."""
    if store is None or not history:
        return None
    total: np.ndarray | None = None
    for position, product_id in enumerate(history):
        v = store.get(product_id)
        u = None if v is None else _unit(v)
        if u is None:
            continue
        weighted = u * (RECENCY_DECAY**position)
        total = weighted if total is None else total + weighted
    return None if total is None else _unit(total)


def taste_scores(
    profile: np.ndarray | None, candidate_ids: Sequence[str], store: VectorStore | None
) -> list[float | None]:
    """Cosine between the profile and each candidate's vector. None where there is no vector or no profile."""
    if profile is None or store is None:
        return [None] * len(candidate_ids)
    out: list[float | None] = []
    for product_id in candidate_ids:
        v = store.get(product_id)
        u = None if v is None else _unit(v)
        out.append(None if u is None else float(np.clip(np.dot(profile, u), -1.0, 1.0)))
    return out


def apply_taste_band(
    scores: Sequence[float], taste: Sequence[float | None], band_share: float = TASTE_BAND
) -> tuple[list[int], set[int]]:
    """Reorder an already score-sorted list by taste, inside score bands only.

    ``scores`` must be in descending order. Bands are anchored: a band starts at a candidate and takes in the
    following candidates whose score is within ``band_share * (max - min)`` of that first one. Candidates are
    reordered by taste (descending, stable; unknown taste counts as 0) only inside their band, so every pair
    that swaps differs in score by at most the band width.

    Returns (new order as indices into the input, indices whose position changed).
    """
    n = len(scores)
    order = list(range(n))
    if n < 2 or len(taste) != n or all(t is None for t in taste):
        return order, set()
    width = band_share * (float(scores[0]) - float(scores[-1]))
    if not np.isfinite(width) or width < 0:
        return order, set()
    new_order: list[int] = []
    start = 0
    while start < n:
        end = start + 1
        while end < n and float(scores[start]) - float(scores[end]) <= width:
            end += 1
        band = sorted(range(start, end), key=lambda i: -(taste[i] if taste[i] is not None else 0.0))
        new_order.extend(band)
        start = end
    moved = {index for position, index in enumerate(new_order) if position != index}
    return new_order, moved

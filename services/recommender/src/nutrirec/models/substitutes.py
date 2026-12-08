"""Substitute model: text vector + nutrient vector, cosine neighbours within the same kind.

Text vectors come from one of two embedders:

* ``TfidfEmbedder``: character n-gram TF-IDF on product names (the baseline; needs scikit-learn).
* ``EncoderEmbedder``: a fine-tuned sentence-transformers encoder (needs the ``train`` extra; trained on a GPU).

Everything heavy (scikit-learn, sentence-transformers, datasets, joblib) is imported inside functions.
"""

from __future__ import annotations

import json
from collections.abc import Iterator, Sequence
from pathlib import Path
from typing import Any

import numpy as np

from nutrirec.data.catalogue import NUTRIENTS, Product
from nutrirec.data.off_loader import training_text

BASE_ENCODER = "paraphrase-multilingual-MiniLM-L12-v2"
WEIGHT_GRID: tuple[float, ...] = (0.0, 0.25, 0.5, 1.0)
DEFAULT_WEIGHT = 0.5
TOP_K = 50
BASELINE_MARKER = "baseline.json"
BASELINE_FILE = "baseline.joblib"
ENCODER_DIR = "encoder"
SCALER_FILE = "scaler.json"
_EPS = 1e-12


# ----------------------------------------------------------------------------------------------------------------------
# Nutrient vector
# ----------------------------------------------------------------------------------------------------------------------


def nutrient_matrix(rows: Sequence[Sequence[float | None]] | np.ndarray) -> np.ndarray:
    """(n, 8) float matrix, NaN where a value is missing, not a number, or negative."""
    if isinstance(rows, np.ndarray):
        m = np.array(rows, dtype=float)
    else:
        m = np.array([[np.nan if v is None else float(v) for v in row] for row in rows], dtype=float)
    m = m.reshape(len(rows), len(NUTRIENTS))
    m[~np.isfinite(m) | (m < 0)] = np.nan
    return m


def fit_scaler(raw: np.ndarray) -> dict[str, Any]:
    """Mean and standard deviation of log1p(value) per nutrient, ignoring missing values."""
    logged = np.log1p(raw)
    mean = np.zeros(raw.shape[1])
    std = np.ones(raw.shape[1])
    for j in range(raw.shape[1]):
        column = logged[:, j]
        column = column[np.isfinite(column)]
        if column.size:
            mean[j] = float(column.mean())
            s = float(column.std())
            std[j] = s if s > 1e-9 else 1.0
    return {"nutrients": list(NUTRIENTS), "mean": mean.tolist(), "std": std.tolist()}


def identity_scaler() -> dict[str, Any]:
    """log1p only. Used when there are no rows the scaler may be fitted on."""
    return {"nutrients": list(NUTRIENTS), "mean": [0.0] * len(NUTRIENTS), "std": [1.0] * len(NUTRIENTS)}


def nutrient_vectors(raw: np.ndarray, scaler: dict[str, Any]) -> np.ndarray:
    """(n, 16): for each nutrient the standardised log1p value (0 when missing) and a 0/1 missing flag."""
    if list(scaler.get("nutrients", NUTRIENTS)) != list(NUTRIENTS):
        raise ValueError("scaler was fitted for a different nutrient list")
    mean = np.asarray(scaler["mean"], dtype=float)
    std = np.asarray(scaler["std"], dtype=float)
    missing = ~np.isfinite(raw)
    z = (np.log1p(np.where(missing, 0.0, raw)) - mean) / std
    z[missing] = 0.0
    out = np.empty((raw.shape[0], raw.shape[1] * 2), dtype=float)
    out[:, 0::2] = z
    out[:, 1::2] = missing.astype(float)
    return out


def save_scaler(scaler: dict[str, Any], model_dir: str | Path) -> None:
    Path(model_dir, SCALER_FILE).write_text(json.dumps(scaler, indent=2), encoding="utf-8")


def load_scaler(model_dir: str | Path) -> dict[str, Any]:
    return json.loads(Path(model_dir, SCALER_FILE).read_text(encoding="utf-8"))


# ----------------------------------------------------------------------------------------------------------------------
# Joined vector and neighbours
# ----------------------------------------------------------------------------------------------------------------------


def l2_normalise(m: np.ndarray) -> np.ndarray:
    """Rows scaled to unit length. A zero row stays zero (no NaN)."""
    m = np.asarray(m, dtype=float)
    norms = np.linalg.norm(m, axis=1, keepdims=True)
    return np.divide(m, norms, out=np.zeros_like(m), where=norms > _EPS)


def joined_vectors(text: np.ndarray, nutrients: np.ndarray, w: float) -> np.ndarray:
    """L2-normalised text vector followed by the L2-normalised nutrient vector times ``w``."""
    return np.hstack([l2_normalise(text), l2_normalise(nutrients) * float(w)])


def _similarity_blocks(vecs: Any, block: int = 512) -> Iterator[tuple[int, np.ndarray]]:
    """Yields (start row, dense cosine block against every row). Accepts dense or scipy sparse input."""
    if hasattr(vecs, "tocsr"):  # scipy sparse
        m = vecs.tocsr().astype(float)
        norms = np.sqrt(np.asarray(m.multiply(m).sum(axis=1)).ravel())
        scale = np.divide(1.0, norms, out=np.zeros_like(norms), where=norms > _EPS)
        unit = m.multiply(scale[:, None]).tocsr()
        transposed = unit.T.tocsr()
        for start in range(0, unit.shape[0], block):
            yield start, np.asarray((unit[start : start + block] @ transposed).todense())
    else:
        unit = l2_normalise(np.asarray(vecs, dtype=float))
        for start in range(0, unit.shape[0], block):
            yield start, unit[start : start + block] @ unit.T


def _top_of_row(sims: np.ndarray, k: int) -> list[tuple[int, float]]:
    """Up to k (index, similarity), similarity descending then index ascending. -inf entries are never returned."""
    valid = np.flatnonzero(np.isfinite(sims))
    if valid.size == 0 or k <= 0:
        return []
    if valid.size > k:
        threshold = np.partition(sims[valid], valid.size - k)[valid.size - k]
        valid = valid[sims[valid] >= threshold]  # keeps every tie at the cut, so the cut itself is by index
    order = np.lexsort((valid, -sims[valid]))[:k]
    return [(int(valid[i]), float(sims[valid[i]])) for i in order]


def top_neighbours(vecs: Any, kinds: Sequence[str], k: int = TOP_K) -> list[list[tuple[int, float]]]:
    """Cosine top-k for every row: same kind only (food never pairs with drink), never the row itself.

    Returns one list per row of (neighbour index, similarity), best first, ties by index. A row with fewer
    than ``k`` valid neighbours gets only the valid ones; a zero vector has similarity 0.0 to everything.
    """
    n = vecs.shape[0]
    if len(kinds) != n:
        raise ValueError("kinds must have one entry per vector")
    kind_arr = np.asarray([str(x) for x in kinds], dtype=object)
    out: list[list[tuple[int, float]]] = []
    for start, sims in _similarity_blocks(vecs):
        sims = np.clip(np.nan_to_num(sims, nan=0.0, posinf=1.0, neginf=-1.0), -1.0, 1.0)
        for offset in range(sims.shape[0]):
            i = start + offset
            row = sims[offset]
            row[kind_arr != kind_arr[i]] = -np.inf
            row[i] = -np.inf
            out.append(_top_of_row(row, k))
    return out


def category_recall_at_k(
    vecs: Any,
    categories: Sequence[str | None],
    kinds: Sequence[str] | None = None,
    k: int = 10,
    queries: Sequence[int] | None = None,
) -> tuple[float | None, int]:
    """Recall@k where a neighbour is a hit when it shares the query product's category.

    Per query: hits in the top k, divided by min(k, number of other products in that category). Queries with
    no category or no other product in their category are left out. Returns (mean recall, queries counted).
    """
    n = vecs.shape[0]
    cats = np.asarray([c if c else None for c in categories], dtype=object)
    kind_arr = None if kinds is None else np.asarray([str(x) for x in kinds], dtype=object)
    wanted = None if queries is None else {int(q) for q in queries}
    scores: list[float] = []
    for start, sims in _similarity_blocks(vecs):
        sims = np.nan_to_num(sims, nan=0.0)
        for offset in range(sims.shape[0]):
            i = start + offset
            if (wanted is not None and i not in wanted) or cats[i] is None:
                continue
            row = sims[offset]
            if kind_arr is not None:
                row[kind_arr != kind_arr[i]] = -np.inf
            row[i] = -np.inf
            same = (cats == cats[i]) & np.isfinite(row)
            relevant = int(same.sum())
            if relevant == 0:
                continue
            top = _top_of_row(row, k)
            hits = sum(1 for j, _ in top if same[j])
            scores.append(hits / min(k, relevant))
    if not scores or n == 0:
        return None, 0
    return float(np.mean(scores)), len(scores)


def pick_weight(
    text: np.ndarray,
    nutrients: np.ndarray,
    categories: Sequence[str | None],
    kinds: Sequence[str] | None = None,
    queries: Sequence[int] | None = None,
    grid: Sequence[float] = WEIGHT_GRID,
) -> tuple[float, dict[str, float | None]]:
    """Nutrient weight with the best Recall@10 on the given validation queries. Ties go to the smaller weight."""
    results: dict[str, float | None] = {}
    best_w, best = DEFAULT_WEIGHT, None
    for w in grid:
        recall, _ = category_recall_at_k(joined_vectors(text, nutrients, w), categories, kinds, 10, queries)
        results[str(w)] = recall
        if recall is not None and (best is None or recall > best):
            best_w, best = float(w), recall
    return best_w, results


# ----------------------------------------------------------------------------------------------------------------------
# Embedders
# ----------------------------------------------------------------------------------------------------------------------


def product_text(p: Product) -> str:
    return training_text(p.name, p.ingredients_text)


def fit_tfidf(names: Sequence[str]):
    """The baseline vectoriser: character n-grams within word boundaries."""
    from sklearn.feature_extraction.text import TfidfVectorizer

    return TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 4)).fit(list(names))


class TfidfEmbedder:
    """Baseline text vectors from product names. ``svd`` (optional) reduces them to a small dense vector."""

    field = "name"

    def __init__(self, vectoriser: Any, svd: Any = None, description: str = "tfidf") -> None:
        self.vectoriser = vectoriser
        self.svd = svd
        self.description = description

    @classmethod
    def fit(cls, names: Sequence[str], max_dims: int = 256, seed: int = 7) -> TfidfEmbedder:
        from sklearn.decomposition import TruncatedSVD

        vectoriser = fit_tfidf(names)
        matrix = vectoriser.transform(list(names))
        dims = min(max_dims, matrix.shape[0] - 1, matrix.shape[1] - 1)
        if dims < 2:
            return cls(vectoriser, None, "tfidf char_wb 2-4")
        svd = TruncatedSVD(n_components=dims, random_state=seed).fit(matrix)
        return cls(vectoriser, svd, f"tfidf char_wb 2-4 + svd {dims}")

    @classmethod
    def stateless(cls, n_features: int = 4096) -> TfidfEmbedder:
        """Hashed character n-grams: nothing is fitted, so no row of any source is used for training."""
        from sklearn.feature_extraction.text import HashingVectorizer

        vectoriser = HashingVectorizer(
            analyzer="char_wb", ngram_range=(2, 4), n_features=n_features, alternate_sign=False, norm="l2"
        )
        return cls(vectoriser, None, f"hashed char_wb 2-4, {n_features} buckets, nothing fitted")

    def encode(self, texts: Sequence[str]) -> np.ndarray:
        if len(texts) == 0:
            return np.zeros((0, self.dims), dtype=np.float32)
        matrix = self.vectoriser.transform([str(t) for t in texts])
        dense = self.svd.transform(matrix) if self.svd is not None else np.asarray(matrix.todense())
        return np.asarray(dense, dtype=np.float32)

    @property
    def dims(self) -> int:
        if self.svd is not None:
            return int(self.svd.n_components)
        vocabulary = getattr(self.vectoriser, "vocabulary_", None)
        return len(vocabulary) if vocabulary is not None else int(self.vectoriser.n_features)

    def save(self, model_dir: str | Path) -> None:
        import joblib

        joblib.dump(
            {"vectoriser": self.vectoriser, "svd": self.svd, "description": self.description},
            Path(model_dir, BASELINE_FILE),
        )
        marker = {"text_vectors": self.description, "file": BASELINE_FILE, "field": self.field}
        Path(model_dir, BASELINE_MARKER).write_text(json.dumps(marker, indent=2), encoding="utf-8")

    @classmethod
    def load(cls, model_dir: str | Path) -> TfidfEmbedder:
        import joblib

        # joblib files are pickles: only ever load one this project wrote into its own private MODEL_DIR.
        state = joblib.load(Path(model_dir, BASELINE_FILE))
        return cls(state["vectoriser"], state["svd"], state.get("description", "tfidf"))


class EncoderEmbedder:
    """A sentence-transformers encoder saved under ``<model dir>/encoder``. Not exercised by the test suite."""

    field = "text"

    def __init__(self, model: Any, description: str = BASE_ENCODER) -> None:
        self.model = model
        self.description = description

    @classmethod
    def load(cls, model_dir: str | Path) -> EncoderEmbedder:
        from sentence_transformers import SentenceTransformer

        return cls(SentenceTransformer(str(Path(model_dir, ENCODER_DIR))), f"fine-tuned {BASE_ENCODER}")

    def encode(self, texts: Sequence[str]) -> np.ndarray:
        vectors = self.model.encode(
            [str(t) for t in texts], batch_size=64, convert_to_numpy=True, show_progress_bar=False
        )
        return np.asarray(vectors, dtype=np.float32)

    def save(self, model_dir: str | Path) -> None:
        self.model.save(str(Path(model_dir, ENCODER_DIR)))


def load_embedder(model_dir: str | Path):
    """The embedder a substitutes model directory ships: the baseline when its marker is there, else the encoder."""
    model_dir = Path(model_dir)
    if (model_dir / BASELINE_MARKER).exists():
        return TfidfEmbedder.load(model_dir)
    if (model_dir / ENCODER_DIR).is_dir():
        return EncoderEmbedder.load(model_dir)
    raise FileNotFoundError(f"{model_dir} holds neither {BASELINE_MARKER} nor an {ENCODER_DIR}/ directory")


def train_encoder(
    pairs: Sequence[tuple[str, str]],
    work_dir: str | Path,
    base: str | Path = BASE_ENCODER,
    epochs: float = 1.0,
    batch_size: int = 64,
    learning_rate: float = 2e-5,
    seed: int = 7,
) -> EncoderEmbedder:
    """Fine-tune the multilingual MiniLM encoder with MultipleNegativesRankingLoss.

    Written for the sentence-transformers v3+ trainer interface (``SentenceTransformerTrainer`` with a
    ``datasets.Dataset``); ``model.fit`` is the legacy interface and is not used. Downloads the base model on
    first use and wants a GPU, so run it in a GPU notebook. NOT run by the test suite or on the build machine.
    """
    import torch
    from datasets import Dataset
    from sentence_transformers import (
        SentenceTransformer,
        SentenceTransformerTrainer,
        SentenceTransformerTrainingArguments,
    )
    from sentence_transformers.losses import MultipleNegativesRankingLoss
    from sentence_transformers.training_args import BatchSamplers

    if not pairs:
        raise ValueError("no training pairs")
    model = SentenceTransformer(str(base))
    dataset = Dataset.from_dict({"anchor": [a for a, _ in pairs], "positive": [b for _, b in pairs]})
    args = SentenceTransformerTrainingArguments(
        output_dir=str(Path(work_dir, "checkpoints")),
        num_train_epochs=epochs,
        per_device_train_batch_size=batch_size,
        learning_rate=learning_rate,
        warmup_ratio=0.1,
        fp16=bool(torch.cuda.is_available()),
        # In-batch negatives: two copies of one text in a batch would be a false negative.
        batch_sampler=BatchSamplers.NO_DUPLICATES,
        save_strategy="no",
        logging_steps=100,
        report_to="none",
        seed=seed,
    )
    trainer = SentenceTransformerTrainer(
        model=model, args=args, train_dataset=dataset, loss=MultipleNegativesRankingLoss(model)
    )
    trainer.train()
    return EncoderEmbedder(model, f"fine-tuned {BASE_ENCODER}")


def embed_products(embedder: Any, products: Sequence[Product]) -> np.ndarray:
    """Text vectors for catalogue products, using the field the embedder was built for."""
    if getattr(embedder, "field", "text") == "name":
        texts = [p.name for p in products]
    else:
        texts = [product_text(p) for p in products]
    return np.asarray(embedder.encode(texts), dtype=np.float32)


def product_vectors(embedder: Any, products: Sequence[Product], scaler: dict[str, Any], w: float) -> np.ndarray:
    """Joined vectors (float32) for catalogue products."""
    if not products:
        return np.zeros((0, 0), dtype=np.float32)
    text = embed_products(embedder, products)
    nutrients = nutrient_vectors(nutrient_matrix([p.nutrients() for p in products]), scaler)
    return joined_vectors(text, nutrients, w).astype(np.float32)

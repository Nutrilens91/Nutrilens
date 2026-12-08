"""nutrirec service: orders the candidates it is sent. It never adds, drops or filters one.

Request bodies are never logged. The only log lines are start-up model loading and failures, by exception
type, without secrets or request content.
"""

from __future__ import annotations

import hmac
import logging
import os
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Annotated, Any

import numpy as np
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from nutrirec.db import valid_version
from nutrirec.features.names import NAMES, SERVICE_NAMES
from nutrirec.models import ranker as ranker_model
from nutrirec.models.taste import VectorStore, apply_taste_band, taste_profile, taste_scores

log = logging.getLogger("nutrirec")

STUB_VERSION = "stub-0"
# top_features is computed for this many of the best-placed candidates (the rest get []). The default covers
# every candidate a request may carry. Lower it if latency matters more than explanations far down the list.
EXPLAIN_TOP_N = int(os.environ.get("EXPLAIN_TOP_N", "100"))
_NAME_SET = frozenset(NAMES)

SECRET = os.environ["RECOMMENDER_SECRET"].encode()
if len(SECRET) < 32:
    raise RuntimeError("RECOMMENDER_SECRET must be at least 32 characters.")


# ----------------------------------------------------------------------------------------------------------------------
# Models held in memory
# ----------------------------------------------------------------------------------------------------------------------


@dataclass
class ModelState:
    ranker_version: str | None = None
    booster: Any = None
    feature_names: list[str] = field(default_factory=list)
    substitutes_version: str | None = None
    vectors: VectorStore | None = None


def _load_ranker(model_dir: Path, version: str) -> tuple[Any, list[str]]:
    import lightgbm as lgb

    if not valid_version(version):
        raise ValueError("unsafe ranker version name")
    path = model_dir / version / "model.txt"
    if not path.is_file():
        raise FileNotFoundError("model.txt is missing")
    booster = lgb.Booster(model_file=str(path))
    names = [str(n) for n in booster.feature_name()]
    unknown = [n for n in names if n not in _NAME_SET and n not in SERVICE_NAMES]
    if unknown or len(set(names)) != len(names):
        raise ValueError("the model's feature names are not a subset of NAMES + SERVICE_NAMES")
    return booster, names


def load_models(
    model_dir: str | Path, ranker_version: str | None = None, substitutes_version: str | None = None
) -> ModelState:
    """Load what can be loaded. Anything that fails is left out, so the service falls back to the stub."""
    model_dir = Path(model_dir)
    state = ModelState()
    if ranker_version:
        try:
            state.booster, state.feature_names = _load_ranker(model_dir, ranker_version)
            state.ranker_version = ranker_version
            log.info("ranker loaded: %s (%d features)", ranker_version, len(state.feature_names))
        except Exception as exc:  # noqa: BLE001 - any failure means "run on the stub"
            log.warning("ranker not loaded (%s); serving the stub", type(exc).__name__)
    if substitutes_version:
        try:
            if not valid_version(substitutes_version):
                raise ValueError("unsafe substitutes version name")
            state.vectors = VectorStore.load(str(model_dir / substitutes_version / "vectors.npz"))
            state.substitutes_version = substitutes_version
            log.info("product vectors loaded: %s (%d products)", substitutes_version, len(state.vectors))
        except Exception as exc:  # noqa: BLE001
            log.warning("product vectors not loaded (%s); taste ordering is off", type(exc).__name__)
    return state


def load_from_environment() -> ModelState:
    """Live versions from rec_models (read-only role), then the files under MODEL_DIR. Never raises."""
    url = os.environ.get("DATABASE_URL_RO", "")
    if not url:
        log.info("DATABASE_URL_RO is not set: no live model, no vectors, serving the stub")
        return ModelState()
    try:
        from nutrirec.db import connect, read_live_versions

        with connect(url, connect_timeout=5) as conn:
            live = read_live_versions(conn)
    except Exception as exc:  # noqa: BLE001 - never log the exception text: it can carry connection details
        log.warning("could not read live model versions (%s); serving the stub", type(exc).__name__)
        return ModelState()
    return load_models(os.environ.get("MODEL_DIR", "./artifacts"), live.get("ranker"), live.get("substitutes"))


@asynccontextmanager
async def lifespan(app: FastAPI):
    try:
        app.state.models = load_from_environment()
    except Exception as exc:  # noqa: BLE001
        log.warning("start-up model loading failed (%s); serving the stub", type(exc).__name__)
        app.state.models = ModelState()
    yield


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
app.state.models = ModelState()


@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
    """422 with where and why, but without echoing the submitted values back (the default handler does)."""
    errors = [
        {
            "loc": [str(part)[:80] for part in e.get("loc", ())][:6],
            "type": str(e.get("type", "")),
            "msg": str(e.get("msg", "")),
        }
        for e in exc.errors()[:20]
    ]
    return JSONResponse(status_code=422, content={"detail": errors})


# ----------------------------------------------------------------------------------------------------------------------
# Contract
# ----------------------------------------------------------------------------------------------------------------------


def auth(authorization: Annotated[str | None, Header()] = None) -> None:
    if authorization is None or not hmac.compare_digest(authorization.encode(), b"Bearer " + SECRET):
        raise HTTPException(status_code=401, detail="unauthorised")


FeatureValue = Annotated[float, Field(allow_inf_nan=False)]


class Scanned(BaseModel):
    id: str
    kind: str


class Profile(BaseModel):
    conditions: list[str] = Field(max_length=24)


class Candidate(BaseModel):
    id: str = Field(pattern=r"^[a-zA-Z0-9-]{2,80}$")
    features: dict[str, FeatureValue | None]


class RankRequest(BaseModel):
    scanned: Scanned
    profile: Profile
    history: list[str] = Field(default_factory=list, max_length=50)
    candidates: list[Candidate] = Field(max_length=100)


@app.get("/health")
def health() -> dict[str, bool]:
    return {"ok": True}


@app.get("/version", dependencies=[Depends(auth)])
def version() -> dict[str, str | None]:
    state: ModelState = app.state.models
    return {"ranker": state.ranker_version or STUB_VERSION, "substitutes": state.substitutes_version}


def _validate(candidates: list[Candidate]) -> None:
    seen: set[str] = set()
    for c in candidates:
        if c.id in seen:
            raise HTTPException(status_code=422, detail="duplicate candidate id")
        seen.add(c.id)
        if c.features.keys() != _NAME_SET:
            # Names only, never values.
            missing = sorted(_NAME_SET - c.features.keys())[:5]
            unknown = sorted(str(k)[:40] for k in c.features.keys() - _NAME_SET)[:5]
            raise HTTPException(
                status_code=422,
                detail={"error": "feature names differ from the contract", "missing": missing, "unknown": unknown},
            )


def _stub(candidates: list[Candidate]) -> dict[str, Any]:
    """Order by score_delta descending (None counts as 0). Python's sort is stable, so ties keep request order."""
    scored = [(c.id, float(c.features.get("score_delta") or 0.0)) for c in candidates]
    scored.sort(key=lambda pair: -pair[1])
    return {"model": STUB_VERSION, "ranked": [{"id": i, "score": s, "top_features": []} for i, s in scored]}


def _model_rank(req: RankRequest, state: ModelState) -> dict[str, Any]:
    ids = [c.id for c in req.candidates]
    taste = taste_scores(taste_profile(req.history, state.vectors), ids, state.vectors)
    history = set(req.history)

    rows: list[list[float | None]] = []
    for row, c in enumerate(req.candidates):
        values: list[float | None] = []
        for name in state.feature_names:
            if name == "taste_score":
                values.append(taste[row])
            elif name == "seen_before":
                values.append(1.0 if c.id in history else 0.0)
            else:
                values.append(c.features.get(name))
        rows.append(values)
    X = np.array(rows, dtype=float).reshape(len(ids), len(state.feature_names))  # None becomes NaN

    scores = ranker_model.predict(state.booster, X)
    if scores.shape != (len(ids),) or not np.all(np.isfinite(scores)):
        raise ValueError("model returned unusable scores")

    by_score = np.lexsort((np.arange(len(ids)), -scores))  # score descending, ties keep request order
    order, moved = apply_taste_band([float(scores[i]) for i in by_score], [taste[i] for i in by_score])
    final = [int(by_score[position]) for position in order]

    # Contributions are the expensive part of a request, so they can be limited to the first few places.
    explained = final[: max(0, EXPLAIN_TOP_N)]
    tops = dict(
        zip(explained, ranker_model.top_features(state.booster, X[explained], state.feature_names), strict=True)
    )

    ranked = []
    for position, i in zip(order, final, strict=True):
        top = list(tops.get(i, []))
        if position in moved and "taste_score" not in top:
            top.append("taste_score")
        ranked.append({"id": ids[i], "score": float(scores[i]), "top_features": top})
    return {"model": state.ranker_version, "ranked": ranked}


@app.post("/rank", dependencies=[Depends(auth)])
def rank(req: RankRequest) -> dict[str, Any]:
    _validate(req.candidates)
    state: ModelState = app.state.models
    if state.booster is None:
        return _stub(req.candidates)
    if not req.candidates:
        return {"model": state.ranker_version, "ranked": []}
    try:
        result = _model_rank(req, state)
    except Exception as exc:  # noqa: BLE001 - a model fault must not take the endpoint down
        log.error("ranker failed on a request (%s); answered with the stub", type(exc).__name__)
        return _stub(req.candidates)
    # The service only orders what it was sent: exactly those ids, each once.
    if sorted(r["id"] for r in result["ranked"]) != sorted(c.id for c in req.candidates):
        log.error("ranker output did not match the candidate ids; answered with the stub")
        return _stub(req.candidates)
    return result

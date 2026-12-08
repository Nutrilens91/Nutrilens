from __future__ import annotations

import os

import numpy as np
import pytest

from helpers import SECRET, train_tiny_booster

# Must be set before nutrirec.api.main is imported.
os.environ["RECOMMENDER_SECRET"] = SECRET
os.environ.pop("DATABASE_URL_RO", None)


@pytest.fixture(scope="session")
def model_dir(tmp_path_factory):
    """MODEL_DIR with a tiny ranker (ranker-test.1) and product vectors (substitutes-test.1)."""
    root = tmp_path_factory.mktemp("artifacts")
    (root / "ranker-test.1").mkdir()
    train_tiny_booster().save_model(str(root / "ranker-test.1" / "model.txt"))
    (root / "substitutes-test.1").mkdir()
    rng = np.random.default_rng(11)
    ids = np.array([f"vec-{i:03d}" for i in range(40)], dtype=str)
    np.savez(root / "substitutes-test.1" / "vectors.npz", ids=ids, vectors=rng.normal(size=(40, 12)).astype("float32"))
    return root


@pytest.fixture()
def client():
    """The app on the stub (no model, no vectors)."""
    from fastapi.testclient import TestClient

    from nutrirec.api import main

    main.app.state.models = main.ModelState()
    yield TestClient(main.app)
    main.app.state.models = main.ModelState()


@pytest.fixture(params=["stub", "ranker", "ranker+vectors"])
def any_client(request, client, model_dir):
    """The same app in every serving state. Tests using this run once per state."""
    from nutrirec.api import main

    if request.param == "ranker":
        main.app.state.models = main.load_models(model_dir, "ranker-test.1")
        assert main.app.state.models.booster is not None
    elif request.param == "ranker+vectors":
        main.app.state.models = main.load_models(model_dir, "ranker-test.1", "substitutes-test.1")
        assert main.app.state.models.booster is not None and main.app.state.models.vectors is not None
    client.state_name = request.param
    return client

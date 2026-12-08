import logging

import numpy as np
import pytest

from helpers import AUTH, random_features, random_id, rank_body
from nutrirec.features.names import NAMES


def test_health_needs_no_auth(client):
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"ok": True}


@pytest.mark.parametrize("path", ["/docs", "/redoc", "/openapi.json"])
def test_no_api_docs(client, path):
    assert client.get(path).status_code == 404


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"Authorization": "Bearer wrong"},
        {"Authorization": AUTH["Authorization"].removeprefix("Bearer ")},
        {"Authorization": AUTH["Authorization"] + "x"},
        {"Authorization": "bearer " + AUTH["Authorization"][7:]},
    ],
)
def test_rank_and_version_need_the_bearer_token(client, headers):
    body = rank_body(["ab", "cd"], np.random.default_rng(0))
    assert client.post("/rank", json=body, headers=headers).status_code == 401
    assert client.get("/version", headers=headers).status_code == 401


def test_version(any_client):
    out = any_client.get("/version", headers=AUTH).json()
    if any_client.state_name == "stub":
        assert out == {"ranker": "stub-0", "substitutes": None}
    elif any_client.state_name == "ranker":
        assert out == {"ranker": "ranker-test.1", "substitutes": None}
    else:
        assert out == {"ranker": "ranker-test.1", "substitutes": "substitutes-test.1"}


@pytest.mark.parametrize("seed", range(40))
def test_rank_returns_exactly_the_ids_it_was_sent(any_client, seed):
    """Holds for the stub and for every model: same ids, each once, nothing added, nothing dropped."""
    rng = np.random.default_rng(seed)
    n = int(rng.choice([0, 1, 2, 3, 17, 100])) if seed < 12 else int(rng.integers(0, 101))
    ids: list[str] = []
    while len(ids) < n:
        candidate = f"vec-{int(rng.integers(0, 40)):03d}" if rng.random() < 0.3 else random_id(rng)
        if candidate not in ids:
            ids.append(candidate)
    history = [f"vec-{int(i):03d}" for i in rng.integers(0, 40, size=int(rng.integers(0, 8)))]
    response = any_client.post("/rank", json=rank_body(ids, rng, history), headers=AUTH)
    assert response.status_code == 200
    out = response.json()
    returned = [r["id"] for r in out["ranked"]]
    assert sorted(returned) == sorted(ids)
    assert len(returned) == len(set(returned)) == len(ids)
    assert out["model"] == ("stub-0" if any_client.state_name == "stub" else "ranker-test.1")
    for r in out["ranked"]:
        assert set(r) == {"id", "score", "top_features"}
        assert isinstance(r["score"], float)
        assert set(r["top_features"]) <= set(NAMES) | {"taste_score"}


def test_422_on_unknown_feature_name(any_client):
    body = rank_body(["ab", "cd"], np.random.default_rng(1))
    body["candidates"][1]["features"]["not_a_feature"] = 1.0
    assert any_client.post("/rank", json=body, headers=AUTH).status_code == 422


def test_422_on_missing_feature_name(any_client):
    body = rank_body(["ab", "cd"], np.random.default_rng(1))
    del body["candidates"][0]["features"]["similarity"]
    assert any_client.post("/rank", json=body, headers=AUTH).status_code == 422


def test_422_when_a_service_computed_name_is_sent(any_client):
    body = rank_body(["ab"], np.random.default_rng(1))
    body["candidates"][0]["features"]["taste_score"] = 0.5
    assert any_client.post("/rank", json=body, headers=AUTH).status_code == 422


def test_422_on_duplicate_ids(any_client):
    body = rank_body(["ab", "cd"], np.random.default_rng(1))
    body["candidates"][1]["id"] = "ab"
    assert any_client.post("/rank", json=body, headers=AUTH).status_code == 422


@pytest.mark.parametrize("bad_id", ["a", "has space", "semi;colon", "x" * 81, "under_score"])
def test_422_on_bad_candidate_id(client, bad_id):
    body = rank_body(["ab"], np.random.default_rng(1))
    body["candidates"][0]["id"] = bad_id
    assert client.post("/rank", json=body, headers=AUTH).status_code == 422


def test_422_on_too_many_candidates_history_or_conditions(client):
    rng = np.random.default_rng(1)
    body = rank_body([f"id-{i}" for i in range(101)], rng)
    assert client.post("/rank", json=body, headers=AUTH).status_code == 422
    body = rank_body(["ab"], rng, history=["h"] * 51)
    assert client.post("/rank", json=body, headers=AUTH).status_code == 422
    body = rank_body(["ab"], rng)
    body["profile"]["conditions"] = ["c"] * 25
    assert client.post("/rank", json=body, headers=AUTH).status_code == 422


def test_422_on_non_finite_feature_value(client):
    body = rank_body(["ab"], np.random.default_rng(1))
    raw = __import__("json").dumps(body).replace('"score_delta": ', '"score_delta": NaN, "x": ', 1)
    headers = {**AUTH, "Content-Type": "application/json"}
    assert client.post("/rank", content=raw, headers=headers).status_code == 422


def test_stub_orders_by_score_delta_none_as_zero_ties_in_request_order(client):
    deltas = {"aa": 1.0, "bb": None, "cc": 5.0, "dd": 0.0, "ee": -2.0, "ff": 1.0}
    rng = np.random.default_rng(4)
    candidates = []
    for cid, delta in deltas.items():
        features = random_features(rng)
        features["score_delta"] = delta
        candidates.append({"id": cid, "features": features})
    body = {"scanned": {"id": "s", "kind": "food"}, "profile": {"conditions": []}, "candidates": candidates}
    out = client.post("/rank", json=body, headers=AUTH).json()
    assert out["model"] == "stub-0"
    assert [r["id"] for r in out["ranked"]] == ["cc", "aa", "ff", "bb", "dd", "ee"]
    assert [r["score"] for r in out["ranked"]] == [5.0, 1.0, 1.0, 0.0, 0.0, -2.0]
    assert all(r["top_features"] == [] for r in out["ranked"])


def test_ranker_scores_descend_and_top_features_are_positive_contributions(client, model_dir):
    from nutrirec.api import main

    main.app.state.models = main.load_models(model_dir, "ranker-test.1")
    rng = np.random.default_rng(9)
    body = rank_body([f"id-{i}" for i in range(60)], rng)
    out = client.post("/rank", json=body, headers=AUTH).json()
    scores = [r["score"] for r in out["ranked"]]
    assert scores == sorted(scores, reverse=True)  # no vectors, so no taste reordering
    assert all(len(r["top_features"]) <= 3 for r in out["ranked"])
    assert any(r["top_features"] for r in out["ranked"])

    # check one candidate against LightGBM directly
    state = main.app.state.models
    first = next(c for c in body["candidates"] if c["id"] == out["ranked"][0]["id"])
    row = np.array([[np.nan if first["features"][n] is None else first["features"][n] for n in NAMES]])
    assert out["ranked"][0]["score"] == pytest.approx(float(state.booster.predict(row)[0]))
    contrib = state.booster.predict(row, pred_contrib=True)[0][:-1]
    expected = [NAMES[i] for i in np.argsort(-contrib)[:3] if contrib[i] > 0]
    assert set(out["ranked"][0]["top_features"]) == set(expected)


def test_taste_orders_candidates_with_equal_scores(client, model_dir):
    from nutrirec.api import main

    main.app.state.models = main.load_models(model_dir, "ranker-test.1", "substitutes-test.1")
    features = random_features(np.random.default_rng(3), none_rate=0.0)
    ids = ["vec-001", "vec-002", "no-vector", "vec-030"]
    body = {
        "scanned": {"id": "s", "kind": "food"},
        "profile": {"conditions": []},
        "history": ["vec-030"],
        "candidates": [{"id": i, "features": features} for i in ids],
    }
    out = client.post("/rank", json=body, headers=AUTH).json()
    assert sorted(r["id"] for r in out["ranked"]) == sorted(ids)
    assert len({r["score"] for r in out["ranked"]}) == 1
    assert out["ranked"][0]["id"] == "vec-030"  # identical to the history item
    assert "taste_score" in out["ranked"][0]["top_features"]

    body["history"] = []
    out = client.post("/rank", json=body, headers=AUTH).json()
    assert [r["id"] for r in out["ranked"]] == ids
    assert all("taste_score" not in r["top_features"] for r in out["ranked"])


def test_load_failures_leave_the_stub(tmp_path, model_dir, caplog):
    from nutrirec.api import main

    assert main.load_models(tmp_path, "ranker-missing.1", "substitutes-missing.1").booster is None
    (tmp_path / "ranker-bad.1").mkdir()
    (tmp_path / "ranker-bad.1" / "model.txt").write_text("this is not a model", encoding="utf-8")
    state = main.load_models(tmp_path, "ranker-bad.1")
    assert state.booster is None and state.ranker_version is None
    # version names are directory names: nothing outside MODEL_DIR may be reached
    assert main.load_models(model_dir / "substitutes-test.1", "../ranker-test.1").booster is None
    (tmp_path / "substitutes-bad.1").mkdir()
    (tmp_path / "substitutes-bad.1" / "vectors.npz").write_bytes(b"nope")
    assert main.load_models(tmp_path, None, "substitutes-bad.1").vectors is None


def test_model_with_foreign_feature_names_is_refused(tmp_path):
    import lightgbm as lgb

    from nutrirec.api import main

    rng = np.random.default_rng(0)
    X = rng.normal(size=(200, 3))
    booster = lgb.train(
        {"objective": "regression", "verbose": -1, "num_threads": 1},
        lgb.Dataset(X, X[:, 0], feature_name=["score_delta", "something_else", "cand_score"]),
        num_boost_round=3,
    )
    (tmp_path / "ranker-odd.1").mkdir()
    booster.save_model(str(tmp_path / "ranker-odd.1" / "model.txt"))
    assert main.load_models(tmp_path, "ranker-odd.1").booster is None


def test_a_failing_model_falls_back_to_the_stub(client):
    from nutrirec.api import main

    class Broken:
        def predict(self, *args, **kwargs):
            raise RuntimeError("boom")

    main.app.state.models = main.ModelState(ranker_version="ranker-x", booster=Broken(), feature_names=list(NAMES))
    ids = ["ab", "cd", "ef"]
    out = client.post("/rank", json=rank_body(ids, np.random.default_rng(0)), headers=AUTH).json()
    assert out["model"] == "stub-0"
    assert sorted(r["id"] for r in out["ranked"]) == ids


def test_startup_without_database_url_runs_on_the_stub(monkeypatch):
    from fastapi.testclient import TestClient

    from nutrirec.api import main

    monkeypatch.delenv("DATABASE_URL_RO", raising=False)
    with TestClient(main.app) as started:
        assert started.get("/version", headers=AUTH).json() == {"ranker": "stub-0", "substitutes": None}


def test_startup_with_an_unreachable_database_runs_on_the_stub(monkeypatch, caplog):
    from fastapi.testclient import TestClient

    from nutrirec.api import main

    monkeypatch.setenv("DATABASE_URL_RO", "postgresql://reader:PASSWORD-MARKER@127.0.0.1:1/nothing")
    with caplog.at_level(logging.DEBUG), TestClient(main.app) as started:
        assert started.get("/health").json() == {"ok": True}
        assert started.get("/version", headers=AUTH).json()["ranker"] == "stub-0"
    assert "PASSWORD-MARKER" not in caplog.text


def test_request_bodies_and_secrets_never_reach_the_logs(any_client, caplog, capfd):
    marker = "BODY-MARKER-7f3a9c"
    rng = np.random.default_rng(5)
    with caplog.at_level(logging.DEBUG):
        ok = rank_body([f"{marker}-1", f"{marker}-2"], rng, history=[marker])
        ok["scanned"]["id"] = marker
        ok["profile"]["conditions"] = [marker]
        assert any_client.post("/rank", json=ok, headers=AUTH).status_code == 200

        invalid = rank_body([f"{marker}-3"], rng)
        invalid["candidates"][0]["features"][marker] = 1.0
        assert any_client.post("/rank", json=invalid, headers=AUTH).status_code == 422

        malformed = '{"scanned": "' + marker
        headers = {**AUTH, "Content-Type": "application/json"}
        assert any_client.post("/rank", content=malformed, headers=headers).status_code == 422

        assert any_client.post("/rank", json=ok, headers={"Authorization": "Bearer " + marker}).status_code == 401
    captured = capfd.readouterr()
    for text in (caplog.text, captured.out, captured.err):
        assert marker not in text
        assert AUTH["Authorization"][7:] not in text


def test_explanations_can_be_limited_to_the_first_places(client, model_dir, monkeypatch):
    from nutrirec.api import main

    main.app.state.models = main.load_models(model_dir, "ranker-test.1")
    body = rank_body([f"id-{i}" for i in range(30)], np.random.default_rng(9))
    full = client.post("/rank", json=body, headers=AUTH).json()
    monkeypatch.setattr(main, "EXPLAIN_TOP_N", 4)
    limited = client.post("/rank", json=body, headers=AUTH).json()
    assert [r["id"] for r in limited["ranked"]] == [r["id"] for r in full["ranked"]]
    assert [r["score"] for r in limited["ranked"]] == [r["score"] for r in full["ranked"]]
    assert limited["ranked"][:4] == full["ranked"][:4]
    assert all(r["top_features"] == [] for r in limited["ranked"][4:])
    monkeypatch.setattr(main, "EXPLAIN_TOP_N", 0)
    none = client.post("/rank", json=body, headers=AUTH).json()
    assert all(r["top_features"] == [] for r in none["ranked"]) and len(none["ranked"]) == 30

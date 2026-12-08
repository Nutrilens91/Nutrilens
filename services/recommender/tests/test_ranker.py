import json

import numpy as np
import pytest

from helpers import synthetic_ranking, train_tiny_booster, write_judgments
from nutrirec.features.names import NAMES
from nutrirec.models import ranker


def test_split_is_deterministic_60_20_20():
    ids = [f"scan-{i}" for i in range(20000)]
    labels = [ranker.split_of(i) for i in ids]
    assert labels == [ranker.split_of(i) for i in ids]
    share = {name: labels.count(name) / len(labels) for name in ("train", "val", "test")}
    assert share["train"] == pytest.approx(0.6, abs=0.02)
    assert share["val"] == pytest.approx(0.2, abs=0.02)
    assert share["test"] == pytest.approx(0.2, abs=0.02)


def test_top_features_are_the_largest_strictly_positive_contributions():
    booster = train_tiny_booster()
    X, _, _ = synthetic_ranking(5, 10, seed=1)
    tops = ranker.top_features(booster, X, NAMES)
    contrib = booster.predict(X, pred_contrib=True)[:, :-1]
    assert len(tops) == X.shape[0]
    for row, names in zip(contrib, tops, strict=True):
        assert len(names) <= 3
        positive = sorted((v for v in row if v > 0), reverse=True)[:3]
        assert [row[NAMES.index(n)] for n in names] == pytest.approx(positive)
    assert ranker.predict(booster, X) == pytest.approx(booster.predict(X))


def test_system_orders():
    features = {
        "cand_score": np.array([50.0, 80.0, 80.0, np.nan]),
        "cand_general": np.array([9.0, 1.0, 5.0, 9.0]),
        "demand_30d_log": np.array([0.0, 2.0, 1.0, 3.0]),
        "similarity": np.array([0.9, 0.9, 0.1, 0.5]),
    }
    orders = ranker.system_orders(features, np.array([0.1, 0.4, 0.3, 0.2]))
    assert list(orders["rule_sort"]) == [2, 1, 0, 3]  # cand_score desc, then cand_general desc, missing last
    assert list(orders["popularity"]) == [3, 1, 2, 0]
    assert list(orders["similarity"]) == [0, 1, 3, 2]  # ties keep the export order
    assert list(orders["ranker"]) == [1, 2, 3, 0]


@pytest.fixture(scope="module")
def trained(tmp_path_factory):
    pytest.importorskip("pandas", reason="pandas (train extra) is not installed")
    pytest.importorskip("sklearn", reason="scikit-learn (train extra) is not installed: LGBMRanker needs it")
    path = write_judgments(tmp_path_factory.mktemp("judgments") / "judgments.jsonl")
    df = ranker.load_judgments(path)
    splits = ranker.split_frames(df)
    model = ranker.train(splits["train"], splits["val"])
    return path, df, splits, model


def test_load_judgments_and_split(trained):
    _, df, splits, _ = trained
    assert list(df.columns) == ["query_id", "scanned_id", "candidate_id", "grade", *NAMES]
    assert list(df["query_id"]) == sorted(df["query_id"])
    X, y, group = ranker.to_arrays(df)
    assert list(X.columns) == NAMES and len(y) == len(df) and sum(group) == len(df) and set(group) == {8}
    assert set(y) <= {0, 1, 2, 3}
    assert X.isna().to_numpy().any()  # null features arrive as NaN
    scanned = {name: set(part["scanned_id"]) for name, part in splits.items()}
    assert not scanned["train"] & scanned["val"] and not scanned["train"] & scanned["test"]
    assert not scanned["val"] & scanned["test"]
    assert sum(len(part) for part in splits.values()) == len(df)


def test_load_judgments_rejects_bad_lines(tmp_path):
    pytest.importorskip("pandas", reason="pandas (train extra) is not installed")
    good = {"query_id": "q", "scanned_id": "s", "candidate_id": "c", "grade": 1, "features": dict.fromkeys(NAMES, 0.0)}
    cases = {
        "missing": {**good, "features": {n: 0.0 for n in NAMES[1:]}},
        "unknown": {**good, "features": {**good["features"], "extra": 1.0}},
        "grade": {**good, "grade": 4},
    }
    for name, line in cases.items():
        path = tmp_path / f"{name}.jsonl"
        path.write_text(json.dumps(line) + "\n", encoding="utf-8")
        with pytest.raises(ValueError):
            ranker.load_judgments(path)
    two = tmp_path / "two.jsonl"
    two.write_text(json.dumps(good) + "\n" + json.dumps({**good, "scanned_id": "other"}) + "\n", encoding="utf-8")
    with pytest.raises(ValueError, match="more than one scanned_id"):
        ranker.load_judgments(two)


def test_model_uses_the_specified_parameters(trained):
    *_, model = trained
    params = model.get_params()
    for key, value in ranker.RANKER_PARAMS.items():
        assert params[key] == value
    assert params["monotone_constraints"] == ranker.monotone_constraints()
    assert list(model.booster_.feature_name()) == NAMES


def test_raising_score_delta_never_lowers_the_score(trained):
    _, df, _, model = trained
    booster = model.booster_
    rows = df[NAMES].to_numpy(dtype=float)[:200]
    assert rows.shape[0] == 200
    for name in ("score_delta", "cand_score", "general_delta", "cand_general"):
        raised = rows.copy()
        raised[:, NAMES.index(name)] += 10.0
        before, after = ranker.predict(booster, rows), ranker.predict(booster, raised)
        present = ~np.isnan(rows[:, NAMES.index(name)])
        assert present.sum() > 150
        assert np.all(after[present] >= before[present] - 1e-12), name
    # and the model does use score_delta (the test above is not vacuous)
    raised = rows.copy()
    raised[:, 0] += 10.0
    assert np.any(ranker.predict(booster, raised) > ranker.predict(booster, rows) + 1e-9)


def test_evaluate_reports_every_system_with_intervals(trained):
    _, _, splits, model = trained
    metrics = ranker.evaluate(splits["test"], model.booster_)
    assert metrics["n_test_queries"] == splits["test"]["query_id"].nunique()
    assert metrics["bootstrap_resamples"] == 1000
    assert set(metrics["systems"]) == {"rule_sort", "popularity", "similarity", "ranker", "ranker_plus_taste"}
    assert metrics["systems"]["ranker_plus_taste"] is None
    assert metrics["notes"]["ranker_plus_taste"] == "pending event data"
    for system in ranker.SYSTEMS:
        for metric in ("ndcg@3", "mrr"):
            m = metrics["systems"][system][metric]
            assert 0.0 <= m["lo"] <= m["mean"] <= m["hi"] <= 1.0
    diff = metrics["diff_ranker_minus_rule_sort"]["ndcg@3"]
    means = metrics["systems"]
    assert diff["mean"] == pytest.approx(means["ranker"]["ndcg@3"]["mean"] - means["rule_sort"]["ndcg@3"]["mean"])
    # grades follow score_delta, which rule_sort does not look at: the ranker must clearly win here
    assert diff["lo"] > 0 and metrics["release"]["ships"] is True
    assert ranker.meets_release_rule(metrics)
    json.dumps(metrics, allow_nan=False)
    assert ranker.evaluate(splits["test"], model.booster_) == metrics  # seeded


def test_train_cli_writes_artifacts_and_states_the_decision(trained, tmp_path, monkeypatch, capsys):
    from nutrirec.jobs import train_ranker

    path, *_ = trained
    monkeypatch.delenv("DATABASE_URL_JOBS", raising=False)
    assert train_ranker.main([str(path), "--model-dir", str(tmp_path), "--version", "ranker-2026.12.1"]) == 0
    out = capsys.readouterr().out
    assert "Release rule MET" in out and "no rec_models row was inserted" in out
    folder = tmp_path / "ranker-2026.12.1"
    metrics = json.loads((folder / "metrics.json").read_text(encoding="utf-8"))
    card = json.loads((folder / "model_card.json").read_text(encoding="utf-8"))
    assert metrics["release"]["ships"] is True and metrics["version"] == "ranker-2026.12.1"
    assert card["features"] == NAMES and card["features_not_used"] == ["taste_score", "seen_before"]
    assert card["monotone_increasing"] == sorted(["score_delta", "cand_score", "general_delta", "cand_general"])

    # the service loads exactly what training saved
    from nutrirec.api import main

    state = main.load_models(tmp_path, "ranker-2026.12.1")
    assert state.booster is not None and state.feature_names == NAMES


def test_a_ranker_that_cannot_beat_the_rule_sort_stays_a_candidate(tmp_path, monkeypatch, capsys):
    pytest.importorskip("pandas", reason="pandas (train extra) is not installed")
    pytest.importorskip("sklearn", reason="scikit-learn (train extra) is not installed: LGBMRanker needs it")
    from nutrirec.jobs import promote, train_ranker

    # grades follow cand_score, which is exactly what rule_sort orders by
    path = write_judgments(tmp_path / "j.jsonl", signal="cand_score", seed=5)
    monkeypatch.delenv("DATABASE_URL_JOBS", raising=False)
    assert train_ranker.main([str(path), "--model-dir", str(tmp_path), "--version", "ranker-2026.12.2"]) == 0
    assert "Release rule NOT met" in capsys.readouterr().out
    metrics = json.loads((tmp_path / "ranker-2026.12.2" / "metrics.json").read_text(encoding="utf-8"))
    assert metrics["release"]["ships"] is False
    assert metrics["diff_ranker_minus_rule_sort"]["ndcg@3"]["lo"] <= 0
    with pytest.raises(promote.PromotionRefused):
        promote.check_promotable("ranker-2026.12.2", "ranker", "candidate", metrics)

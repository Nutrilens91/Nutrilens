import json

import numpy as np

from nutrirec.features.names import NAMES
from nutrirec.jobs import latency


def test_request_shape():
    body = latency.make_request(100, np.random.default_rng(0))
    assert len(body["candidates"]) == 100
    assert all(set(c["features"]) == set(NAMES) for c in body["candidates"])
    assert any(v is None for c in body["candidates"] for v in c["features"].values())
    json.dumps(body, allow_nan=False)


def test_measure_reports_median_and_p95():
    sent = []
    out = latency.measure(lambda body: sent.append(len(body)) or 200, n_requests=30, n_candidates=5)
    assert len(sent) == 31  # one warm-up request is not timed
    assert out["requests"] == 30 and out["candidates_per_request"] == 5
    assert 0 <= out["median_ms"] <= out["p95_ms"] <= out["max_ms"]


def test_in_process_run(tmp_path, capsys):
    out_file = tmp_path / "latency.json"
    assert latency.main(["--in-process", "--requests", "20", "--candidates", "100", "--out", str(out_file)]) == 0
    result = json.loads(out_file.read_text(encoding="utf-8"))
    assert result["requests"] == 20 and result["model"]["ranker"] == "stub-0"
    assert "in-process" in result["mode"]
    assert '"p95_ms"' in capsys.readouterr().out

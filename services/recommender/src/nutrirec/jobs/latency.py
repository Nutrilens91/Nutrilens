"""Latency check: 1,000 /rank requests of 100 candidates each, median and p95.

    python -m nutrirec.jobs.latency --url http://127.0.0.1:8100        (a running service; needs RECOMMENDER_SECRET)
    python -m nutrirec.jobs.latency --in-process                       (FastAPI TestClient; needs the dev extra)

The in-process figure leaves out the network and the HTTP server, so quote it as such.
"""

from __future__ import annotations

import argparse
import json
import os
import secrets
import time
import urllib.request
from collections.abc import Callable, Sequence
from pathlib import Path

import numpy as np

from nutrirec.features.names import NAMES


def make_request(n_candidates: int, rng: np.random.Generator) -> dict[str, object]:
    candidates = []
    for i in range(n_candidates):
        values = rng.normal(size=len(NAMES))
        features: dict[str, float | None] = {n: float(v) for n, v in zip(NAMES, values, strict=True)}
        features[NAMES[int(rng.integers(0, len(NAMES)))]] = None  # some values are always missing in real traffic
        candidates.append({"id": f"cand-{i:04d}", "features": features})
    return {
        "scanned": {"id": "scanned-0001", "kind": "food"},
        "profile": {"conditions": ["hypertension"]},
        "history": [f"cand-{i:04d}" for i in range(5)],
        "candidates": candidates,
    }


def measure(send: Callable[[bytes], int], n_requests: int, n_candidates: int, seed: int = 7) -> dict[str, object]:
    rng = np.random.default_rng(seed)
    bodies = [json.dumps(make_request(n_candidates, rng)).encode() for _ in range(min(n_requests, 20))]
    send(bodies[0])  # warm-up, not timed
    timings: list[float] = []
    for i in range(n_requests):
        start = time.perf_counter()
        status = send(bodies[i % len(bodies)])
        timings.append((time.perf_counter() - start) * 1000.0)
        if status != 200:
            raise SystemExit(f"request {i} answered {status}")
    return {
        "requests": n_requests,
        "candidates_per_request": n_candidates,
        "median_ms": round(float(np.median(timings)), 3),
        "p95_ms": round(float(np.percentile(timings, 95)), 3),
        "max_ms": round(float(np.max(timings)), 3),
    }


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--url", default="http://127.0.0.1:8100")
    parser.add_argument("--in-process", action="store_true")
    parser.add_argument(
        "--ranker",
        help="in-process only: load this ranker version from MODEL_DIR instead of whatever start-up loaded "
        "(lets a candidate be timed before it is promoted)",
    )
    parser.add_argument("--requests", type=int, default=1000)
    parser.add_argument("--candidates", type=int, default=100)
    parser.add_argument("--out", help="also write the result to this json file")
    args = parser.parse_args(argv)

    if args.in_process:
        os.environ.setdefault("RECOMMENDER_SECRET", secrets.token_hex(32))
        from fastapi.testclient import TestClient

        from nutrirec.api.main import app

        headers = {
            "Authorization": "Bearer " + os.environ["RECOMMENDER_SECRET"],
            "Content-Type": "application/json",
        }
        with TestClient(app) as client:
            if args.ranker:
                from nutrirec.api.main import load_models

                app.state.models = load_models(os.environ.get("MODEL_DIR", "./artifacts"), args.ranker)
                if app.state.models.booster is None:
                    raise SystemExit(f"Could not load ranker {args.ranker} from MODEL_DIR.")
            model = client.get("/version", headers=headers).json()
            result = measure(
                lambda body: client.post("/rank", content=body, headers=headers).status_code,
                args.requests,
                args.candidates,
            )
        result["mode"] = "in-process (no network, no HTTP server)"
    else:
        secret = os.environ.get("RECOMMENDER_SECRET", "")
        if not secret:
            raise SystemExit("RECOMMENDER_SECRET is not set.")
        headers = {"Authorization": "Bearer " + secret, "Content-Type": "application/json"}
        base = args.url.rstrip("/")
        if not base.startswith(("http://", "https://")):
            raise SystemExit("--url must start with http:// or https://")

        def send(body: bytes) -> int:
            request = urllib.request.Request(base + "/rank", data=body, headers=headers, method="POST")
            with urllib.request.urlopen(request, timeout=30) as response:
                response.read()
                return int(response.status)

        with urllib.request.urlopen(urllib.request.Request(base + "/version", headers=headers), timeout=30) as response:
            model = json.loads(response.read())
        result = measure(send, args.requests, args.candidates)
        result["mode"] = f"http ({base})"
    result["model"] = model
    print(json.dumps(result, indent=2))
    if args.out:
        Path(args.out).write_text(json.dumps(result, indent=2), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

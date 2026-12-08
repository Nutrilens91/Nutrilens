"""Helpers shared by the training entry points."""

from __future__ import annotations

import datetime as dt
import json
import subprocess
from pathlib import Path
from typing import Any

LICENCES = {
    "open_food_facts": (
        "Open Database Licence (ODbL) 1.0. Attribution: Open Food Facts contributors, https://openfoodfacts.org. "
        "Share-alike applies to derived databases."
    ),
    "foodinfo": "Not used for training unless written confirmation of training use has been received.",
    "base_encoder": "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2, Apache-2.0.",
}


def next_version(kind: str, model_dir: str | Path, today: dt.date | None = None) -> str:
    """e.g. ``ranker-2026.12.1``: kind, year, month, first unused run number in MODEL_DIR."""
    today = today or dt.date.today()
    n = 1
    while Path(model_dir, f"{kind}-{today.year}.{today.month}.{n}").exists():
        n += 1
    return f"{kind}-{today.year}.{today.month}.{n}"


def git_commit() -> str:
    try:
        out = subprocess.run(
            ["git", "rev-parse", "HEAD"], capture_output=True, text=True, timeout=10, cwd=Path(__file__).parent
        )
        return out.stdout.strip() if out.returncode == 0 and out.stdout.strip() else "unknown"
    except (OSError, subprocess.SubprocessError):
        return "unknown"


def now_iso() -> str:
    return dt.datetime.now(dt.UTC).replace(microsecond=0).isoformat()


def write_json(path: str | Path, payload: Any) -> None:
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_text(json.dumps(payload, indent=2, allow_nan=False), encoding="utf-8")

"""Rules about the package source itself."""

import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src" / "nutrirec"


def sources() -> dict[str, str]:
    files = {str(p.relative_to(ROOT)): p.read_text(encoding="utf-8") for p in SRC.rglob("*.py")}
    assert len(files) > 15
    return files


def test_no_foodinfo_key_or_host_anywhere_in_the_package():
    key = re.compile(r"foodinfo[_-]?(api|key|token|secret|url|host|base)|(api|key|token|secret)[_-]?foodinfo", re.I)
    host = re.compile(r"hellofoodinfo|foodinfo\.(com|io|co|ng|org|net|app|dev|ai)\b|https?://[^\s\"']*foodinfo", re.I)
    for name, text in sources().items():
        assert not key.search(text), f"{name} mentions a Foodinfo key or endpoint setting"
        for match in host.finditer(text):
            raise AssertionError(f"{name} mentions a Foodinfo host: {match.group(0)}")
    for extra in ("Dockerfile", "pyproject.toml"):
        text = (ROOT / extra).read_text(encoding="utf-8")
        assert "foodinfo" not in text.lower()


def test_no_http_client_outside_the_latency_check():
    client = re.compile(r"^\s*(import|from)\s+(requests|httpx|aiohttp|urllib3?|http\.client|socket)\b", re.M)
    for name, text in sources().items():
        if name.replace("\\", "/").endswith("jobs/latency.py"):
            continue
        assert not client.search(text), f"{name} imports an HTTP client"


def test_only_two_tables_are_ever_written():
    write = re.compile(
        r"\b(INSERT\s+INTO|UPDATE(?!\s+SET)|DELETE\s+FROM|TRUNCATE|DROP|ALTER|CREATE)\s+(TABLE\s+)?([a-z_]+)", re.I
    )
    written = set()
    for text in sources().values():
        for literal in re.findall(r'"([^"\n]*)"', text):
            for match in write.finditer(literal):
                written.add(match.group(3).lower())
    assert written == {"product_neighbours", "rec_models"}


def test_no_allergen_rule_in_the_package():
    """Rule 2: allergen and condition rules live in the TypeScript rules engine only."""
    rule = re.compile(r"gluten|peanut|lactose|shellfish|sesame|tree[_ ]?nut|contains_", re.I)
    for name, text in sources().items():
        assert not rule.search(text), f"{name} looks like it holds an allergen rule"


def test_serving_and_job_modules_import_without_the_train_extra():
    """Block every train-extra package and import the modules the service image runs."""
    code = """
import sys
for blocked in ("pandas", "sklearn", "duckdb", "pyarrow", "sentence_transformers", "datasets", "torch", "joblib"):
    sys.modules[blocked] = None
import os
os.environ["RECOMMENDER_SECRET"] = "x" * 40
import nutrirec.api.main, nutrirec.jobs.nightly, nutrirec.jobs.promote, nutrirec.jobs.latency
import nutrirec.jobs.train_ranker, nutrirec.jobs.train_substitutes, nutrirec.data.off_loader
print("ok")
"""
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, cwd=ROOT / "src", timeout=120)
    assert out.returncode == 0, out.stderr[-2000:]
    assert out.stdout.strip() == "ok"


def test_the_service_refuses_a_short_secret():
    code = 'import os; os.environ["RECOMMENDER_SECRET"] = "short"; import nutrirec.api.main'
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, cwd=ROOT / "src", timeout=120)
    assert out.returncode != 0 and "at least 32 characters" in out.stderr
    assert "short" not in out.stderr.replace("RECOMMENDER_SECRET", "").split("RuntimeError")[-1]

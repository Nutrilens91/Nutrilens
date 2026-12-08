# nutrirec

The learned half of NutriLens recommendations: a small FastAPI service that re-orders candidate products,
a nightly job that writes product neighbours to Postgres, and the training code for both models.

Three rules hold everywhere in this package:

1. **The service only orders the ids it is sent.** `/rank` returns exactly the ids it received, each once.
2. **No allergen or condition rule lives here.** The TypeScript rules engine decides what is eligible and
   sends rule-based features already computed.
3. **Python never calls the Foodinfo API and holds no Foodinfo key.** It reads Postgres only.

## Set-up

```bash
cd services/recommender
python -m venv .venv
.venv/Scripts/activate            # Windows (Git Bash: source .venv/Scripts/activate); Linux/macOS: source .venv/bin/activate
pip install -e ".[dev,test]"      # service, tests, and what training and the nightly baseline job need (no torch)
ruff check . && pytest
```

`pip install -e ".[train]"` also pulls sentence-transformers and torch (large). Only the encoder fine-tuning
needs them, and that belongs in a GPU notebook (see below).

## Environment variables

| Variable | Used by | Notes |
| --- | --- | --- |
| `RECOMMENDER_SECRET` | service | Required, 32+ characters. The app sends it as `Authorization: Bearer <secret>`. |
| `DATABASE_URL_RO` | service | Read-only role. Optional: without it the service runs on the stub, with no vectors. |
| `DATABASE_URL_JOBS` | nightly, promote, training | May write `product_neighbours` and `rec_models` only. |
| `MODEL_DIR` | all | Default `./artifacts`. One folder per model version. |
| `OFF_PARQUET` | encoder training | Path to the Open Food Facts Parquet export. |
| `EXPLAIN_TOP_N` | service | Optional. `top_features` is computed for this many of the best-placed candidates (default 100 = all). |

## Run the service

```bash
export RECOMMENDER_SECRET="$(python -c 'import secrets; print(secrets.token_hex(32))')"
uvicorn nutrirec.api.main:app --host 127.0.0.1 --port 8100
curl http://127.0.0.1:8100/health
```

- `GET /health` (no auth), `GET /version`, `POST /rank`. There is no `/docs`.
- With no live ranker the service answers with the stub: `score_delta` descending, model `stub-0`.
- Models are read once at start-up (live versions from `rec_models`, files from `MODEL_DIR`). **Restart the
  service after promoting a model or after the first nightly run.** Any loading failure leaves it on the stub.
- Request bodies are never logged. The 422 answer names the field and the reason but does not echo values.
- Docker: `docker build -t nutrirec .` then run with `-e RECOMMENDER_SECRET=... -e DATABASE_URL_RO=...
  -v /path/to/artifacts:/app/artifacts:ro -p 8100:8100`.

## Substitutes model, baseline only (works today)

No encoder and no Open Food Facts file: TF-IDF on product names plus the nutrient vector, from the live
catalogue alone.

```bash
export DATABASE_URL_JOBS=postgresql://...
python -m nutrirec.jobs.train_substitutes --baseline-only     # writes artifacts/substitutes-<year>.<month>.<n>/
python -m nutrirec.jobs.promote substitutes-2026.12.1
```

The folder holds `baseline.json` + `baseline.joblib` (the vectoriser), `scaler.json` (nutrient mean, std and
the nutrient weight) and `model_card.json`. A `candidate` row is inserted in `rec_models`; `promote` makes it live.
`--catalogue-jsonl file.jsonl` reads the catalogue from an export instead of Postgres (offline runs, tests).

## Nightly job

```bash
python -m nutrirec.jobs.nightly              # uses the live substitutes model; --version to name one
```

It reads every live product, encodes only those whose `current_version_id` changed since the last run
(cache: `MODEL_DIR/<version>/vectors.npz` + `vectors.index.json`), and replaces the contents of
`product_neighbours` in one transaction: top 50 per product, same kind only, similarity descending then
neighbour id. Two runs over an unchanged catalogue write identical rows. It refuses to empty the table when it
has nothing to write (override with `--allow-empty`).

It also writes `MODEL_DIR/category-suggestions.csv`: for each uncategorised product, the category most of its
10 nearest categorised neighbours share, and the share of votes. Nothing is filed automatically.

The service reads `vectors.npz` for taste ordering, so the job and the service must see the same `MODEL_DIR`.
With the baseline model the job needs scikit-learn installed.

## Ranker

Input is a judgments export, JSON Lines, one judged candidate per line:

```json
{"query_id": "q1", "scanned_id": "p-123", "candidate_id": "p-456", "grade": 2, "features": {"score_delta": 12.0, "...": null}}
```

`features` must carry exactly the 47 names in `feature-names.json` (`nutrirec.features.names.NAMES`).

```bash
python -m nutrirec.jobs.train_ranker judgments.jsonl
python -m nutrirec.jobs.promote ranker-2026.12.1            # refused unless the release rule is met
python -m nutrirec.jobs.latency --in-process --ranker ranker-2026.12.1     # or --url against a running service
```

- Split by `scanned_id`, 60/20/20, hash-based. Evaluated once on the test split: NDCG@3 and MRR for
  `rule_sort`, `popularity`, `similarity` and `ranker`, with 95% bootstrap intervals over queries.
- **Release rule:** the lower bound of the interval for NDCG@3(ranker) minus NDCG@3(rule_sort) must be above 0.
  If it is not, the CLI says so, the model stays a candidate, and `promote` refuses it without `--force`.
- Output: `model.txt`, `metrics.json`, `model_card.json`.
- `score_delta`, `cand_score`, `general_delta` and `cand_general` are monotone: a better rule score can never
  lower the model score.
- `taste_score` and `seen_before` are computed inside the service and are not features of the first ranker.
  Taste only orders candidates whose scores are within 2% of the request's score range of each other.

## What needs a GPU notebook

Fine-tuning the encoder (`paraphrase-multilingual-MiniLM-L12-v2`, MultipleNegativesRankingLoss on Open Food
Facts same-category pairs):

```bash
pip install -e ".[train]"
python -m nutrirec.jobs.train_substitutes --off-parquet /data/food.parquet
```

This downloads the base model and the Parquet file must already be on disk. **It has not been run on the
development machine**, and sentence-transformers is not installed there: the training function is written for
the v3+ trainer interface (`SentenceTransformerTrainer` with a `datasets.Dataset`) and is not covered by the
test suite. Run it once on a small `--off-limit` first. The steps around it (splits, pairs, weight grid, the
choice between encoder and baseline, the model card) are tested with a stand-in encoder. If the encoder does
not beat the TF-IDF baseline, the baseline is shipped instead (`baseline.json` marks it).

Open Food Facts data is under the ODbL: attribution and share-alike. The model card records this.

## The Foodinfo rule

**No training on Foodinfo rows until there is written confirmation that training use is allowed.**

- Default behaviour (and `--no-foodinfo-training`, which only states it): no Foodinfo row is used to fit
  anything, not the encoder, not the TF-IDF vocabulary, not the nutrient scaler, not the nutrient weight.
  Foodinfo products are only *encoded*, and 20% of the categorised ones are a held-out test set.
- If the catalogue has fewer than 20 non-Foodinfo products, the baseline falls back to hashed character
  n-grams, which fit nothing at all.
- `--foodinfo-training-confirmed` fine-tunes on Foodinfo rows, and the result is kept only if Recall@10 on the
  Foodinfo test set rises. The model card shows `foodinfo_training_rows`; it is 0 in every other case.

## Artifacts are private

`artifacts/` and `data/` are git-ignored. Models, vectors, the judgments export and the category suggestions
are private: never commit them and never bake them into the image (the Dockerfile copies only
`pyproject.toml` and `src/`). `baseline.joblib` is a pickle; load only files this project wrote.

## Tests

```bash
ruff check .
pytest                      # tests that need pandas / scikit-learn / duckdb / pyarrow skip when those are missing
TEST_DATABASE_URL=postgresql://... pytest tests/test_db_integration.py     # scratch database only
```

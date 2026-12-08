# nutrirec service image. Serving dependencies only: no training extra, no artifacts baked in.
FROM python:3.11-slim

# LightGBM needs the OpenMP runtime.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgomp1 \
    && rm -rf /var/lib/apt/lists/*

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

COPY pyproject.toml ./
COPY src ./src
RUN pip install --no-cache-dir .

# Mount the private model directory here (read-only is enough for the service).
ENV MODEL_DIR=/app/artifacts

USER 1000
EXPOSE 8100

CMD ["uvicorn", "nutrirec.api.main:app", "--host", "0.0.0.0", "--port", "8100"]

FROM python:3.12-slim AS base

WORKDIR /app

# System deps: gcc is needed by some async DB wheels
RUN apt-get update && apt-get install -y --no-install-recommends gcc && rm -rf /var/lib/apt/lists/*

# ---- dependency layer (cached unless requirements.txt changes) ----
FROM base AS deps
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# ---- runtime image ----
FROM deps AS runner
COPY . .
RUN mkdir -p /app/data

EXPOSE 8000

# --workers 1: single process is fine; async I/O handles concurrency.
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]

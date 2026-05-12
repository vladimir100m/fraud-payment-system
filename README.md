# ZephyrTravel Fraud Platform — Dubai Fraud Storm

Full-stack demo for payment fraud detection: a **Node.js API** ingests transactions, applies **deterministic hard rules** and **Redis velocity** gates, then calls a **Python LangGraph agent** (Gemini + PostgreSQL context) for risk scoring. A **Next.js** dashboard consumes the API.

---

## What the Makefile runs

| Target | What it builds or starts |
|--------|--------------------------|
| `make backend-build` | Builds the `backend` Docker image (`docker compose build backend`). |
| `make backend-up` | Starts **Postgres**, **Redis**, and **backend** (`docker compose up -d postgres redis backend`). |
| `make agent-build` | Builds the `agent-brain` Docker image. |
| `make agent-up` | Starts **Postgres** and **agent-brain** (agent only, no Redis/backend). |
| `make frontend-build` | Builds the `frontend` Docker image. |
| `make frontend-up` | Starts **Postgres**, **Redis**, **backend**, and **frontend** (full UI path against the API). |
| `make bootstrap` | On the **host**: `npm install` in `backend/`, then Prisma `generate`, `migrate deploy`, and `bootstrap/seed.ts` against Postgres on `localhost` (see [Bootstrap / recreate the database](#bootstrap--recreate-the-database)). |
| `make concurrency-test` | Runs `scripts/concurrency-test.mjs` from the **host** (Node 18+) with concurrent `fetch`; see [Concurrency load test](#concurrency-load-test). |
| `make help` | Lists these targets. |

`make` loads variables from a root `.env` if present (for `DATABASE_URL_HOST`, Postgres credentials, etc.).

---

## Architecture (high level)

```mermaid
flowchart LR
  subgraph clients [Clients]
    Browser[Browser]
  end
  subgraph frontend [Frontend]
    Next[Next.js]
  end
  subgraph backend [Backend]
    API[Fastify API]
    Redis[(Redis)]
  end
  subgraph data [Data]
    PG[(PostgreSQL)]
  end
  subgraph agent_svc [Agent]
    Agent[FastAPI + LangGraph]
  end
  Browser --> Next
  Next -->|"/api-gateway" proxy| API
  API --> Redis
  API --> PG
  API -->|REST POST /score| Agent
  Agent --> PG
  API -->|read/write transactions| PG
```

**Request path (typical payment):**

1. **Frontend** calls the API (often via same-origin `/api-gateway` rewrite to the backend inside Docker).
2. **Backend** records velocity in **Redis**, runs **hard rules** (immediate decline if limits are exceeded).
3. If allowed, **backend** POSTs a scoring payload to **agent-brain** (`AGENT_BRAIN_URL`).
4. **Agent** enriches state from **PostgreSQL**, runs **Gemini** structured evaluation, applies **YAML weights**, returns `risk_score`, `action`, `reasons`, `analysis`.
5. **Backend** persists the transaction and exposes it to the UI.

---

## Business terms (glossary)

| Term | Meaning |
|------|---------|
| **Transaction** | A single payment attempt with amount, currency, email, IP, countries, card BIN, etc. |
| **BIN / IIN** | First six digits of the card number; used with billing country to spot issuing-country mismatches. |
| **Velocity** | How many transactions share the same **email** or **IP** in a short time window — high velocity suggests card testing or bot traffic. |
| **Hard rules** | Deterministic backend checks (e.g. velocity over env-configured limits). Failures are **declined** immediately; the AI agent is **not** called. |
| **Risk score** | Integer **0–100** from the agent after weighting fired signals. |
| **Action** | Agent output mapped to workflow: **approve** (low risk), **review** (manual queue), **decline** (block). Thresholds live in `agent/fraud_config.yaml`. |
| **Dubai Fraud Storm** | Scenario label in the product copy: elevated fraud patterns tied to **luxury travel** in **UAE / Saudi Arabia** and related signals (see config `dubai_storm`). |
| **Disposable email** | Temporary / throwaway domains treated as higher risk. |
| **Geo mismatch** | Billing (or context) inconsistent with **IP country** — possible stolen card or proxy use. |

---

## Technical split by layer

| Layer | Stack | Role |
|-------|--------|------|
| **Backend** | Node 20, **Fastify**, **Prisma**, **Zod**, **Redis** (ioredis), **Axios** | REST API, validation, velocity + hard rules, persistence, calls agent `POST /score`. |
| **Agent** | Python 3.12, **FastAPI**, **LangGraph**, **LangChain** + **Google GenAI**, **PyYAML**, **asyncpg** (via tools) | Fraud pipeline: enrich → evaluate → score; reads `fraud_config.yaml`. |
| **Frontend** | **Next.js** 16, React 19, TanStack Query/Table, Tailwind, Recharts | Dashboard; proxies API through server-side rewrite (`BACKEND_INTERNAL_URL`). |
| **Data** | **PostgreSQL 16** | Prisma schema + agent historical queries; `docker/init.sql` enables `pgcrypto`. |
| **Cache** | **Redis** | Per-email / per-IP velocity windows for hard rules. |

Inter-service contract: backend → agent is **HTTPS JSON REST** to `/score` (see `backend/src/clients/agentBrain.ts`).

---

## Agent pattern (LangGraph)

The agent is a **linear state machine** (no branching graph):

`START` → **`enrich_context`** → **`evaluate_rules`** → **`score_transaction`** → `END`

| Node | Responsibility |
|------|----------------|
| **`enrich_context`** | Loads DB context in parallel: email history, IP velocity, BIN history, disposable-domain check windows from `fraud_config.yaml` (`tools.py`). |
| **`evaluate_rules`** | Sends transaction + context to **Gemini** with structured output (`FraudSignals` in `agent/models.py`): booleans for each standard signal plus `additional_signals` and narrative `analysis`. |
| **`score_transaction`** | Sums **weights** from YAML for fired signals, clamps **0–100**, maps to `approve` / `review` / `decline` using `thresholds`. |

**Standard signals** (each maps to a weight in `fraud_config.yaml`): `disposable_email`, `geo_mismatch`, `high_velocity_ip`, `high_velocity_email`, `round_amount`, `high_amount`, `new_user`, `uae_saudi_luxury`, `bin_mismatch`.

**API surface:** `GET /health`, `POST /score` (see `agent/main.py`).

---

## Build and start options

**Prerequisites:** Docker and Docker Compose, and a root `.env` (copy `.env.example` → `.env`). The agent requires **`GOOGLE_API_KEY`**; set **`GEMINI_MODEL`** if you override the default model.

### Option A — Full stack with Compose (recommended)

From the repository root:

```bash
cp .env.example .env
# Edit .env: set GOOGLE_API_KEY, passwords, ports as needed

docker compose build
docker compose up -d postgres redis backend agent-brain frontend
```

- **Postgres:** `localhost:${POSTGRES_PORT}` (default `5432`)
- **Redis:** `localhost:${REDIS_PORT}`
- **Backend API:** `localhost:${API_PORT}` (default `3000`)
- **Agent:** `localhost:${AGENT_PORT}` (default `8000`)
- **Frontend:** `localhost:${FRONTEND_PORT}` (default `3001`; maps to port 3000 inside the container)

Seed historical data for demos (see [Bootstrap](#bootstrap--recreate-the-database)).

### Option B — Makefile slices

- API only: `make backend-build && make backend-up`
- Agent + DB: `make agent-build && make agent-up`
- UI + API + deps: `make frontend-build && make frontend-up`

### Option C — Local dev (no Docker for Node/Python)

1. Start **Postgres** (and **Redis** for full backend behavior), e.g. `docker compose up -d postgres redis`.
2. **Backend:** `cd backend && npm install && DATABASE_URL=postgresql://... npx prisma generate && npx prisma migrate deploy && npm run dev`
3. **Agent:** `cd agent` (venv), install `requirements.txt`, set env vars, run `uvicorn main:app --reload --port 8000`
4. **Frontend:** `cd frontend && npm install && npm run dev` (dev server uses port **3001** per `package.json`)

Point `AGENT_BRAIN_URL` / `DATABASE_URL` / `REDIS_URL` at your local services (see `.env.example`).

---

## Build and deploy

This repo is wired for **container deployment**; adapt names/registries to your platform.

1. **Build images** (CI or locally):

   ```bash
   docker compose build
   ```

   Or per service: `docker build -t your-registry/fraud-backend:latest backend`, same for `./frontend` and `./agent`.

2. **Secrets / env:** Provide at minimum `DATABASE_URL`, `REDIS_URL`, `AGENT_BRAIN_URL`, `GOOGLE_API_KEY`, and strong `POSTGRES_*` values. Never commit real `.env` files.

3. **Run:** Use `docker compose up -d` on the deployment host with the same `docker-compose.yml`, or map the same env vars into Kubernetes / ECS tasks. Ensure the **backend** can resolve **`AGENT_BRAIN_URL`** (e.g. internal service DNS).

4. **Migrations:** The **backend** image runs `npx prisma migrate deploy` before `node dist/server.js` — first startup applies migrations. Run **`bootstrap` / seed** separately for synthetic data if needed.

5. **Frontend:** Build args `BACKEND_INTERNAL_URL` and optional `NEXT_PUBLIC_API_BASE_URL` must match your deployment (browser cannot use Docker-only hostnames unless you expose a public API URL).

---

## Bootstrap / recreate the database

### First-time or empty database

1. Start Postgres (Compose):

   ```bash
   docker compose up -d postgres
   ```

2. Wait until healthy, then from the **repo root**:

   ```bash
   make bootstrap
   ```

   This runs Prisma against `DATABASE_URL_HOST` (defaults to `postgresql://...@127.0.0.1:${POSTGRES_PORT}/...` using Makefile defaults from `.env`).

### Full reset (wipe data and start clean)

1. Stop stack and **remove the Postgres volume** (names may vary; list with `docker volume ls`):

   ```bash
   docker compose down -v
   ```

2. Bring Postgres back up and run **`make bootstrap`** again.

Alternatively, with Postgres still running and schema present, you can use Prisma reset (destructive) from `backend/`:

```bash
cd backend
DATABASE_URL="postgresql://USER:PASS@127.0.0.1:5432/fraud_db" npx prisma migrate reset
# then re-seed: DATABASE_URL="..." npx tsx bootstrap/seed.ts
```

---

## Tests

There is no unified Jest/Pytest suite in the core app today. Use the following:

### Concurrency load test

The script [`scripts/concurrency-test.mjs`](scripts/concurrency-test.mjs) fires many parallel HTTP `POST`s and prints throughput plus latency percentiles. Each request uses a **unique email and IP** so Redis velocity hard rules do not invalidate the run.

**Requirements:** **Node.js 18+** (global `fetch`). Run from the **repository root**.

| Mode | Target | Start this stack first |
|------|--------|-------------------------|
| **`transactions`** (default) | `POST {BASE_URL}/api/v1/transactions` — full **backend → agent** pipeline | Postgres, Redis, backend, and agent-brain (`docker compose up -d postgres redis backend agent-brain`, or `make backend-up` plus a running agent if backend must reach it) |
| **`score`** | `POST {AGENT_URL}/score` — **Python agent only** (lighter; no Fastify) | Postgres and agent-brain (`make agent-up` or equivalent) |

**Run with Make** (loads `.env` for `API_PORT` and can override knobs on the command line):

```bash
# Default: MODE=transactions, CONCURRENCY=25, TOTAL=200
# BASE_URL is http://127.0.0.1:$(API_PORT) via CONCURRENCY_TEST_BASE in the Makefile.
make concurrency-test
```

**Overrides** (examples):

```bash
CONCURRENCY=40 TOTAL=500 make concurrency-test

MODE=score AGENT_URL=http://127.0.0.1:8000 TOTAL=100 make concurrency-test

# Custom API origin (non-default port or tunnel)
CONCURRENCY_TEST_BASE=http://127.0.0.1:4000 make concurrency-test
```

**Run without Make** (same environment variables; defaults match the script header):

```bash
BASE_URL=http://127.0.0.1:3000 CONCURRENCY=50 TOTAL=500 MODE=transactions node scripts/concurrency-test.mjs

MODE=score AGENT_URL=http://127.0.0.1:8000 TOTAL=200 node scripts/concurrency-test.mjs
```

**Environment variables:**

| Variable | Role |
|----------|------|
| `BASE_URL` | Node API origin for `MODE=transactions` (default `http://127.0.0.1:3000`; Make sets this from `CONCURRENCY_TEST_BASE`) |
| `AGENT_URL` | Agent origin for `MODE=score` (default `http://127.0.0.1:8000`) |
| `CONCURRENCY` | Max in-flight requests (default `25`) |
| `TOTAL` | Total requests (alias: `REQUESTS`; default `200`) |
| `MODE` | `transactions` \| `score` |
| `REQUEST_TIMEOUT_MS` | Per-request timeout in ms (default `180000`; LLM scoring can be slow) |

The process exits with code **1** if any request fails. See `.env.example` for short comments on the same variables.

### Agent integration checks (`test.sh`)

Manual **curl** scenarios against **`POST /score`** and **`GET /health`**:

```bash
chmod +x ./test.sh
./test.sh
```

Optional: point at another base URL:

```bash
AGENT_URL=http://127.0.0.1:8000 ./test.sh
```

Requires **curl**, **python3**, and a running agent.

### Frontend lint

```bash
cd frontend && npm run lint
```

### Backend / agent

No dedicated `npm test` or pytest targets are defined; add automated tests under `backend/` or `agent/` as the project evolves.

---

## Optional: Langfuse stack

`infra/langfuse/` contains an upstream **Langfuse** Docker setup for LLM observability. It is **not** required to run the fraud app; see that folder’s own README if you enable it.

---

## License / project docs

Project conventions and validation rules (Zod / Pydantic, centralized fraud weights) are summarized in `.cursorrules`.

# ZephyrTravel Fraud Platform — Dubai Fraud Storm

Full-stack payment fraud detection system. A **Node.js/Fastify API** ingests transactions, applies **deterministic hard rules** and **Redis velocity gates**, then forwards clean traffic to a **Python LangGraph agent** (Gemini + PostgreSQL historical context) for AI risk scoring. A **Next.js** dashboard consumes the results via SSE for real-time updates.

---

## Architecture

```
┌─────────────┐     POST /api/v1/transactions
│   Frontend  │────────────────────────────────────────────────────┐
│  (Next.js)  │                                                     ▼
└─────────────┘                                          ┌─────────────────────┐
                                                         │  Backend (Fastify)  │
                                                         │                     │
                                                         │  1. Zod validation  │
                                                         │  2. Redis velocity  │
                                                         │     INCR/EXPIRE     │
                                                         │  3. Hard rules gate │
                                                         │     ┌─ velocity?    │
                                                         │     ├─ disposable?  │──► DECLINED (DB)
                                                         │     └─ blacklist?   │    (agent skipped)
                                                         │                     │
                                                         │  4. POST /score ───►│
                                                         └─────────────────────┘
                                                                     │
                                                                     ▼
                                                    ┌────────────────────────────┐
                                                    │   Agent Brain (FastAPI)    │
                                                    │   LangGraph pipeline:      │
                                                    │                            │
                                                    │  enrich_context            │
                                                    │    → evaluate_rules        │
                                                    │      (Gemini structured)   │
                                                    │    → score_transaction     │
                                                    │      → approve / decline   │
                                                    │      → review ──► HitL     │
                                                    │  POST /score/resume        │
                                                    └────────────────────────────┘
                                                                     │
                                                         ┌───────────┴──────────┐
                                                         │    PostgreSQL 16      │
                                                         │  (persistence + ctx) │
                                                         └──────────────────────┘
```

### Two-stage decision boundary

| Stage | Where | What it catches | Agent called? |
|-------|--------|-----------------|---------------|
| **Hard rules** | Backend (`src/rules/hardRules.ts`) | Velocity spikes, disposable email domains, manually blacklisted emails/IPs | No — immediate DECLINED |
| **Smart rules** | Agent (LangGraph + Gemini) | Geo mismatch, BIN mismatch, high amount, UAE/SA luxury pattern, new user, AI-detected anomalies | Yes |

---

## Stack

| Layer | Technology | Role |
|-------|-----------|------|
| **Backend** | Node 20, **Fastify 5**, **Prisma**, **Zod**, **ioredis**, **Axios** | REST API, validation, Redis velocity, hard rules gate, persistence, calls agent |
| **Agent** | Python 3.12, **FastAPI**, **LangGraph**, **LangChain** + **Google GenAI** (Gemini) | 4-node fraud pipeline; reads `fraud_config.yaml` for all weights |
| **Frontend** | **Next.js**, React 19, TanStack Query/Table, Tailwind, Recharts | Dashboard with SSE real-time updates |
| **Database** | **PostgreSQL 16** | Prisma schema + agent historical context queries |
| **Cache** | **Redis** | Per-email/IP velocity windows; ops blacklist keys |

---

## Hard rules (backend gate)

Implemented in `backend/src/rules/hardRules.ts`. Evaluated cheapest-first; the first hit short-circuits and writes `DECLINED` to the DB — the agent is never called.

| Rule | Trigger | Cost |
|------|---------|------|
| `VELOCITY_EMAIL` | Email count > `HARD_RULE_EMAIL_VELOCITY_LIMIT` in 10-min window | O(1) |
| `VELOCITY_IP` | IP count > `HARD_RULE_IP_VELOCITY_LIMIT` in 10-min window | O(1) |
| `DISPOSABLE_EMAIL` | Domain in known throwaway list (synced with `agent/fraud_config.yaml`) | O(1) Set lookup |
| `BLACKLISTED_EMAIL` | Redis key `blacklist:email:{email}` exists | 1 Redis EXISTS |
| `BLACKLISTED_IP` | Redis key `blacklist:ip:{ip}` exists | 1 Redis EXISTS |

**Configurable thresholds** (`.env`):
```
HARD_RULE_EMAIL_VELOCITY_LIMIT=5   # max attempts per email in 10 min
HARD_RULE_IP_VELOCITY_LIMIT=10     # max attempts per IP in 10 min
```

**Ops blacklist** (no deploy needed):
```bash
redis-cli SET "blacklist:email:bad@example.com" "manual-block"
redis-cli SET "blacklist:ip:1.2.3.4"            "manual-block"
```

---

## Agent — LangGraph pipeline

4-node graph with a **human-in-the-loop interrupt** for medium-risk transactions:

```
START → enrich_context → evaluate_rules → score_transaction
                                               │
                               score 0–30      ├──► approve → END
                               score 71–100    ├──► decline → END
                               score 31–70     └──► manual_review (HitL interrupt)
                                                         │
                                              POST /score/resume
                                                         │
                                                        END
```

| Node | Responsibility |
|------|----------------|
| **`enrich_context`** | Parallel PostgreSQL lookups via `tools.py`: email history, IP velocity (24 h / 7 d), BIN history, disposable-domain check |
| **`evaluate_rules`** | Sends transaction + DB context to Gemini with structured output (`FraudSignals`): boolean flags for 9 standard signals + `additional_signals` + narrative `analysis` |
| **`score_transaction`** | Sums YAML weights for fired signals, clamps 0–100, routes to `approve` / `review` / `decline` |
| **`manual_review`** | `interrupt()` — checkpoints state to SQLite; resumes via `POST /score/resume` with analyst decision + notes |

**9 standard signals** (weights in `agent/fraud_config.yaml`):
`disposable_email` · `geo_mismatch` · `high_velocity_ip` · `high_velocity_email` · `round_amount` · `high_amount` · `new_user` · `uae_saudi_luxury` · `bin_mismatch`

**Agent API:**
- `GET  /health` — liveness probe
- `POST /score` — run pipeline (returns result or `workflow_status: awaiting_manual_review` + `checkpoint_thread_id`)
- `POST /score/resume` — send analyst decision; body: `{ thread_id, decision: "approve"|"decline", notes? }`

---

## Backend API

| Method | Path | Description |
|--------|------|-------------|
| `GET`  | `/health` | Liveness probe |
| `POST` | `/api/v1/transactions` | Submit a transaction (hard rules + agent scoring) |
| `GET`  | `/api/v1/transactions` | List transactions (filterable, sortable) |
| `GET`  | `/api/v1/transactions/stats` | Dashboard aggregates |
| `GET`  | `/api/v1/transactions/stream` | SSE stream — pushes `transaction` events on create/update |
| `PATCH`| `/api/v1/transactions/:id/decide` | Analyst decision: `force_approve` or `confirmed_fraud` |

---

## Glossary

| Term | Meaning |
|------|---------|
| **BIN / IIN** | First 6 digits of the card — used to spot issuing-country mismatches |
| **Velocity** | Transaction count per email or IP in a short window; high velocity = card testing / bot |
| **Hard rules** | Deterministic backend gate; violations → DECLINED without AI call |
| **Smart rules** | Agent-side Gemini evaluation for nuanced, borderline cases |
| **Risk score** | Integer 0–100 from the agent after weighting fired signals |
| **Action** | `approve` (0–30) · `review` (31–70, triggers HitL) · `decline` (71–100) |
| **Dubai Fraud Storm** | Scenario: 340% spike in fraudulent luxury bookings from UAE/SA |
| **HitL** | Human-in-the-loop — LangGraph `interrupt()` pauses scoring for analyst decision |
| **Disposable email** | Throwaway domain (mailinator, tempmail, etc.) — caught by hard rules |
| **Geo mismatch** | Billing country inconsistent with IP geolocation — evaluated by agent |

---

## Quick start

**Prerequisites:** Docker, Docker Compose, a root `.env` (copy `.env.example`). The agent requires **`GOOGLE_API_KEY`**.

```bash
cp .env.example .env
# Set GOOGLE_API_KEY (and optionally GEMINI_MODEL, passwords, ports)

docker compose build
docker compose up -d postgres redis backend agent-brain frontend
```

Service ports (defaults from `.env`):

| Service | Default |
|---------|---------|
| PostgreSQL | `localhost:5432` |
| Redis | `localhost:6379` |
| Backend API | `localhost:3000` |
| Agent Brain | `localhost:8000` |
| Frontend | `localhost:3001` |

Seed historical data for demos:

```bash
make bootstrap
```

---

## Makefile targets

| Target | What it does |
|--------|-------------|
| `make backend-build` | `docker compose build backend` |
| `make backend-up` | Start Postgres, Redis, backend |
| `make agent-build` | `docker compose build agent-brain` |
| `make agent-up` | Start Postgres + agent-brain |
| `make frontend-build` | `docker compose build frontend` |
| `make frontend-up` | Start full UI stack |
| `make bootstrap` | `npm install` → Prisma generate + migrate → seed 90 synthetic transactions |
| `make concurrency-test` | Load test via `scripts/concurrency-test.mjs` (MODE=transactions\|score) |
| `make help` | List all targets |

---

## Bootstrap / seed

`backend/bootstrap/seed.ts` inserts **90 synthetic transactions** across 6 archetypes:

| Archetype | Count | Status | Risk |
|-----------|-------|--------|------|
| Legit AED purchase | 30 | APPROVED | 0–20 |
| Tourist (billing ≠ shipping) | 15 | APPROVED / REVIEW | 10–45 |
| CNP fraud (high amount, country mismatch) | 15 | DECLINED | 75–100 |
| Velocity spike (same email/IP) | 10 | REVIEW / DECLINED | 60–95 |
| Manual review queue | 15 | REVIEW | 40–70 |
| Pending | 5 | PENDING | 0 |

### First-time setup

```bash
docker compose up -d postgres
make bootstrap
```

### Full reset

```bash
docker compose down -v
docker compose up -d postgres
make bootstrap
```

---

## Load / concurrency test

`scripts/concurrency-test.mjs` fires parallel requests and prints throughput + latency percentiles.

```bash
# Default: MODE=transactions, CONCURRENCY=25, TOTAL=200
make concurrency-test

# Override knobs
CONCURRENCY=50 TOTAL=500 make concurrency-test
MODE=score AGENT_URL=http://127.0.0.1:8000 TOTAL=100 make concurrency-test
```

---

## Local dev (no Docker for app services)

```bash
# 1. Infrastructure only
docker compose up -d postgres redis

# 2. Backend
cd backend && npm install
DATABASE_URL=postgresql://fraud_user:fraud_pass@localhost:5432/fraud_db \
  npx prisma generate && npx prisma migrate deploy
npm run dev

# 3. Agent
cd agent && python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
DATABASE_URL=postgresql://fraud_user:fraud_pass@localhost:5432/fraud_db \
  GOOGLE_API_KEY=<key> uvicorn main:app --reload --port 8000

# 4. Frontend
cd frontend && npm install && npm run dev
```

---

## Optional: Langfuse observability

`infra/langfuse/` contains a self-hosted Langfuse Docker stack for LLM tracing. Not required; see that folder for setup.

---

## Project conventions

- **Validation:** Zod (backend) and Pydantic (agent) on all request bodies and env vars.
- **Fraud weights:** Centralized in `agent/fraud_config.yaml` — never hardcoded in source.
- **Hard rule thresholds:** Configured via env vars (`HARD_RULE_*`) — no redeploy needed to tune.
- **Inter-service contract:** Backend → agent is JSON REST (`POST /score`, `POST /score/resume`).
- Full conventions in `.cursorrules`.

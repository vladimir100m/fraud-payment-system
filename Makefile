# Load root .env for POSTGRES_* and DATABASE_URL_HOST (optional; safe if file missing)
ifneq (,$(wildcard .env))
	include .env
	export
endif

COMPOSE        := docker compose
BACKEND_DIR    := backend
FRONTEND_DIR   := frontend

POSTGRES_USER     ?= fraud_user
POSTGRES_PASSWORD ?= fraud_pass
POSTGRES_DB       ?= fraud_db
POSTGRES_PORT     ?= 5432
API_PORT          ?= 3000

# Load test (make concurrency-test): override CONCURRENCY, TOTAL, MODE if needed.
CONCURRENCY ?= 25
TOTAL ?= 200
MODE ?= transactions
AGENT_URL ?= http://127.0.0.1:8000
# Per-request fetch timeout (ms); Gemini /score can exceed 60s under load.
REQUEST_TIMEOUT_MS ?= 180000

# Load test: BASE_URL must be browser-reachable for host curl/Node (127.0.0.1 + API_PORT).
# CONCURRENCY / TOTAL / MODE can be overridden.
CONCURRENCY_TEST_BASE ?= http://127.0.0.1:$(API_PORT)

# Host-side Prisma / seed (Postgres exposed on localhost)
DATABASE_URL_HOST ?= postgresql://$(POSTGRES_USER):$(POSTGRES_PASSWORD)@127.0.0.1:$(POSTGRES_PORT)/$(POSTGRES_DB)

.PHONY: help backend-build backend-up agent-build agent-up frontend-build frontend-up bootstrap concurrency-test concurrency-db

help:
	@echo "Targets:"
	@echo "  backend-build   - Build the API Docker image"
	@echo "  backend-up      - Start Postgres, Redis, and backend"
	@echo "  agent-build     - Build the agent-brain Docker image"
	@echo "  agent-up        - Start Postgres and agent-brain"
	@echo "  frontend-build  - Build the frontend Docker image"
	@echo "  frontend-up     - Start backend deps + frontend container"
	@echo "  bootstrap       - Prisma generate, migrate, seed (needs Postgres reachable on localhost)"
	@echo "  concurrency-test - Load test (scripts/concurrency-test.mjs; MODE=transactions|score|database)"
	@echo "  concurrency-db   - Same as MODE=database: concurrent Prisma INSERTs (uses DATABASE_URL)"

# ─── Backend (Docker) ───────────────────────────────────────────────────────────

backend-build:
	$(COMPOSE) build backend

backend-up:
	$(COMPOSE) up -d postgres redis backend

# ─── Agent (Docker) ───────────────────────────────────────────────────────────

agent-build:
	$(COMPOSE) build agent-brain

agent-up:
	$(COMPOSE) up -d postgres agent-brain

# ─── Frontend (Docker) ────────────────────────────────────────────────────────

frontend-build:
	$(COMPOSE) build frontend

frontend-up:
	$(COMPOSE) up -d postgres redis backend frontend

# ─── Database bootstrap (host; requires Postgres up, e.g. docker compose up -d postgres) ──

bootstrap:
	cd $(BACKEND_DIR) && npm install && \
	DATABASE_URL="$(DATABASE_URL_HOST)" npx prisma generate && \
	DATABASE_URL="$(DATABASE_URL_HOST)" npx prisma migrate deploy && \
	DATABASE_URL="$(DATABASE_URL_HOST)" npx tsx bootstrap/seed.ts

# ─── Concurrency / load (requires Node 18+; optional agent with MODE=score + AGENT_URL) ──

concurrency-test:
	@echo "→ concurrency-test MODE=$(MODE)"
	@BASE_URL="$(CONCURRENCY_TEST_BASE)" \
		CONCURRENCY="$(CONCURRENCY)" \
		TOTAL="$(TOTAL)" \
		MODE="$(MODE)" \
		AGENT_URL="$(AGENT_URL)" \
		REQUEST_TIMEOUT_MS="$(REQUEST_TIMEOUT_MS)" \
		DATABASE_URL="$${DATABASE_URL:-$(DATABASE_URL_HOST)}" \
		node scripts/concurrency-test.mjs

concurrency-db:
	@echo "→ concurrent DB writes (Prisma); DATABASE_URL defaults to DATABASE_URL_HOST"
	@CONCURRENCY="$(CONCURRENCY)" \
		TOTAL="$(TOTAL)" \
		MODE=database \
		DATABASE_URL="$${DATABASE_URL:-$(DATABASE_URL_HOST)}" \
		node scripts/concurrency-test.mjs

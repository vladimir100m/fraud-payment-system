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

# Host-side Prisma / seed (Postgres exposed on localhost)
DATABASE_URL_HOST ?= postgresql://$(POSTGRES_USER):$(POSTGRES_PASSWORD)@127.0.0.1:$(POSTGRES_PORT)/$(POSTGRES_DB)

.PHONY: help backend-build backend-up agent-build agent-up frontend-build frontend-up bootstrap

help:
	@echo "Targets:"
	@echo "  backend-build   - Build the API Docker image"
	@echo "  backend-up      - Start Postgres, Redis, and backend"
	@echo "  agent-build     - Build the agent-brain Docker image"
	@echo "  agent-up        - Start Postgres and agent-brain"
	@echo "  frontend-build  - Build the frontend Docker image"
	@echo "  frontend-up     - Start backend deps + frontend container"
	@echo "  bootstrap       - Prisma generate, migrate, seed (needs Postgres reachable on localhost)"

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

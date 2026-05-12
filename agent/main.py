"""
ZephyrTravel Fraud Agent — FastAPI application entry point.

Exposes:
    POST /score        — Run the LangGraph fraud detection pipeline (may pause for manual review).
    POST /score/resume — Resume a medium-risk run after human decision (Sqlite checkpoint).
    GET  /health       — Liveness probe for Docker / orchestrators.
    GET  /              — API documentation redirect.
"""

from __future__ import annotations

import logging
import os
import time
from contextlib import asynccontextmanager
from pathlib import Path

from typing import Literal

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver
from langgraph.types import Command

load_dotenv()  # Load .env when running locally; Docker passes vars via env_file

from graph import build_fraud_graph, make_checkpoint_thread_id  # noqa: E402
from models import ResumeManualReviewInput, ScoringOutput, TransactionInput  # noqa: E402

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)-8s | %(name)s | %(message)s",
)
logger = logging.getLogger(__name__)


def _default_checkpoint_path() -> str:
    base = Path(__file__).resolve().parent / "data"
    base.mkdir(parents=True, exist_ok=True)
    return str(base / "langgraph_checkpoints.db")


def _checkpoint_sqlite_url() -> str:
    return os.environ.get("LANGGRAPH_SQLITE_PATH", _default_checkpoint_path())


# ---------------------------------------------------------------------------
# Startup validation
# ---------------------------------------------------------------------------


def _validate_env() -> None:
    """Fail fast on missing critical environment variables."""
    required = ["GOOGLE_API_KEY", "DATABASE_URL"]
    missing = [k for k in required if not os.environ.get(k)]
    if missing:
        raise RuntimeError(
            f"Missing required environment variables: {', '.join(missing)}. "
            "Set them in .env or pass them via Docker env_file."
        )


def _sanitize_graph_result(result: dict) -> dict:
    """Strip LangGraph internals (e.g. __interrupt__) before building API models."""
    return {k: v for k, v in result.items() if not str(k).startswith("__")}


def _scoring_output_from_state(
    result: dict,
    *,
    workflow_status: Literal["completed", "awaiting_manual_review"],
    checkpoint_thread_id: str | None = None,
) -> ScoringOutput:
    clean = _sanitize_graph_result(result)
    return ScoringOutput(
        risk_score=int(clean["risk_score"]),
        action=clean["action"],
        reasons=list(clean["reasons"]),
        analysis=str(clean.get("analysis") or ""),
        workflow_status=workflow_status,
        checkpoint_thread_id=checkpoint_thread_id,
    )


# ---------------------------------------------------------------------------
# Lifespan — AsyncSqlite checkpointer (human-in-the-loop)
# ---------------------------------------------------------------------------


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("ZephyrTravel Fraud Agent — starting up")
    _validate_env()
    model_name = os.environ.get("GEMINI_MODEL", "gemini-2.0-flash")
    ck_path = _checkpoint_sqlite_url()
    logger.info("Environment validated — Gemini model: %s", model_name)
    logger.info("LangGraph Sqlite checkpoints: %s", ck_path)

    async with AsyncSqliteSaver.from_conn_string(ck_path) as checkpointer:
        app.state.fraud_graph = build_fraud_graph(checkpointer)
        logger.info(
            "LangGraph pipeline ready: enrich_context → evaluate_rules → score_transaction "
            "→ [manual_review if medium risk]"
        )
        yield

    logger.info("ZephyrTravel Fraud Agent — shutting down")


# ---------------------------------------------------------------------------
# FastAPI application
# ---------------------------------------------------------------------------

app = FastAPI(
    title="ZephyrTravel Fraud Agent",
    description=(
        "LangGraph-powered fraud detection engine with Sqlite checkpointed human-in-the-loop "
        "for medium-risk (review band) transactions. "
        "Evaluates transaction risk using Gemini and PostgreSQL historical data."
    ),
    version="1.1.0",
    lifespan=lifespan,
    docs_url="/docs",
    redoc_url="/redoc",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# Middleware — request timing
# ---------------------------------------------------------------------------


@app.middleware("http")
async def add_process_time_header(request: Request, call_next):
    start = time.perf_counter()
    response = await call_next(request)
    elapsed_ms = (time.perf_counter() - start) * 1000
    response.headers["X-Process-Time-Ms"] = f"{elapsed_ms:.1f}"
    return response


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@app.get("/", include_in_schema=False)
async def root():
    """Redirect root to interactive API docs."""
    return RedirectResponse(url="/docs")


@app.get("/health", tags=["Ops"])
async def health_check():
    """
    Liveness probe.

    Returns 200 OK when the service is running.
    Docker and the Node.js gateway poll this endpoint before routing requests.
    """
    return {"status": "ok", "service": "fraud-agent", "version": "1.1.0"}


@app.post(
    "/score",
    response_model=ScoringOutput,
    tags=["Fraud Detection"],
    summary="Score a transaction for fraud risk",
    responses={
        200: {"description": "Scoring completed or paused for manual review"},
        422: {"description": "Validation error — check input schema"},
        500: {"description": "Internal error during LangGraph pipeline execution"},
    },
)
async def score_transaction(transaction: TransactionInput, request: Request) -> ScoringOutput:
    """
    Run the LangGraph fraud detection pipeline on the supplied transaction.

    **Pipeline steps:**
    1. **Context Enrichment** — Queries PostgreSQL for email history, IP velocity,
       and BIN history in parallel (all MCP-replaceable tools).
    2. **Rules Evaluation** — Gemini evaluates standard Dubai Fraud Storm
       signals plus any additional anomalies, returning structured FraudSignals.
    3. **Scoring** — Weights from `fraud_config.yaml` are applied to fired signals.
    4. **Manual review (human in the loop)** — If the score falls in the review band
       (31–70), the graph interrupts, persists state to Sqlite, and returns
       `workflow_status=awaiting_manual_review` with `checkpoint_thread_id`.
       Use **POST /score/resume** with that thread id after an analyst decides.

    **Checkpoint identity:** `thread_id = f"{user_id}:{transaction_id or uuid}"` so each
    scoring attempt is isolated per user namespace.
    """
    txn_id = transaction.transaction_id or "unknown"
    logger.info(
        "POST /score | user_id=%s txn_id=%s amount=%.2f %s email=%s billing=%s ip=%s",
        transaction.user_id,
        txn_id,
        transaction.amount,
        transaction.currency,
        transaction.email,
        transaction.billing_country,
        transaction.ip_address,
    )

    graph = request.app.state.fraud_graph
    thread_id = make_checkpoint_thread_id(transaction.user_id, transaction.transaction_id)
    cfg = {"configurable": {"thread_id": thread_id}}

    try:
        initial_state = {
            "transaction": transaction.model_dump(),
            "db_context": None,
            "fraud_signals": None,
            "llm_analysis": None,
            "risk_score": 0,
            "action": "review",
            "reasons": [],
            "analysis": "",
        }

        result = await graph.ainvoke(initial_state, cfg)

        if result.get("__interrupt__"):
            out = _scoring_output_from_state(
                result,
                workflow_status="awaiting_manual_review",
                checkpoint_thread_id=thread_id,
            )
            logger.info(
                "POST /score | interrupted for manual review | user_id=%s thread_id=%s score=%s",
                transaction.user_id,
                thread_id,
                out.risk_score,
            )
            return out

        out = _scoring_output_from_state(
            result,
            workflow_status="completed",
            checkpoint_thread_id=None,
        )

        logger.info(
            "POST /score | txn_id=%s score=%d action=%s reasons=%d",
            txn_id,
            out.risk_score,
            out.action,
            len(out.reasons),
        )

        return out

    except Exception as exc:
        logger.error("POST /score | pipeline error for txn_id=%s: %s", txn_id, exc, exc_info=True)
        raise HTTPException(
            status_code=500,
            detail=f"Fraud scoring pipeline error: {exc}",
        )


@app.post(
    "/score/resume",
    response_model=ScoringOutput,
    tags=["Fraud Detection"],
    summary="Resume manual review (human-in-the-loop)",
    responses={
        200: {"description": "Manual decision applied; graph completed"},
        422: {"description": "Validation error — check input schema"},
        404: {"description": "No checkpoint found for the given thread id"},
        500: {"description": "Internal error while resuming the LangGraph run"},
    },
)
async def resume_manual_review(body: ResumeManualReviewInput, request: Request) -> ScoringOutput:
    """
    Supply the human decision for a paused medium-risk run.

    **checkpoint_thread_id** must match the value returned from **POST /score** when
    `workflow_status` was `awaiting_manual_review`.
    """
    graph = request.app.state.fraud_graph
    cfg = {"configurable": {"thread_id": body.checkpoint_thread_id}}

    logger.info(
        "POST /score/resume | thread_id=%s decision=%s",
        body.checkpoint_thread_id,
        body.decision,
    )

    try:
        result = await graph.ainvoke(
            Command(resume={"decision": body.decision, "notes": body.notes}),
            cfg,
        )

        if result.get("__interrupt__"):
            raise HTTPException(
                status_code=409,
                detail="Graph is still interrupted after resume — unexpected state.",
            )

        return _scoring_output_from_state(
            result,
            workflow_status="completed",
            checkpoint_thread_id=None,
        )

    except HTTPException:
        raise
    except Exception as exc:
        logger.error(
            "POST /score/resume | error for thread_id=%s: %s",
            body.checkpoint_thread_id,
            exc,
            exc_info=True,
        )
        raise HTTPException(
            status_code=500,
            detail=f"Resume failed: {exc}",
        )

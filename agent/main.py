"""
ZephyrTravel Fraud Agent — FastAPI application entry point.

Exposes:
    POST /score   — Run the full LangGraph fraud detection pipeline.
    GET  /health  — Liveness probe for Docker / orchestrators.
    GET  /        — API documentation redirect.
"""

import logging
import os
import time
from contextlib import asynccontextmanager

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse

load_dotenv()  # Load .env when running locally; Docker passes vars via env_file

from graph import fraud_graph  # noqa: E402  (import after load_dotenv)
from models import ScoringOutput, TransactionInput  # noqa: E402

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)-8s | %(name)s | %(message)s",
)
logger = logging.getLogger(__name__)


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


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("ZephyrTravel Fraud Agent — starting up")
    _validate_env()
    model_name = os.environ.get("GEMINI_MODEL", "gemini-2.0-flash")
    logger.info("Environment validated — Gemini model: %s", model_name)
    logger.info("LangGraph pipeline ready: enrich_context → evaluate_rules → score_transaction")
    yield
    logger.info("ZephyrTravel Fraud Agent — shutting down")


# ---------------------------------------------------------------------------
# FastAPI application
# ---------------------------------------------------------------------------

app = FastAPI(
    title="ZephyrTravel Fraud Agent",
    description=(
        "LangGraph-powered fraud detection engine. "
        "Evaluates transaction risk using Gemini 1.5 Pro and PostgreSQL historical data. "
        "Specialized in detecting the 'Dubai Fraud Storm' pattern."
    ),
    version="1.0.0",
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
    return {"status": "ok", "service": "fraud-agent", "version": "1.0.0"}


@app.post(
    "/score",
    response_model=ScoringOutput,
    tags=["Fraud Detection"],
    summary="Score a transaction for fraud risk",
    responses={
        200: {"description": "Scoring completed successfully"},
        422: {"description": "Validation error — check input schema"},
        500: {"description": "Internal error during LangGraph pipeline execution"},
    },
)
async def score_transaction(transaction: TransactionInput) -> ScoringOutput:
    """
    Run the full LangGraph fraud detection pipeline on the supplied transaction.

    **Pipeline steps:**
    1. **Context Enrichment** — Queries PostgreSQL for email history, IP velocity,
       and BIN history in parallel (all MCP-replaceable tools).
    2. **Rules Evaluation** — Gemini 1.5 Pro evaluates 9 standard Dubai Fraud Storm
       signals plus any additional anomalies, returning structured FraudSignals.
    3. **Scoring** — Weights from `fraud_config.yaml` are applied to fired signals.
       Final score is clamped to 0–100 and mapped to an action.

    **Action thresholds (configurable in fraud_config.yaml):**
    - `approve`  — score 0–30
    - `review`   — score 31–70
    - `decline`  — score 71–100
    """
    txn_id = transaction.transaction_id or "unknown"
    logger.info(
        "POST /score | txn_id=%s amount=%.2f %s email=%s billing=%s ip=%s",
        txn_id,
        transaction.amount,
        transaction.currency,
        transaction.email,
        transaction.billing_country,
        transaction.ip_address,
    )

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

        result = await fraud_graph.ainvoke(initial_state)

        output = ScoringOutput(
            risk_score=result["risk_score"],
            action=result["action"],
            reasons=result["reasons"],
            analysis=result["analysis"],
        )

        logger.info(
            "POST /score | txn_id=%s score=%d action=%s reasons=%d",
            txn_id,
            output.risk_score,
            output.action,
            len(output.reasons),
        )

        return output

    except Exception as exc:
        logger.error("POST /score | pipeline error for txn_id=%s: %s", txn_id, exc, exc_info=True)
        raise HTTPException(
            status_code=500,
            detail=f"Fraud scoring pipeline error: {exc}",
        )

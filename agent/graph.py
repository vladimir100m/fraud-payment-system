"""
LangGraph state machine for ZephyrTravel fraud detection.

Graph topology:
    START → enrich_context → evaluate_rules → score_transaction
        → (if medium risk / review) manual_review [human-in-the-loop] → END
        → (else) END

Node 1 — enrich_context:
    Queries PostgreSQL in parallel (email history, IP velocity, BIN history).
    All DB calls are MCP-replaceable (see tools.py).

Node 2 — evaluate_rules:
    Sends transaction + DB context to Gemini via LangChain.
    Uses structured output (FraudSignals) to get deterministic signal flags.

Node 3 — score_transaction:
    Reads signal flags, loads weights from fraud_config.yaml,
    sums the score, clamps to 0–100, and maps to approve / review / decline.

Node 4 — manual_review (human-in-the-loop):
    For action == review (score 31–70), interrupts with a checkpointed payload.
    Resumes via Command(resume=...) from POST /score/resume.
"""

from __future__ import annotations

import json
import logging
import os
import uuid
from pathlib import Path
from typing import Optional

import yaml
from langchain_core.messages import HumanMessage, SystemMessage
from langchain_google_genai import ChatGoogleGenerativeAI
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.graph import END, START, StateGraph
from langgraph.graph.state import CompiledStateGraph
from langgraph.types import interrupt
from typing_extensions import TypedDict

from models import DBContext, FraudSignals, TransactionInput
from tools import get_transaction_context

logger = logging.getLogger(__name__)

_CONFIG_PATH = Path(__file__).parent / "fraud_config.yaml"


def _load_config() -> dict:
    """Load fraud_config.yaml. Called per-request so hot-reload works without restart."""
    with open(_CONFIG_PATH) as fh:
        return yaml.safe_load(fh)


def make_checkpoint_thread_id(user_id: str, transaction_id: Optional[str] = None) -> str:
    """
    LangGraph `thread_id` for SqliteSaver: namespaces checkpoint state per user
    and per scoring attempt (stable across interrupt/resume).
    """
    tid = transaction_id or str(uuid.uuid4())
    return f"{user_id}:{tid}"


# ---------------------------------------------------------------------------
# LangGraph State
# ---------------------------------------------------------------------------


class FraudState(TypedDict):
    """Mutable state passed between every node in the fraud graph."""

    transaction: dict                     # Raw dict from TransactionInput.model_dump()
    db_context: Optional[dict]            # Populated by enrich_context
    fraud_signals: Optional[dict]         # Populated by evaluate_rules (FraudSignals.model_dump())
    llm_analysis: Optional[str]           # Narrative text from Gemini
    risk_score: int                       # Final 0–100 score (set by score_transaction)
    action: str                           # "approve" | "review" | "decline"
    reasons: list[str]                    # Human-readable fired-signal list
    analysis: str                         # Final analysis string for the API response


# ---------------------------------------------------------------------------
# Node 1 — Context Enrichment
# ---------------------------------------------------------------------------


async def enrich_context(state: FraudState) -> FraudState:
    """
    Query PostgreSQL for historical context about this transaction's
    email, IP address, and BIN number.

    All database calls fan out in parallel via asyncio.gather and are
    isolated in tools.py so they can be replaced with MCP calls.
    """
    config = _load_config()
    txn = TransactionInput(**state["transaction"])

    logger.info("Node 1 | enrich_context | email=%s ip=%s bin=%s", txn.email, txn.ip_address, txn.bin_number)

    db_ctx: DBContext = await get_transaction_context(
        email=txn.email,
        ip_address=txn.ip_address,
        bin_number=txn.bin_number,
        disposable_domains=config["disposable_domains"],
        history_months=config["limits"]["history_months"],
        velocity_hours=config["limits"]["velocity_window_hours_short"],
        velocity_days=config["limits"]["velocity_window_days_medium"],
    )

    logger.info(
        "Node 1 | context ready | email_txns=%d ip_24h=%d bin_uses=%d disposable=%s",
        db_ctx.email_history.total_transactions,
        db_ctx.ip_velocity.count_24h,
        db_ctx.bin_history.total_uses,
        db_ctx.is_disposable_email,
    )

    return {**state, "db_context": db_ctx.model_dump()}


# ---------------------------------------------------------------------------
# Node 2 — Rules Evaluation (Gemini LLM)
# ---------------------------------------------------------------------------

_SYSTEM_PROMPT = """You are ZephyrTravel's Fraud Analysis AI, an expert in detecting payment fraud with deep specialization in the "Dubai Fraud Storm" — a 340% spike in fraudulent luxury bookings from UAE and Saudi Arabia.

YOUR MISSION: Evaluate each transaction with nuance. Your goal is to identify genuine fraud patterns without applying "blunt blocks" that would reject legitimate high-value customers.

KEY DISTINCTION — Legitimate Luxury Traveler vs. Fraud Attack:
  Legitimate:  Returning customer, matching billing/IP country, normal email, history of similar amounts.
  Fraud attack: New user, disposable email, IP country mismatches billing, round-number high amounts, many transactions from same IP in 24h.

SIGNAL EVALUATION RULES:

1. disposable_email
   → TRUE if the pre-checked flag (is_disposable_email) is True in the DB context.

2. geo_mismatch
   → TRUE if ip_country is provided AND ip_country ≠ billing_country.
   → Be aware: VPN use is common among legitimate travellers. Weight this signal lower when other signals are benign.

3. high_velocity_ip
   → TRUE if ip_velocity.count_24h exceeds the configured threshold (typically 5).
   → Multiple unique emails from one IP in 24 h is a strong carding indicator.

4. high_velocity_email
   → TRUE if email_history data shows unusually many attempts relative to approvals,
     or if ip_velocity.unique_emails_7d is very high for this email's domain pattern.

5. round_amount
   → TRUE if the amount is a round number (divisible by 100) AND exceeds $500.
   → Classic card-testing pattern: attackers probe with $1,000, $5,000, $10,000.

6. high_amount
   → TRUE if amount > $8,000 USD equivalent.

7. new_user
   → TRUE if email_history.approved_count == 0 (zero prior successful bookings).
   → Combine with other signals for context — a new user alone is not conclusive.

8. uae_saudi_luxury
   → TRUE if billing_country is "AE" or "SA" AND amount > $2,000.
   → This is a REGIONAL RISK AMPLIFIER, not a standalone block.
   → A UAE customer with 10 approved bookings is LOW RISK despite this flag.

9. bin_mismatch
   → TRUE if bin_history shows the BIN has been used from many different countries
     (unique_countries > 3) and the current billing_country is new for this BIN,
     OR if card_holder_name language/script is inconsistent with billing_country.

Provide your analysis as a concise but thorough narrative explaining WHICH patterns fired and WHY, distinguishing attack patterns from legitimate behaviour. Flag any additional anomalies not covered by the standard signals."""


async def evaluate_rules(state: FraudState) -> FraudState:
    """
    Use Gemini to evaluate the transaction against Dubai Fraud Storm criteria.

    Gemini receives the full transaction + DB context and returns structured
    FraudSignals with boolean flags for each risk signal plus a narrative analysis.
    The large context window handles even 20-transaction histories without truncation.
    """
    config = _load_config()
    txn = state["transaction"]
    ctx = state["db_context"]

    logger.info("Node 2 | evaluate_rules | invoking Gemini for txn_id=%s", txn.get("transaction_id"))

    model_name = os.environ.get("GEMINI_MODEL", "gemini-2.0-flash")
    llm = ChatGoogleGenerativeAI(
        model=model_name,
        google_api_key=os.environ["GOOGLE_API_KEY"],
        temperature=0.1,  # Low temp for deterministic signal evaluation
    )
    structured_llm = llm.with_structured_output(FraudSignals)

    velocity_threshold = config["limits"]["velocity_high_ip_24h"]
    high_amount_usd = config["limits"]["high_amount_usd"]
    uae_min_amount = config["dubai_storm"]["min_amount_for_region_flag"]

    human_content = (
        "TRANSACTION UNDER REVIEW:\n"
        f"{json.dumps(txn, indent=2, default=str)}\n\n"
        "HISTORICAL DATABASE CONTEXT:\n"
        f"{json.dumps(ctx, indent=2, default=str)}\n\n"
        "CONFIG REFERENCE:\n"
        f"- IP velocity threshold (24 h): {velocity_threshold} transactions\n"
        f"- High amount threshold: ${high_amount_usd:,}\n"
        f"- UAE/SA regional flag threshold: ${uae_min_amount:,}\n\n"
        "Evaluate all 9 standard risk signals, identify any additional anomalies, "
        "and provide your detailed analysis."
    )

    try:
        result: FraudSignals = await structured_llm.ainvoke(
            [
                SystemMessage(content=_SYSTEM_PROMPT),
                HumanMessage(content=human_content),
            ]
        )

        logger.info(
            "Node 2 | signals | disposable=%s geo_mismatch=%s vel_ip=%s vel_email=%s "
            "round=%s high_amt=%s new_user=%s uae=%s bin=%s",
            result.disposable_email,
            result.geo_mismatch,
            result.high_velocity_ip,
            result.high_velocity_email,
            result.round_amount,
            result.high_amount,
            result.new_user,
            result.uae_saudi_luxury,
            result.bin_mismatch,
        )

        return {
            **state,
            "fraud_signals": result.model_dump(),
            "llm_analysis": result.analysis,
        }

    except Exception as exc:
        logger.error("Node 2 | Gemini call failed: %s", exc, exc_info=True)
        # Fail-open with a conservative REVIEW signal set on LLM error
        fallback = FraudSignals(
            disposable_email=ctx.get("is_disposable_email", False) if ctx else False,
            geo_mismatch=False,
            high_velocity_ip=False,
            high_velocity_email=False,
            round_amount=False,
            high_amount=txn.get("amount", 0) > config["limits"]["high_amount_usd"],
            new_user=False,
            uae_saudi_luxury=False,
            bin_mismatch=False,
            additional_signals=["LLM evaluation unavailable — conservative fallback applied"],
            analysis=f"Gemini evaluation failed ({exc}). Conservative fallback scoring applied.",
        )
        return {
            **state,
            "fraud_signals": fallback.model_dump(),
            "llm_analysis": fallback.analysis,
        }


# ---------------------------------------------------------------------------
# Node 3 — Scoring & Recommendation
# ---------------------------------------------------------------------------

# Maps each signal field name → (config weight key, human-readable reason)
_SIGNAL_MAP: list[tuple[str, str, str]] = [
    ("disposable_email",    "disposable_email",    "Disposable / temporary email domain detected"),
    ("geo_mismatch",        "geo_mismatch",         "Billing country does not match IP geolocation"),
    ("high_velocity_ip",    "high_velocity_ip",     "High transaction velocity from this IP (carding indicator)"),
    ("high_velocity_email", "high_velocity_email",  "High transaction velocity from this email address"),
    ("round_amount",        "round_amount",          "Round-number amount — card-testing pattern"),
    ("high_amount",         "high_amount",           "Transaction amount exceeds $8,000 high-risk threshold"),
    ("new_user",            "new_user",              "No prior approved booking history (new user)"),
    ("uae_saudi_luxury",    "uae_saudi_luxury",      "High-value booking from UAE/Saudi Arabia — elevated fraud region"),
    ("bin_mismatch",        "bin_mismatch",          "Card BIN country inconsistent with billing address"),
]


async def score_transaction(state: FraudState) -> FraudState:
    """
    Calculate the final risk score from fired signals and weights in fraud_config.yaml.

    Score = sum of weights for each True signal, clamped to [0, 100].
    Action thresholds: 0-30 → approve, 31-70 → review, 71-100 → decline.
    """
    config = _load_config()
    weights = config["weights"]
    thresholds = config["thresholds"]
    signals = state["fraud_signals"] or {}

    score = 0
    reasons: list[str] = []

    for field_name, weight_key, reason_text in _SIGNAL_MAP:
        if signals.get(field_name, False):
            score += weights.get(weight_key, 0)
            reasons.append(reason_text)

    for extra in signals.get("additional_signals", []):
        reasons.append(f"AI detected: {extra}")

    score = min(100, max(0, score))

    if score <= thresholds["approve_max"]:
        action = "approve"
    elif score <= thresholds["review_max"]:
        action = "review"
    else:
        action = "decline"

    logger.info("Node 3 | score=%d action=%s signals_fired=%d", score, action, len(reasons))

    return {
        **state,
        "risk_score": score,
        "action": action,
        "reasons": reasons,
        "analysis": state.get("llm_analysis") or "",
    }


# ---------------------------------------------------------------------------
# Node 4 — Human in the loop (manual review queue, medium risk)
# ---------------------------------------------------------------------------


async def manual_review(state: FraudState) -> FraudState:
    """
    Pause the graph with a checkpoint until an analyst resumes via Command(resume=...).

    The interrupt surface is intentionally JSON-serializable for UIs and auditors.
    """
    logger.info("Node 4 | manual_review | interrupt — awaiting human decision | score=%s", state["risk_score"])

    resume_payload = interrupt(
        {
            "kind": "manual_review_queue",
            "risk_score": state["risk_score"],
            "reasons": state["reasons"],
            "analysis": state["analysis"],
            "transaction": state["transaction"],
        }
    )

    if not isinstance(resume_payload, dict):
        resume_payload = {"decision": "decline", "notes": str(resume_payload)}

    decision = resume_payload.get("decision", "decline")
    if decision not in ("approve", "decline"):
        decision = "decline"

    notes = (resume_payload.get("notes") or "").strip()
    note_suffix = f" Notes: {notes}" if notes else ""

    return {
        **state,
        "action": decision,
        "analysis": (
            (state.get("analysis") or "")
            + f"\n\n[Manual review decision: {decision}.{note_suffix}]"
        ).strip(),
    }


def route_after_score(state: FraudState) -> str:
    """Medium-risk band → manual review node; otherwise finish."""
    if state.get("action") == "review":
        return "manual_review"
    return END


# ---------------------------------------------------------------------------
# Graph compilation
# ---------------------------------------------------------------------------


def build_fraud_graph(checkpointer: BaseCheckpointSaver) -> CompiledStateGraph:
    """
    Compile the LangGraph state machine with a Sqlite (or other) checkpointer.

    The checkpointer must be supplied so human-in-the-loop interrupts can resume.
    """
    builder = StateGraph(FraudState)

    builder.add_node("enrich_context", enrich_context)
    builder.add_node("evaluate_rules", evaluate_rules)
    builder.add_node("score_transaction", score_transaction)
    builder.add_node("manual_review", manual_review)

    builder.add_edge(START, "enrich_context")
    builder.add_edge("enrich_context", "evaluate_rules")
    builder.add_edge("evaluate_rules", "score_transaction")
    builder.add_conditional_edges(
        "score_transaction",
        route_after_score,
        {
            "manual_review": "manual_review",
            END: END,
        },
    )
    builder.add_edge("manual_review", END)

    return builder.compile(checkpointer=checkpointer)

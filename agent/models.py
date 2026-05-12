"""
Pydantic models for the ZephyrTravel Fraud Agent.

All request/response bodies and internal state models are defined here
to ensure consistent typing across the LangGraph pipeline and FastAPI layer.
"""

from typing import Literal, Optional
from pydantic import BaseModel, Field


class TransactionInput(BaseModel):
    """Full transaction details submitted to the /score endpoint."""

    user_id: str = Field(
        ...,
        min_length=1,
        description="End-user or service account id used as the LangGraph checkpoint thread namespace",
    )
    transaction_id: Optional[str] = Field(
        None, description="External reference ID from the upstream payment gateway"
    )
    amount: float = Field(..., gt=0, description="Transaction amount in the specified currency")
    currency: str = Field("USD", min_length=3, max_length=3, description="ISO 4217 currency code")
    email: str = Field(..., description="Customer email address")
    ip_address: str = Field(..., description="Customer IP address at time of transaction")
    billing_country: str = Field(
        ..., min_length=2, max_length=2, description="ISO 3166-1 alpha-2 billing country code"
    )
    shipping_country: str = Field(
        ..., min_length=2, max_length=2, description="ISO 3166-1 alpha-2 shipping country code"
    )
    bin_number: str = Field(
        ..., min_length=6, max_length=6, description="First 6 digits of the payment card (BIN/IIN)"
    )
    ip_country: Optional[str] = Field(
        None,
        min_length=2,
        max_length=2,
        description="ISO 3166-1 alpha-2 country resolved from IP (pre-resolved by gateway)",
    )
    card_holder_name: Optional[str] = Field(None, description="Name as it appears on the payment card")
    merchant_category: Optional[str] = Field(
        None, description="Merchant category code or description (e.g. 'luxury_travel')"
    )

    model_config = {
        "json_schema_extra": {
            "example": {
                "user_id": "user_01HQ",
                "transaction_id": "txn_dubai_001",
                "amount": 7500.00,
                "currency": "USD",
                "email": "traveler@tempmail.com",
                "ip_address": "185.220.101.45",
                "billing_country": "AE",
                "shipping_country": "AE",
                "ip_country": "RU",
                "bin_number": "411111",
                "card_holder_name": "Ahmed Al Rashid",
                "merchant_category": "luxury_travel",
            }
        }
    }


class EmailHistoryContext(BaseModel):
    """Historical transaction data for an email address."""

    total_transactions: int
    approved_count: int
    declined_count: int
    review_count: int
    avg_amount: float
    max_amount: float
    first_seen: Optional[str]
    last_seen: Optional[str]
    unique_ips: int
    unique_countries: int


class IPVelocityContext(BaseModel):
    """Transaction velocity metrics for an IP address."""

    count_24h: int
    count_7d: int
    unique_emails_24h: int
    unique_emails_7d: int


class BINHistoryContext(BaseModel):
    """Historical usage data for a BIN number."""

    total_uses: int
    unique_emails: int
    unique_ips: int
    unique_countries: int
    declined_count: int
    avg_amount: float


class DBContext(BaseModel):
    """Aggregated database context assembled by Node 1 (Context Enrichment)."""

    email_history: EmailHistoryContext
    ip_velocity: IPVelocityContext
    bin_history: BINHistoryContext
    is_disposable_email: bool


class FraudSignals(BaseModel):
    """
    Structured output produced by Node 2 (Rules Evaluation via Gemini LLM).

    Each boolean field maps directly to a weight in fraud_config.yaml.
    The LLM evaluates all signals in one structured call for efficiency.
    """

    disposable_email: bool = Field(
        description="Email uses a known disposable/temporary domain"
    )
    geo_mismatch: bool = Field(
        description="Billing country does not match the IP geolocation country"
    )
    high_velocity_ip: bool = Field(
        description="Unusually high number of transactions from this IP in the last 24 hours (carding indicator)"
    )
    high_velocity_email: bool = Field(
        description="Unusually high number of transactions from this email in the last 7 days"
    )
    round_amount: bool = Field(
        description="Transaction amount is a suspiciously round number above the minimum threshold (card-testing pattern)"
    )
    high_amount: bool = Field(
        description="Transaction amount exceeds the $8,000 high-risk threshold"
    )
    new_user: bool = Field(
        description="Customer has zero prior approved transactions — new user with high-value attempt"
    )
    uae_saudi_luxury: bool = Field(
        description="High-value transaction from UAE/Saudi Arabia — elevated-fraud region per Dubai Storm intelligence"
    )
    bin_mismatch: bool = Field(
        description="Card BIN issuing country does not match the billing address country"
    )
    additional_signals: list[str] = Field(
        default_factory=list,
        description="Any additional risk patterns or anomalies identified beyond the standard signals",
    )
    analysis: str = Field(
        description=(
            "Detailed narrative analysis of the transaction risk profile. "
            "Explain the reasoning behind each fired signal and distinguish "
            "legitimate luxury travel from fraud attack patterns."
        )
    )


class ScoringOutput(BaseModel):
    """Final fraud scoring response returned by the /score endpoint."""

    risk_score: int = Field(
        ..., ge=0, le=100, description="Fraud risk score from 0 (very safe) to 100 (certain fraud)"
    )
    action: Literal["approve", "review", "decline"] = Field(
        ..., description="Recommended action: approve (0-30), review (31-70), decline (71-100)"
    )
    reasons: list[str] = Field(..., description="Human-readable list of fired risk signals")
    analysis: str = Field(
        ..., description="Narrative analysis from the Gemini AI agent explaining the decision"
    )
    workflow_status: Literal["completed", "awaiting_manual_review"] = Field(
        default="completed",
        description=(
            "completed — pipeline finished; "
            "awaiting_manual_review — medium-risk band; graph paused until POST /score/resume"
        ),
    )
    checkpoint_thread_id: Optional[str] = Field(
        None,
        description="LangGraph checkpoint thread id when workflow_status is awaiting_manual_review",
    )


class ResumeManualReviewInput(BaseModel):
    """Resume payload after a human decision on the manual review queue."""

    checkpoint_thread_id: str = Field(
        ...,
        min_length=1,
        description="Same id returned as checkpoint_thread_id from /score when awaiting_manual_review",
    )
    decision: Literal["approve", "decline"] = Field(
        ..., description="Human decision: approve or decline the transaction"
    )
    notes: Optional[str] = Field(None, description="Optional analyst notes recorded in the analysis text")

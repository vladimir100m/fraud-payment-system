"""
Database lookup tools for the ZephyrTravel Fraud Agent.

Each function is deliberately structured as an independent async callable so that
the implementation can be swapped for an MCP tool call without changing the
calling interface in graph.py.

MCP migration path (per function):
    current:  result = await get_email_history(email, months)
    with MCP: result = await mcp_client.call_tool("get_email_history", {"email": email, "months": months})
"""

import asyncio
import logging
import os
from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from models import BINHistoryContext, DBContext, EmailHistoryContext, IPVelocityContext

logger = logging.getLogger(__name__)

_engine: Optional[AsyncEngine] = None


def _get_db_engine() -> AsyncEngine:
    """
    Lazily initialise and return the shared async SQLAlchemy engine.

    Converts the DATABASE_URL from the standard postgresql:// scheme to the
    asyncpg driver scheme (postgresql+asyncpg://) required by SQLAlchemy async.
    """
    global _engine
    if _engine is None:
        raw_url = os.environ["DATABASE_URL"]
        if raw_url.startswith("postgres://"):
            raw_url = raw_url.replace("postgres://", "postgresql+asyncpg://", 1)
        elif raw_url.startswith("postgresql://"):
            raw_url = raw_url.replace("postgresql://", "postgresql+asyncpg://", 1)
        # already postgresql+asyncpg:// — leave as-is
        _engine = create_async_engine(raw_url, pool_size=5, max_overflow=10, pool_pre_ping=True)
    return _engine


# ---------------------------------------------------------------------------
# Individual database tools
# Each function returns a typed model. Errors are caught and replaced with
# safe zero-value defaults so a DB outage never halts the scoring pipeline.
# ---------------------------------------------------------------------------


async def get_email_history(email: str, months: int = 6) -> EmailHistoryContext:
    """
    Retrieve aggregated transaction history for an email address.

    Args:
        email:  Customer email to look up.
        months: How many months of history to include (default 6).

    Returns:
        EmailHistoryContext with counts, amounts, and behavioral metadata.

    MCP Note:
        Replace body with:
            return await mcp_client.call_tool("get_email_history", {"email": email, "months": months})
    """
    engine = _get_db_engine()
    cutoff = datetime.now(timezone.utc) - timedelta(days=months * 30)

    query = text("""
        SELECT
            COUNT(*)                                                    AS total_transactions,
            COUNT(CASE WHEN status = 'APPROVED' THEN 1 END)            AS approved_count,
            COUNT(CASE WHEN status = 'DECLINED' THEN 1 END)            AS declined_count,
            COUNT(CASE WHEN status = 'REVIEW'   THEN 1 END)            AS review_count,
            AVG(amount::numeric)                                        AS avg_amount,
            MAX(amount::numeric)                                        AS max_amount,
            MIN(timestamp)                                              AS first_seen,
            MAX(timestamp)                                              AS last_seen,
            COUNT(DISTINCT ip_address)                                  AS unique_ips,
            COUNT(DISTINCT billing_country)                             AS unique_countries
        FROM "Transaction"
        WHERE email     = :email
          AND timestamp >= :cutoff
    """)

    try:
        async with engine.connect() as conn:
            result = await conn.execute(query, {"email": email, "cutoff": cutoff})
            row = result.mappings().first()
            if row:
                return EmailHistoryContext(
                    total_transactions=int(row["total_transactions"] or 0),
                    approved_count=int(row["approved_count"] or 0),
                    declined_count=int(row["declined_count"] or 0),
                    review_count=int(row["review_count"] or 0),
                    avg_amount=float(row["avg_amount"] or 0.0),
                    max_amount=float(row["max_amount"] or 0.0),
                    first_seen=row["first_seen"].isoformat() if row["first_seen"] else None,
                    last_seen=row["last_seen"].isoformat() if row["last_seen"] else None,
                    unique_ips=int(row["unique_ips"] or 0),
                    unique_countries=int(row["unique_countries"] or 0),
                )
    except Exception as exc:
        logger.warning("DB tool get_email_history failed for %s: %s", email, exc)

    return EmailHistoryContext(
        total_transactions=0,
        approved_count=0,
        declined_count=0,
        review_count=0,
        avg_amount=0.0,
        max_amount=0.0,
        first_seen=None,
        last_seen=None,
        unique_ips=0,
        unique_countries=0,
    )


async def get_ip_velocity(ip_address: str, hours: int = 24, days: int = 7) -> IPVelocityContext:
    """
    Retrieve transaction velocity metrics for an IP address.

    Args:
        ip_address: The IP to query.
        hours:      Short-window lookback in hours (default 24).
        days:       Medium-window lookback in days (default 7).

    Returns:
        IPVelocityContext with counts across both time windows.

    MCP Note:
        Replace body with:
            return await mcp_client.call_tool("get_ip_velocity", {"ip": ip_address, "hours": hours, "days": days})
    """
    engine = _get_db_engine()
    now = datetime.now(timezone.utc)
    cutoff_short = now - timedelta(hours=hours)
    cutoff_medium = now - timedelta(days=days)

    query = text("""
        SELECT
            COUNT(CASE WHEN timestamp >= :cutoff_short  THEN 1    END)          AS count_24h,
            COUNT(CASE WHEN timestamp >= :cutoff_medium THEN 1    END)          AS count_7d,
            COUNT(DISTINCT CASE WHEN timestamp >= :cutoff_short  THEN email END) AS unique_emails_24h,
            COUNT(DISTINCT CASE WHEN timestamp >= :cutoff_medium THEN email END) AS unique_emails_7d
        FROM "Transaction"
        WHERE ip_address = :ip_address
    """)

    try:
        async with engine.connect() as conn:
            result = await conn.execute(
                query,
                {"ip_address": ip_address, "cutoff_short": cutoff_short, "cutoff_medium": cutoff_medium},
            )
            row = result.mappings().first()
            if row:
                return IPVelocityContext(
                    count_24h=int(row["count_24h"] or 0),
                    count_7d=int(row["count_7d"] or 0),
                    unique_emails_24h=int(row["unique_emails_24h"] or 0),
                    unique_emails_7d=int(row["unique_emails_7d"] or 0),
                )
    except Exception as exc:
        logger.warning("DB tool get_ip_velocity failed for %s: %s", ip_address, exc)

    return IPVelocityContext(count_24h=0, count_7d=0, unique_emails_24h=0, unique_emails_7d=0)


async def get_bin_history(bin_number: str) -> BINHistoryContext:
    """
    Retrieve historical usage data for a card BIN number.

    Args:
        bin_number: First 6 digits of the payment card.

    Returns:
        BINHistoryContext with usage counts and risk indicators.

    MCP Note:
        Replace body with:
            return await mcp_client.call_tool("get_bin_history", {"bin": bin_number})
        Or integrate with a third-party BIN database via MCP.
    """
    engine = _get_db_engine()

    query = text("""
        SELECT
            COUNT(*)                                         AS total_uses,
            COUNT(DISTINCT email)                            AS unique_emails,
            COUNT(DISTINCT ip_address)                       AS unique_ips,
            COUNT(DISTINCT billing_country)                  AS unique_countries,
            COUNT(CASE WHEN status = 'DECLINED' THEN 1 END)  AS declined_count,
            AVG(amount::numeric)                             AS avg_amount
        FROM "Transaction"
        WHERE bin_number = :bin_number
    """)

    try:
        async with engine.connect() as conn:
            result = await conn.execute(query, {"bin_number": bin_number})
            row = result.mappings().first()
            if row:
                return BINHistoryContext(
                    total_uses=int(row["total_uses"] or 0),
                    unique_emails=int(row["unique_emails"] or 0),
                    unique_ips=int(row["unique_ips"] or 0),
                    unique_countries=int(row["unique_countries"] or 0),
                    declined_count=int(row["declined_count"] or 0),
                    avg_amount=float(row["avg_amount"] or 0.0),
                )
    except Exception as exc:
        logger.warning("DB tool get_bin_history failed for %s: %s", bin_number, exc)

    return BINHistoryContext(
        total_uses=0, unique_emails=0, unique_ips=0, unique_countries=0, declined_count=0, avg_amount=0.0
    )


def check_disposable_email(email: str, disposable_domains: list[str]) -> bool:
    """
    Check whether an email address belongs to a known disposable domain.

    Args:
        email:              Email address to check.
        disposable_domains: List of known throwaway domains from fraud_config.yaml.

    Returns:
        True if the domain is in the blocklist.

    MCP Note:
        Can be augmented with:
            result = await mcp_client.call_tool("check_disposable_domain", {"domain": domain})
    """
    if "@" not in email:
        return False
    domain = email.split("@")[-1].lower().strip()
    return domain in {d.lower() for d in disposable_domains}


# ---------------------------------------------------------------------------
# Orchestrator — called by Node 1 (Context Enrichment)
# ---------------------------------------------------------------------------


async def get_transaction_context(
    email: str,
    ip_address: str,
    bin_number: str,
    disposable_domains: list[str],
    history_months: int,
    velocity_hours: int,
    velocity_days: int,
) -> DBContext:
    """
    Orchestrate all database lookups for a single transaction in parallel.

    This is the primary MCP integration point. Each sub-call maps 1:1 to
    an MCP tool. To migrate, replace the asyncio.gather with individual
    MCP tool invocations:

        email_history = await mcp_client.call_tool("get_email_history", {...})
        ip_velocity   = await mcp_client.call_tool("get_ip_velocity",   {...})
        bin_history   = await mcp_client.call_tool("get_bin_history",   {...})

    Args:
        email:              Customer email address.
        ip_address:         Customer IP address.
        bin_number:         Payment card BIN.
        disposable_domains: Blocklist from fraud_config.yaml.
        history_months:     Lookback window for email history.
        velocity_hours:     Short velocity window (hours).
        velocity_days:      Medium velocity window (days).

    Returns:
        DBContext aggregating all tool outputs.
    """
    email_history, ip_velocity, bin_history = await asyncio.gather(
        get_email_history(email, history_months),
        get_ip_velocity(ip_address, velocity_hours, velocity_days),
        get_bin_history(bin_number),
    )

    is_disposable = check_disposable_email(email, disposable_domains)

    return DBContext(
        email_history=email_history,
        ip_velocity=ip_velocity,
        bin_history=bin_history,
        is_disposable_email=is_disposable,
    )

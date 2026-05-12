/**
 * Hard Rules — deterministic, zero-latency fraud gates evaluated in the backend
 * BEFORE any traffic reaches the Python Agent Brain (Gemini LLM).
 *
 * Decision boundary:
 *   Hard rules  →  obvious fraud that doesn't need AI nuance (velocity attacks,
 *                  blacklisted actors, throwaway emails). Rejected here → DECLINED.
 *
 *   Smart rules →  everything that passes hard rules is forwarded to the agent
 *                  for nuanced LangGraph evaluation.
 *
 * Keep the DISPOSABLE_DOMAINS list in sync with agent/fraud_config.yaml.
 */

import Redis from "ioredis";
import { VelocityData } from "../middleware/velocity.js";
import { CreateTransactionInput } from "../modules/transactions/transaction.schema.js";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface HardRuleViolation {
  /** Machine-readable rule identifier — becomes the `analysis` prefix in the DB. */
  rule:
    | "VELOCITY_EMAIL"
    | "VELOCITY_IP"
    | "DISPOSABLE_EMAIL"
    | "BLACKLISTED_EMAIL"
    | "BLACKLISTED_IP";
  /** Human-readable reason stored in the transaction `reasons` array. */
  reason: string;
}

export interface HardRuleLimits {
  emailVelocityLimit: number; // max requests per email in the 10-min Redis window
  ipVelocityLimit: number;    // max requests per IP in the 10-min Redis window
}

// ─── Disposable email domain blocklist ────────────────────────────────────────
// Source of truth: agent/fraud_config.yaml → disposable_domains
// Keep both lists in sync when adding new domains.

const DISPOSABLE_DOMAINS = new Set([
  "mailinator.com",
  "guerrillamail.com",
  "guerrillamail.info",
  "guerrillamailblock.com",
  "throwaway.email",
  "tempmail.com",
  "temp-mail.org",
  "yopmail.com",
  "sharklasers.com",
  "grr.la",
  "spam4.me",
  "trashmail.com",
  "dispostable.com",
  "mailnull.com",
  "spamgourmet.com",
  "mytemp.email",
  "fakeinbox.com",
  "discard.email",
  "mailnesia.com",
  "getairmail.com",
  "maildrop.cc",
  "spamfree24.org",
  "spaml.de",
  "tempr.email",
  "nwytg.net",
  "moakt.com",
  "inboxbear.com",
  "ezztt.com",
  "binkmail.com",
  "safetymail.info",
]);

// ─── Individual rule checks ───────────────────────────────────────────────────

/**
 * Rule 1 — Velocity (10-minute window, counters set by velocityMiddleware).
 * Rejects card-testing attacks that fire many requests from the same email or IP.
 */
export function checkVelocityLimits(
  velocity: VelocityData,
  limits: HardRuleLimits,
): HardRuleViolation | null {
  if (velocity.emailCount > limits.emailVelocityLimit) {
    return {
      rule: "VELOCITY_EMAIL",
      reason: `Email velocity limit exceeded: ${velocity.emailCount} attempts in the last 10 minutes (limit: ${limits.emailVelocityLimit})`,
    };
  }
  if (velocity.ipCount > limits.ipVelocityLimit) {
    return {
      rule: "VELOCITY_IP",
      reason: `IP velocity limit exceeded: ${velocity.ipCount} attempts in the last 10 minutes (limit: ${limits.ipVelocityLimit})`,
    };
  }
  return null;
}

/**
 * Rule 2 — Disposable email domain.
 * Throwaway addresses are a strong carding indicator; block before any LLM call.
 */
export function checkDisposableEmail(
  email: string,
): HardRuleViolation | null {
  const domain = email.split("@")[1]?.toLowerCase().trim();
  if (domain && DISPOSABLE_DOMAINS.has(domain)) {
    return {
      rule: "DISPOSABLE_EMAIL",
      reason: `Disposable email domain detected: ${domain}`,
    };
  }
  return null;
}

/**
 * Rule 3 — Blacklist (Redis-backed, set externally by ops/fraud analysts).
 *
 * Keys:
 *   blacklist:email:{email}   — value can be anything; existence = blocked
 *   blacklist:ip:{ip}         — value can be anything; existence = blocked
 *
 * To add a bad actor:
 *   redis-cli SET "blacklist:email:bad@example.com" "manual-block"
 *   redis-cli SET "blacklist:ip:1.2.3.4" "manual-block"
 */
export async function checkBlacklist(
  redis: Redis,
  email: string,
  ip: string,
): Promise<HardRuleViolation | null> {
  const [emailBlocked, ipBlocked] = await Promise.all([
    redis.exists(`blacklist:email:${email}`),
    redis.exists(`blacklist:ip:${ip}`),
  ]);

  if (emailBlocked) {
    return {
      rule: "BLACKLISTED_EMAIL",
      reason: `Email address is blacklisted: ${email}`,
    };
  }
  if (ipBlocked) {
    return {
      rule: "BLACKLISTED_IP",
      reason: `IP address is blacklisted: ${ip}`,
    };
  }
  return null;
}

// ─── Master gate ─────────────────────────────────────────────────────────────

/**
 * Run all hard rules in order of cost (cheapest first).
 * Returns the first violation found, or null if the transaction is clean.
 *
 * Evaluation order:
 *   1. Velocity limits   (in-memory, O(1))
 *   2. Disposable email  (Set lookup, O(1))
 *   3. Blacklist         (2× Redis EXISTS, async but fast)
 */
export async function applyHardRules(
  input: CreateTransactionInput,
  velocity: VelocityData,
  redis: Redis,
  limits: HardRuleLimits,
): Promise<HardRuleViolation | null> {
  return (
    checkVelocityLimits(velocity, limits) ??
    checkDisposableEmail(input.email) ??
    (await checkBlacklist(redis, input.email, input.ip_address))
  );
}

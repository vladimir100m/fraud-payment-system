import { randomUUID } from "node:crypto";
import { AnalystAction, Transaction, Status, PrismaClient } from "@prisma/client";
import Redis from "ioredis";
import { CreateTransactionInput } from "./transaction.schema.js";
import { TransactionRepository } from "./transaction.repository.js";
import {
  resumeManualReview,
  scoreTransaction,
  ScoreRequest,
} from "../../clients/agentBrain.js";
import { VelocityData } from "../../middleware/velocity.js";
import type { DecideBodyInput, ListTransactionsQuery } from "./transaction.schema.js";
import { transactionEvents } from "../../events/transactionEvents.js";
import { applyHardRules, HardRuleLimits } from "../../rules/hardRules.js";
import { env } from "../../config/env.js";

const HARD_RULE_LIMITS: HardRuleLimits = {
  emailVelocityLimit: env.HARD_RULE_EMAIL_VELOCITY_LIMIT,
  ipVelocityLimit: env.HARD_RULE_IP_VELOCITY_LIMIT,
};

export class TransactionService {
  constructor(
    private readonly repository: TransactionRepository,
    private readonly redis: Redis,
  ) {}

  async processTransaction(
    input: CreateTransactionInput,
    velocity: VelocityData,
  ): Promise<Transaction> {
    // ── Step 1: Hard rules gate ───────────────────────────────────────────────
    // Deterministic, zero-latency checks. Violations are DECLINED immediately
    // and persisted to the DB. The AI agent is never called for these.
    const violation = await applyHardRules(
      input,
      velocity,
      this.redis,
      HARD_RULE_LIMITS,
    );

    if (violation) {
      const transaction = await this.repository.create({
        ...input,
        status: Status.DECLINED,
        risk_score: 100,
        reasons: [violation.reason],
        analysis: `Hard rule triggered: ${violation.rule}`,
      });

      transactionEvents.emit("change", { type: "created", id: transaction.id });
      return transaction;
    }

    // ── Step 2: Smart rules (AI agent) ────────────────────────────────────────
    // Only transactions that pass all hard rules reach the LangGraph pipeline.
    const scoringRunId = randomUUID();
    const scoreRequest: ScoreRequest = {
      user_id: input.email,
      transaction_id: scoringRunId,
      email: input.email,
      ip_address: input.ip_address,
      amount: input.amount,
      currency: input.currency,
      billing_country: input.billing_country,
      shipping_country: input.shipping_country,
      bin_number: input.bin_number,
      email_velocity: velocity.emailCount,
      ip_velocity: velocity.ipCount,
    };

    const scoreResult = await scoreTransaction(scoreRequest);
    const { risk_score, status, reasons, analysis, checkpoint_thread_id } =
      scoreResult;

    const transaction = await this.repository.create({
      ...input,
      status: status as Status,
      risk_score,
      reasons,
      analysis,
      agent_checkpoint_thread_id: checkpoint_thread_id ?? null,
    });

    transactionEvents.emit("change", {
      type: "created",
      id: transaction.id,
    });

    return transaction;
  }

  async listTransactions(
    query: ListTransactionsQuery,
  ): Promise<Transaction[]> {
    return this.repository.findManyFiltered(query);
  }

  async decideOnReview(
    id: string,
    body: DecideBodyInput,
  ): Promise<Transaction> {
    const existing = await this.repository.findById(id);
    if (!existing) {
      const err = new Error("TRANSACTION_NOT_FOUND") as Error & {
        statusCode: number;
      };
      err.statusCode = 404;
      throw err;
    }

    if (existing.status !== "REVIEW") {
      const err = new Error("TRANSACTION_NOT_IN_REVIEW") as Error & {
        statusCode: number;
      };
      err.statusCode = 409;
      throw err;
    }

    if (existing.agent_checkpoint_thread_id) {
      try {
        await resumeManualReview({
          checkpoint_thread_id: existing.agent_checkpoint_thread_id,
          decision: body.decision === "force_approve" ? "approve" : "decline",
        });
      } catch {
        const wrapped = new Error(
          "AGENT_RESUME_FAILED: could not complete LangGraph manual review on the agent",
        ) as Error & { statusCode: number };
        wrapped.statusCode = 502;
        throw wrapped;
      }
    }

    const next: { status: Status; action: AnalystAction } =
      body.decision === "force_approve"
        ? { status: "APPROVED", action: AnalystAction.FORCE_APPROVED }
        : { status: "DECLINED", action: AnalystAction.CONFIRMED_FRAUD };

    const updated = await this.repository.updateDecision(
      id,
      next.status,
      next.action,
    );

    transactionEvents.emit("change", { type: "updated", id: updated.id });

    return updated;
  }

  /** Aggregates shown in dashboard header (Dubai Storm stats). */
  async getDashboardStats(client: PrismaClient): Promise<{
    chargebackRiskAvoided: number;
    manualQueueSize: number;
    fraudRateAmongReviewDecisionsPct: number;
    analystDecisionCount: number;
  }> {
    const [declinedSum, manualQueueSize, fraudCount, approvedCount] =
      await Promise.all([
        client.transaction.aggregate({
          where: { status: Status.DECLINED },
          _sum: { amount: true },
        }),
        client.transaction.count({ where: { status: Status.REVIEW } }),
        client.transaction.count({
          where: { analyst_action: AnalystAction.CONFIRMED_FRAUD },
        }),
        client.transaction.count({
          where: { analyst_action: AnalystAction.FORCE_APPROVED },
        }),
      ]);

    const analystDecisionCount = fraudCount + approvedCount;
    const fraudRateAmongReviewDecisionsPct =
      analystDecisionCount === 0
        ? 0
        : (100 * fraudCount) / analystDecisionCount;

    return {
      chargebackRiskAvoided: Number(declinedSum._sum.amount ?? 0),
      manualQueueSize,
      fraudRateAmongReviewDecisionsPct,
      analystDecisionCount,
    };
  }
}

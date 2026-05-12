import axios, { AxiosError } from "axios";
import { z } from "zod";
import { env } from "../config/env.js";

export type AgentStatus = "PENDING" | "APPROVED" | "DECLINED" | "REVIEW";

const AgentBrainResponseSchema = z.object({
  risk_score: z.number(),
  action: z.enum(["approve", "review", "decline"]).optional(),
  reasons: z.array(z.string()).optional().default([]),
  analysis: z.string().optional().default(""),
  workflow_status: z.enum(["completed", "awaiting_manual_review"]).optional(),
  checkpoint_thread_id: z.string().optional(),
  /** Legacy/alternate naming if callers ever normalize here */
  status: z.enum(["APPROVED", "REVIEW", "DECLINED", "PENDING"]).optional(),
});

export type ScoreRequest = {
  user_id: string;
  transaction_id: string;
  email: string;
  ip_address: string;
  amount: number;
  currency: string;
  billing_country: string;
  shipping_country: string;
  bin_number: string;
  email_velocity: number;
  ip_velocity: number;
};

export type ScoreResult = {
  risk_score: number;
  status: AgentStatus;
  reasons: string[];
  analysis: string;
  workflow_status?: "completed" | "awaiting_manual_review";
  checkpoint_thread_id?: string;
};

const ACTION_TO_STATUS: Record<
  "approve" | "review" | "decline",
  AgentStatus
> = {
  approve: "APPROVED",
  review: "REVIEW",
  decline: "DECLINED",
};

const FALLBACK_RESPONSE: ScoreResult = {
  risk_score: 0,
  status: "REVIEW",
  reasons: [],
  analysis: "",
};

const AGENT_TIMEOUT_MS = 5_000;

const agentClient = axios.create({
  baseURL: env.AGENT_BRAIN_URL,
  timeout: AGENT_TIMEOUT_MS,
  headers: { "Content-Type": "application/json" },
});

function deriveStatus(parsed: z.infer<typeof AgentBrainResponseSchema>): AgentStatus {
  if (parsed.workflow_status === "awaiting_manual_review") {
    return "REVIEW";
  }
  if (parsed.action) {
    return ACTION_TO_STATUS[parsed.action];
  }
  if (parsed.status) {
    return parsed.status === "PENDING" ? "REVIEW" : parsed.status;
  }
  return "REVIEW";
}

/**
 * Calls the Python Agent Brain to score a transaction.
 * Accepts `{ action, reasons, analysis }` from the Agent; maps `action` to DB `status`.
 */
export async function scoreTransaction(
  payload: ScoreRequest,
): Promise<ScoreResult> {
  try {
    const { data } = await agentClient.post<unknown>("/score", payload);
    const parsedBody = AgentBrainResponseSchema.safeParse(data);
    if (!parsedBody.success) {
      console.warn(
        "[agentBrain] Unexpected response shape:",
        parsedBody.error.flatten(),
      );
      return {
        risk_score:
          typeof (data as { risk_score?: number })?.risk_score === "number"
            ? (data as { risk_score: number }).risk_score
            : 0,
        status: "REVIEW",
        reasons: [],
        analysis: "",
      };
    }
    const parsed = parsedBody.data;
    return {
      risk_score: parsed.risk_score,
      status: deriveStatus(parsed),
      reasons: parsed.reasons,
      analysis: parsed.analysis,
      workflow_status: parsed.workflow_status,
      checkpoint_thread_id: parsed.checkpoint_thread_id,
    };
  } catch (err) {
    const axiosErr = err as AxiosError;
    const reason = axiosErr.code ?? axiosErr.message ?? "unknown";
    console.warn(
      `[agentBrain] Agent unavailable (${reason}). Defaulting to REVIEW.`,
    );
    return FALLBACK_RESPONSE;
  }
}

/**
 * Completes a paused LangGraph run after an analyst decision (mirrors POST /score/resume on the agent).
 */
export async function resumeManualReview(payload: {
  checkpoint_thread_id: string;
  decision: "approve" | "decline";
  notes?: string;
}): Promise<void> {
  await agentClient.post("/score/resume", {
    checkpoint_thread_id: payload.checkpoint_thread_id,
    decision: payload.decision,
    notes: payload.notes,
  });
}

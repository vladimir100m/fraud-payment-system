import type { DashboardStats, TransactionDTO } from "@/types/transaction";

import { getApiBaseUrl } from "./api-base";

export type TransactionsSortField = "risk_score" | "amount" | "timestamp";
export type SortDirection = "asc" | "desc";

export async function fetchTransactions(options: {
  sortBy?: TransactionsSortField;
  sortOrder?: SortDirection;
  limit?: number;
}): Promise<TransactionDTO[]> {
  const base = getApiBaseUrl();
  const params = new URLSearchParams({
    sortBy: options.sortBy ?? "risk_score",
    sortOrder: options.sortOrder ?? "desc",
    limit: String(options.limit ?? 250),
  });

  const res = await fetch(`${base}/api/v1/transactions?${params}`, {
    method: "GET",
    credentials: "omit",
    cache: "no-store",
  });

  if (!res.ok) {
    throw new Error(`Failed to load transactions (${res.status})`);
  }

  const json = (await res.json()) as { data?: TransactionDTO[] };
  return json.data ?? [];
}

export async function fetchDashboardStats(): Promise<DashboardStats> {
  const base = getApiBaseUrl();

  const res = await fetch(`${base}/api/v1/transactions/stats`, {
    method: "GET",
    credentials: "omit",
    cache: "no-store",
  });

  if (!res.ok) {
    throw new Error(`Failed to load dashboard stats (${res.status})`);
  }

  const json = (await res.json()) as { data?: DashboardStats };
  if (!json.data) {
    throw new Error("Stats payload malformed");
  }
  return json.data;
}

export async function patchTransactionDecision(input: {
  id: string;
  decision: "force_approve" | "confirm_fraud";
}): Promise<TransactionDTO> {
  const base = getApiBaseUrl();

  const res = await fetch(
    `${base}/api/v1/transactions/${input.id}/decide`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ decision: input.decision }),
    },
  );

  if (!res.ok) {
    const message = await res.text();
    throw new Error(message || `Decision failed (${res.status})`);
  }

  const json = (await res.json()) as { data?: TransactionDTO };
  if (!json.data) {
    throw new Error("Decision payload malformed");
  }

  return json.data;
}

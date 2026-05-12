export type TransactionStatus =
  | "PENDING"
  | "APPROVED"
  | "DECLINED"
  | "REVIEW";

export type AnalystAction = "FORCE_APPROVED" | "CONFIRMED_FRAUD";

export interface TransactionDTO {
  id: string;
  amount: number;
  currency: string;
  email: string;
  ip_address: string;
  billing_country: string;
  shipping_country: string;
  bin_number: string;
  status: TransactionStatus;
  risk_score: number;
  reasons: string[];
  analysis: string;
  analyst_action: AnalystAction | null;
  timestamp: string;
}

export interface DashboardStats {
  chargebackRiskAvoided: number;
  manualQueueSize: number;
  fraudRateAmongReviewDecisionsPct: number;
  analystDecisionCount: number;
}

export type UiFilterTab = "all" | "review" | "high_risk" | "resolved";

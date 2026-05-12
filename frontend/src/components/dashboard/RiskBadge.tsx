import type { ReactElement } from "react";

import { Badge } from "@/components/ui/badge";

export function bandForRiskScore(score: number): "success" | "warn" | "danger" {
  if (score <= 30) {
    return "success";
  }
  if (score <= 70) {
    return "warn";
  }
  return "danger";
}

export function bandLabel(score: number): string {
  if (score <= 30) return "Approve (0–30)";
  if (score <= 70) return "Review (31–70)";
  return "Decline (71–100)";
}

export function RiskBadge({ score }: { score: number }): ReactElement {
  const variant = bandForRiskScore(score);

  return (
    <Badge variant={variant} className="gap-2">
      <span className="font-mono text-[13px]">{score}</span>
      <span className="text-[11px] opacity-95">{bandLabel(score)}</span>
    </Badge>
  );
}

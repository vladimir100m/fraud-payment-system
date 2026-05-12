"use client";

import type { ReactElement } from "react";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  TriangleAlert,
  Mail,
  MapPin,
  CreditCard,
  Clock3,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
} from "@/components/ui/sheet";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { RiskBadge } from "@/components/dashboard/RiskBadge";
import type { TransactionDTO } from "@/types/transaction";

interface TransactionInspectorProps {
  transaction: TransactionDTO | null;
  open: boolean;
  deciding: boolean;
  onClose: () => void;
  onDecision: (decision: "force_approve" | "confirm_fraud") => void;
}

const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

function summariseSignals(txn: TransactionDTO): string {
  if (!txn.reasons.length) {
    return "No surfaced signals · awaiting enrichment";
  }
  return txn.reasons.slice(0, 5).join(" · ");
}

function formatScoreHeadline(txn: TransactionDTO): string {
  const summary = summariseSignals(txn);
  return `${txn.risk_score} (${summary})`;
}

export function TransactionInspector({
  transaction,
  open,
  deciding,
  onClose,
  onDecision,
}: TransactionInspectorProps): ReactElement {
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        aria-describedby={
          transaction ? `${transaction.id}-analysis-copy` : undefined
        }
        className="border-white/10"
      >
        {!transaction ? null : (
          <>
            <DialogPrimitive.Title className="sr-only">
              Transaction review for {transaction.email}
            </DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">
              Agent narrative expands in the inspector body for auditors.
            </DialogPrimitive.Description>
            <div className="flex items-start justify-between gap-3 border-b border-white/12 px-5 py-5">
              <div>
                <p className="text-[11px] font-semibold tracking-[0.3em] text-white/52 uppercase">
                  Signal narrative
                </p>
                <p className="mt-3 font-mono text-sm text-teal-200/90">
                  {transaction.email}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close drawer"
                onClick={() => onClose()}
                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/10 text-white hover:bg-white/10"
              >
                <X className="size-5" aria-hidden />
              </button>
            </div>

            <ScrollArea className="flex-1 px-4 py-6">
              <div className="space-y-5 px-3 pb-8">
                <div className="flex flex-wrap items-center gap-3">
                  <RiskBadge score={transaction.risk_score} />
                  <p className="text-sm text-white/80">
                    <span className="font-semibold text-white">
                      Score: {formatScoreHeadline(transaction)}
                    </span>
                  </p>
                </div>

                <Separator className="bg-white/15" />

                <div className="grid gap-3 text-[13px] text-white/80">
                  <p className="flex items-start gap-2">
                    <Mail className="mt-1 size-4 text-teal-200" aria-hidden />
                    <span>
                      Velocity-sensitive email funnel · {transaction.currency}{" "}
                      capture
                    </span>
                  </p>
                  <p className="flex items-start gap-2">
                    <MapPin className="mt-1 size-4 text-purple-300" aria-hidden />
                    <span>
                      Billing {transaction.billing_country} → shipping{" "}
                      {transaction.shipping_country}
                    </span>
                  </p>
                  <p className="flex items-start gap-2">
                    <CreditCard className="mt-1 size-4 text-amber-300" aria-hidden />
                    <span>
                      PAN/BIN fingerprint{" "}
                      <span className="font-mono text-white">
                        {transaction.bin_number}
                      </span>
                    </span>
                  </p>
                  <p className="flex items-start gap-2">
                    <Clock3 className="mt-1 size-4 text-sky-200" aria-hidden />
                    <span>
                      Authorized {new Date(transaction.timestamp).toLocaleString()}
                    </span>
                  </p>
                </div>

                <div>
                  <p className="text-[11px] font-semibold tracking-[0.3em] text-white/54 uppercase">
                    Fired Signals
                  </p>
                  <ul className="mt-4 space-y-3">
                    {(transaction.reasons.length
                      ? transaction.reasons
                      : ["Gemini awaiting structured reasons"]
                    ).map((signal) => (
                      <li
                        key={signal}
                        className="flex items-start gap-3 rounded-xl border border-amber-500/18 bg-gradient-to-br from-amber-500/10 via-transparent to-rose-500/18 px-3 py-2 text-[13px] text-amber-50"
                      >
                        <TriangleAlert className="mt-0.5 size-5 shrink-0 text-amber-300" aria-hidden />
                        <span>{signal}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div id={`${transaction.id}-analysis-copy`} className="space-y-2">
                  <p className="text-[11px] font-semibold tracking-[0.3em] text-white/54 uppercase">
                    Agent narrative
                  </p>
                  <p className="rounded-2xl border border-white/10 bg-black/38 p-4 text-[13px] leading-relaxed text-white/76">
                    {transaction.analysis.trim().length === 0
                      ? "The Python fusion agent has not streamed an analysis snippet for this ingestion yet."
                      : transaction.analysis}
                  </p>
                </div>

                <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-xs text-white/70">
                  <span className="font-semibold text-white">Shortcuts · </span>
                  <kbd className="rounded border border-white/20 px-1.5 py-0.5 font-mono text-[11px]">
                    A
                  </kbd>{" "}
                  Force approve ·{" "}
                  <kbd className="rounded border border-white/20 px-1.5 py-0.5 font-mono text-[11px]">
                    D
                  </kbd>{" "}
                  Confirm fraud ·{" "}
                  <kbd className="rounded border border-white/20 px-1.5 py-0.5 font-mono text-[11px]">
                    Esc
                  </kbd>{" "}
                  closes
                </div>
              </div>
            </ScrollArea>

            <div className="border-t border-white/14 bg-black/52 px-5 py-4">
              <p className="text-[13px] text-white">
                Authorized amount ·{" "}
                <span className="font-mono font-semibold text-teal-200">
                  {money.format(transaction.amount)} {transaction.currency}
                </span>
              </p>
              <div className="mt-4 flex flex-wrap gap-3">
                <Button
                  size="lg"
                  variant="default"
                  className="flex-1 min-w-[160px]"
                  disabled={transaction.status !== "REVIEW" || deciding}
                  onClick={() => onDecision("force_approve")}
                  type="button"
                >
                  Force Approve
                </Button>
                <Button
                  size="lg"
                  variant="destructive"
                  className="flex-1 min-w-[160px]"
                  disabled={transaction.status !== "REVIEW" || deciding}
                  onClick={() => onDecision("confirm_fraud")}
                  type="button"
                >
                  Confirm Fraud
                </Button>
              </div>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

"use client";

import type { ReactElement } from "react";
import { useMemo } from "react";
import {
  Area,
  AreaChart,
  ResponsiveContainer,
  Tooltip,
  PieChart,
  Pie,
  Cell,
} from "recharts";

import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { DashboardStats } from "@/types/transaction";

const FORMAT_MONEY = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

const teal = "#1ef0c9";
const purple = "#8b5cff";
const graphite = "#1c2433";

const IDLE_SPARKLINE = [
  { label: "L1", value: 25 },
  { label: "L2", value: 40 },
  { label: "L3", value: 62 },
  { label: "L4", value: 54 },
  { label: "L5", value: 71 },
];

interface StatsBarProps {
  loading: boolean;
  stats?: DashboardStats;
}

export function StatsBar({
  loading,
  stats,
}: StatsBarProps): ReactElement {
  const fraudSplit = useMemo(() => {
    if (!stats || stats.analystDecisionCount === 0) {
      return null;
    }
    const confirmed = stats.fraudRateAmongReviewDecisionsPct;
    return [
      { name: "Confirmed fraud", value: confirmed },
      { name: "Force approved", value: Math.max(0, 100 - confirmed) },
    ];
  }, [stats]);

  return (
    <div className="grid gap-4 md:grid-cols-4">
      <Card className="border-white/10 bg-gradient-to-br from-white/[0.08] to-black/55 p-5 md:col-span-1">
        <p className="text-[11px] font-semibold tracking-[0.22em] text-white/52 uppercase">
          Chargeback runway
        </p>
        <p className="mt-3 font-mono text-3xl text-white">
          {loading || !stats ? (
            <Skeleton className="h-9 w-32" />
          ) : (
            FORMAT_MONEY.format(stats.chargebackRiskAvoided ?? 0)
          )}
        </p>
        <p className="mt-3 text-[13px] text-white/60">
          Auto-declined transaction value diverted before capture.
        </p>
      </Card>

      <Card className="border-white/10 bg-gradient-to-br from-[rgba(46,239,218,0.15)] via-black/50 to-purple-950/40 p-5">
        <p className="text-[11px] font-semibold tracking-[0.22em] text-white/62 uppercase">
          Manual queue size
        </p>
        <p className="mt-4 font-semibold text-4xl tracking-tighter text-[#eafdfa] drop-shadow-[0_0_25px_rgba(53,239,217,0.35)]">
          {loading ? <Skeleton className="h-11 w-20" /> : stats?.manualQueueSize}
        </p>
        <p className="mt-4 text-[13px] text-white/70">
          Live REVIEW items requiring human adjudication.
        </p>
      </Card>

      <Card className="border-white/10 bg-white/[0.02] p-5 md:col-span-2">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="min-w-[210px]">
            <p className="text-[11px] font-semibold tracking-[0.22em] text-white/62 uppercase">
              Accuracy pulse
            </p>
            <p className="mt-4 text-[32px] font-semibold tracking-tight text-white">
              {loading || !stats ? (
                <Skeleton className="h-9 w-24" />
              ) : stats.analystDecisionCount === 0 ? (
                "--"
              ) : (
                `${stats.fraudRateAmongReviewDecisionsPct.toFixed(1)} %`
              )}
            </p>
            <p className="mt-4 max-w-xl text-[13px] text-white/70">
              {stats?.analystDecisionCount
                ? "% of investigator outcomes that reaffirmed escalation as fraud versus forced approvals."
                : "Warm the graph by clearing your first reviewer queue touches."}
            </p>
          </div>

          <div className="h-36 w-44 shrink-0">
            {loading ? (
              <Skeleton className="h-full w-full rounded-3xl" />
            ) : !stats?.analystDecisionCount ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={IDLE_SPARKLINE}>
                  <defs>
                    <linearGradient id="auroraPulse" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stopColor={teal} stopOpacity={0.95} />
                      <stop offset="100%" stopColor={purple} stopOpacity={0.38} />
                    </linearGradient>
                  </defs>
                  <Tooltip
                    contentStyle={{
                      background: "#040910",
                      borderRadius: "12px",
                      borderColor: graphite,
                      color: "#e4fdfa",
                      fontSize: 12,
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="value"
                    stroke={teal}
                    strokeWidth={2}
                    fill="url(#auroraPulse)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Tooltip
                    formatter={(value) =>
                      `${Number(value ?? 0).toFixed(1)}%`
                    }
                    contentStyle={{
                      background: "#040910",
                      borderRadius: "12px",
                      borderColor: graphite,
                      color: "#e4fdfa",
                      fontSize: 12,
                    }}
                  />
                  <Pie
                    data={fraudSplit ?? []}
                    dataKey="value"
                    nameKey="name"
                    stroke="none"
                    innerRadius={48}
                    outerRadius={72}
                  >
                    <Cell fill={purple} />
                    <Cell fill={teal} />
                  </Pie>
                </PieChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </Card>
    </div>
  );
}

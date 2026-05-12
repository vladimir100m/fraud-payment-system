"use client";

import type { ReactElement } from "react";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
} from "@tanstack/react-table";
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Orbit,
  ShieldCheck,
  Siren,
} from "lucide-react";

import { RiskBadge } from "@/components/dashboard/RiskBadge";
import { StatsBar } from "@/components/dashboard/StatsBar";
import { TransactionInspector } from "@/components/dashboard/TransactionInspector";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useInboundRowFlash } from "@/hooks/useInboundRowFlash";
import { useTransactionRealtime } from "@/hooks/useTransactionRealtime";
import {
  fetchDashboardStats,
  fetchTransactions,
  patchTransactionDecision,
  type TransactionsSortField,
  type SortDirection,
} from "@/lib/transactions-api";
import type { TransactionDTO, UiFilterTab } from "@/types/transaction";

const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

function summarizeSignals(txn: TransactionDTO): string {
  return txn.reasons.length
    ? txn.reasons.slice(0, 3).join(" + ")
    : "No surfaced signals yet";
}

function headlineScore(txn: TransactionDTO): string {
  return `${txn.risk_score} (${summarizeSignals(txn)})`;
}

function applyTabFilter(rows: TransactionDTO[], tab: UiFilterTab): TransactionDTO[] {
  switch (tab) {
    case "review":
      return rows.filter((r) => r.status === "REVIEW");
    case "high_risk":
      return rows.filter((r) => r.risk_score >= 71);
    case "resolved":
      return rows.filter((r) => r.status === "APPROVED" || r.status === "DECLINED");
    default:
      return rows;
  }
}

function statusStyle(status: TransactionDTO["status"]): string {
  switch (status) {
    case "APPROVED":
      return "text-emerald-200";
    case "DECLINED":
      return "text-rose-300";
    case "REVIEW":
      return "text-amber-200";
    default:
      return "text-white/70";
  }
}

export function ZephyrCommandCenter(): ReactElement {
  const queryClient = useQueryClient();
  useTransactionRealtime();

  const [tab, setTab] = useState<UiFilterTab>("all");
  const [sortBy, setSortBy] = useState<TransactionsSortField>("risk_score");
  const [sortOrder, setSortOrder] = useState<SortDirection>("desc");

  const [selected, setSelected] = useState<TransactionDTO | null>(null);

  const transactionsQuery = useQuery({
    queryKey: ["transactions", sortBy, sortOrder],
    queryFn: () => fetchTransactions({ sortBy, sortOrder, limit: 400 }),
  });

  const statsQuery = useQuery({
    queryKey: ["transactions-stats"],
    queryFn: fetchDashboardStats,
  });

  const rows = transactionsQuery.data;
  const filtered = useMemo(
    () =>
      rows ? applyTabFilter(rows, tab) : ([] as TransactionDTO[]),
    [rows, tab],
  );

  const { isFlashing } = useInboundRowFlash(rows);

  const decideMutation = useMutation({
    mutationFn: patchTransactionDecision,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["transactions"] });
      void queryClient.invalidateQueries({ queryKey: ["transactions-stats"] });
      setSelected(null);
    },
  });

  const openInspector = useCallback((txn: TransactionDTO) => {
    setSelected(txn);
  }, []);

  const closeInspector = useCallback(() => {
    setSelected(null);
  }, []);

  useEffect(() => {
    const handleShortcuts = (e: KeyboardEvent) => {
      if (!selected || selected.status !== "REVIEW") {
        return;
      }
      const target = document.activeElement;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.getAttribute?.("contenteditable"))
      ) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key === "a") {
        e.preventDefault();
        decideMutation.mutate({
          id: selected.id,
          decision: "force_approve",
        });
      }
      if (key === "d") {
        e.preventDefault();
        decideMutation.mutate({
          id: selected.id,
          decision: "confirm_fraud",
        });
      }
    };

    window.addEventListener("keydown", handleShortcuts);
    return (): void => window.removeEventListener("keydown", handleShortcuts);
  }, [decideMutation, selected]);

  const columns = useMemo<ColumnDef<TransactionDTO>[]>(
    () => [
      {
        accessorKey: "timestamp",
        header: "Captured",
        cell: ({ row }) => (
          <span className="font-mono text-[12px] text-white/80">
            {new Date(row.original.timestamp).toLocaleString()}
          </span>
        ),
      },
      {
        accessorKey: "amount",
        header: "Exposure",
        cell: ({ row }) => (
          <div className="font-mono text-sm text-teal-100">
            {money.format(row.original.amount)}{" "}
            <span className="text-white/60">{row.original.currency}</span>
          </div>
        ),
      },
      {
        id: "identity",
        header: "Buyer",
        cell: ({ row }) => (
          <div className="max-w-[220px] truncate text-sm font-medium text-white/90">
            {row.original.email}
          </div>
        ),
      },
      {
        id: "risk",
        header: "Signals",
        cell: ({ row }) => (
          <div className="space-y-1">
            <RiskBadge score={row.original.risk_score} />
            <p className="text-[11px] text-white/60">
              {headlineScore(row.original)}
            </p>
          </div>
        ),
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => (
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-semibold tracking-[0.2em] uppercase ${statusStyle(row.original.status)}`}
          >
            {row.original.status}
          </span>
        ),
      },
    ],
    [],
  );

  /* TanStack deliberately opts its host context out of React Compiler memo rules. */
  /* eslint-disable-next-line */
  const table = useReactTable({
    data: filtered,
    columns,
    getCoreRowModel: getCoreRowModel(),
  });

  const toggleSort = (field: Exclude<TransactionsSortField, "timestamp">) => {
    if (sortBy === field) {
      setSortOrder((prev) => (prev === "desc" ? "asc" : "desc"));
      return;
    }
    setSortBy(field);
    setSortOrder("desc");
  };

  const inspectorOpen = Boolean(selected);

  const sortControl = (
    field: Exclude<TransactionsSortField, "timestamp">,
    label: string,
  ) => (
    <button
      type="button"
      onClick={() => toggleSort(field)}
      className={`inline-flex items-center gap-1 rounded-full border px-4 py-1.5 text-xs font-semibold tracking-wide transition-colors ${
        sortBy === field
          ? "border-teal-300/55 bg-teal-500/15 text-teal-100"
          : "border-white/10 bg-transparent text-white/70 hover:bg-white/5"
      }`}
      aria-label={`Toggle sort ${label}`}
    >
      {label}{" "}
      {sortBy === field && sortOrder === "desc" ? (
        <ArrowDownWideNarrow className="size-3.5" aria-hidden />
      ) : sortBy === field ? (
        <ArrowUpNarrowWide className="size-3.5" aria-hidden />
      ) : null}
    </button>
  );

  return (
    <div className="relative isolate flex flex-1 flex-col gap-7 px-4 py-10 sm:px-8 lg:px-12 xl:mx-auto xl:max-w-[1400px]">
      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-3 text-[13px] text-white/60">
          <span className="inline-flex items-center gap-2 rounded-full border border-white/10 px-4 py-1 text-teal-200/85">
            <Orbit aria-hidden className="size-4" />
            Yuno-esque orchestration skin
          </span>
          <span className="inline-flex gap-3 text-teal-200/70">
            <ShieldCheck aria-hidden className="size-4 text-emerald-300" />
            Real-time ingestion via SSE
          </span>
        </div>
        <div>
          <h1 className="text-4xl font-semibold tracking-tight text-white">
            ZephyrTravel Fraud Command Center
          </h1>
          <p className="mt-4 max-w-3xl text-sm text-white/70">
            High-velocity investigative cockpit built for overwhelmed two-person pods.
            Scores hydrate straight from Fastify as soon as the Python brain finishes –
            SSE invalidates caches so reviewers never mash refresh mid-storm.
          </p>
        </div>
      </header>

      <StatsBar loading={statsQuery.isLoading} stats={statsQuery.data} />

      <Tabs value={tab} onValueChange={(value) => setTab(value as UiFilterTab)}>
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <TabsList className="flex-wrap">
            <TabsTrigger value="all">All Ledger</TabsTrigger>
            <TabsTrigger value="review" className="gap-2">
              <Siren aria-hidden className="size-4 text-amber-400" />
              Pending Review
            </TabsTrigger>
            <TabsTrigger value="high_risk">High Risk</TabsTrigger>
            <TabsTrigger value="resolved">Resolved</TabsTrigger>
          </TabsList>

          <div className="flex flex-wrap gap-3">
            <span className="text-[11px] font-semibold tracking-[0.18em] text-white/52 uppercase">
              Sort (API)
            </span>
            {sortControl("risk_score", "Risk score")}
            {sortControl("amount", "Amount")}
          </div>
        </div>
      </Tabs>

      <div className="mt-8 space-y-4">
          <div className="overflow-hidden rounded-xl border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] backdrop-blur">
            <div className="max-h-[70vh] overflow-auto">
              {transactionsQuery.isLoading ? (
                <div className="space-y-2 p-4">
                  {Array.from({ length: 8 }).map((_, idx) => (
                    <Skeleton
                      key={`tx-skel-${sortBy}-${sortOrder}-${idx}`}
                      className="h-12 rounded-lg bg-white/7"
                    />
                  ))}
                </div>
              ) : transactionsQuery.error ? (
                <p className="max-w-xl p-6 text-sm leading-relaxed text-rose-200">
                  {transactionsQuery.error instanceof Error
                    ? transactionsQuery.error.message
                    : "Unable to load transactions."}{" "}
                  With the default proxy, requests go through{" "}
                  <span className="font-mono text-rose-100">/api-gateway</span>; ensure Fastify is
                  up and reachable from Next (Compose:{" "}
                  <span className="font-mono">BACKEND_INTERNAL_URL</span> baked at frontend build).
                  Only set{" "}
                  <span className="font-mono">NEXT_PUBLIC_API_BASE_URL</span> to an absolute browser
                  URL (matching <span className="font-mono">API_PORT</span>). Never use Docker
                  service hostnames such as{" "}
                  <span className="font-mono">http://backend:3000</span> inside public env —
                  browsers resolve them as DNS failures (“Failed to fetch”).
                </p>
              ) : (
                <table className="min-w-[960px] w-full caption-bottom border-collapse">
                  <thead className="sticky top-0 z-10 bg-white/5 backdrop-blur">
                    {table.getHeaderGroups().map((headerGroup) => (
                      <tr key={headerGroup.id} className="text-[11px] tracking-[0.18em] text-white/54 uppercase border-b border-white/10">
                        {headerGroup.headers.map((header) => (
                          <th
                            key={header.id}
                            className="px-4 py-3 text-left font-semibold bg-gradient-to-br from-transparent to-white/[0.02]"
                          >
                            {flexRender(header.column.columnDef.header, header.getContext())}
                          </th>
                        ))}
                      </tr>
                    ))}
                  </thead>
                  <tbody>
                    {table.getRowModel().rows.map((row) => (
                      <tr
                        key={row.original.id}
                        className={`border-b border-white/5 hover:bg-white/5 cursor-pointer transition-colors duration-150 ${
                          selected?.id === row.original.id
                            ? "bg-white/[0.08]"
                            : ""
                        } ${isFlashing(row.original.id) ? "txn-flash-row" : ""}`}
                        onClick={() => openInspector(row.original)}
                      >
                        {row.getVisibleCells().map((cell) => (
                          <td
                            key={cell.id}
                            className="align-top px-4 py-3 text-sm text-white/85 first:rounded-l-lg last:rounded-r-lg"
                          >
                            {flexRender(cell.column.columnDef.cell, cell.getContext())}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {!transactionsQuery.isLoading &&
                filtered.length === 0 &&
                !transactionsQuery.error && (
                  <p className="p-10 text-center text-sm text-white/60">
                    No transactions match this filter yet.
                  </p>
              )}
            </div>
          </div>
          <footer className="mt-6 flex flex-col gap-2 text-[12px] text-white/62 sm:flex-row sm:items-center sm:justify-between">
            <span>
              Keyboard assist inside an open reviewer drawer —
              force approve with{" "}
              <kbd className="rounded-md border border-white/20 px-1.5 py-0.5 font-mono text-[11px]">
                A
              </kbd>{" "}
              and confirm fraud with{" "}
              <kbd className="rounded-md border border-white/20 px-1.5 py-0.5 font-mono text-[11px]">
                D
              </kbd>.
            </span>
            <span>
              Showing <span className="font-semibold text-white">{filtered.length}</span>{" "}
              / {rows?.length ?? 0} streamed rows ({tab})
            </span>
          </footer>
      </div>

      <TransactionInspector
        deciding={decideMutation.isPending}
        open={inspectorOpen}
        transaction={selected}
        onClose={closeInspector}
        onDecision={(decision) => {
          if (!selected) {
            return;
          }
          decideMutation.mutate({ id: selected.id, decision });
        }}
      />
    </div>
  );
}

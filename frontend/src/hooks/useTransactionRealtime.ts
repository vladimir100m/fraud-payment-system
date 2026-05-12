"use client";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { getApiBaseUrl } from "@/lib/api-base";

type TransactionEventPayload =
  | { type: "created"; id: string }
  | { type: "updated"; id: string };

/** SSE subscription that invalidates active queries whenever the ledger changes. */
export function useTransactionRealtime(): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    let stopped = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let backoff = 1700;

    let source: EventSource | undefined;

    const connect = (): void => {
      if (stopped) {
        return;
      }

      const base = getApiBaseUrl();
      source = new EventSource(`${base}/api/v1/transactions/stream`);

      source.addEventListener(
        "transaction",
        (event: MessageEvent<string>) => {
          try {
            const payload = JSON.parse(event.data) as TransactionEventPayload;
            if (
              typeof payload?.type !== "string" ||
              typeof payload?.id !== "string"
            ) {
              return;
            }

            queryClient.invalidateQueries({ queryKey: ["transactions"] });
            queryClient.invalidateQueries({ queryKey: ["transactions-stats"] });
          } catch {
            /* ignore */
          }
        },
      );

      source.onopen = () => {
        backoff = 1700;
      };

      source.onerror = () => {
        source?.close();
        if (!stopped) {
          reconnectTimer = setTimeout(() => {
            backoff = Math.min(backoff * 1.65, 20_000);
            connect();
          }, backoff);
        }
      };
    };

    connect();

    return (): void => {
      stopped = true;
      clearTimeout(reconnectTimer);
      source?.close();
    };
  }, [queryClient]);
}

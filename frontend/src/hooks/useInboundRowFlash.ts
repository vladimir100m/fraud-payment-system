import { useEffect, useMemo, useRef, useState } from "react";

import type { TransactionDTO } from "@/types/transaction";

/** Lightweight highlight map for SSE-driven inserts without rewiring virtualization. */
export function useInboundRowFlash(rows: TransactionDTO[] | undefined): {
  isFlashing(id: string): boolean;
} {
  const tracked = useRef(new Set<string>());
  const firstHydrationRef = useRef(false);
  const [flashingIds, setFlashingIds] = useState<string[]>([]);

  const dedupFlash = useMemo(() => new Set(flashingIds), [flashingIds]);

  useEffect(() => {
    if (!rows) {
      return;
    }

    if (!firstHydrationRef.current) {
      tracked.current = new Set(rows.map((item) => item.id));
      firstHydrationRef.current = true;
      return;
    }

    const newIds = rows
      .map((item) => item.id)
      .filter((id) => !tracked.current.has(id));

    if (!newIds.length) {
      return;
    }

    newIds.forEach((id) => tracked.current.add(id));
    setFlashingIds((prev) => Array.from(new Set([...prev, ...newIds])));

    window.setTimeout(() => {
      setFlashingIds((prev) =>
        prev.filter((id) => !newIds.includes(id)),
      );
    }, 980);
  }, [rows]);

  return {
    isFlashing: (id: string) => dedupFlash.has(id),
  };
}

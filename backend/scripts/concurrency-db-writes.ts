/**
 * Concurrent INSERT pressure against `Transaction` via Prisma (PostgreSQL).
 * Does not hit HTTP or the agent — pure DB write throughput / locking behaviour.
 *
 * Env:
 *   DATABASE_URL  (required) — same as backend
 *   CONCURRENCY   max parallel creates (default 25)
 *   TOTAL         rows to insert (default 200)
 */

import { performance } from "node:perf_hooks";
import { PrismaClient, Status } from "@prisma/client";

const CONCURRENCY = Math.max(
  1,
  Number.parseInt(process.env.CONCURRENCY ?? "25", 10),
);
const TOTAL = Math.max(
  1,
  Number.parseInt(process.env.TOTAL ?? process.env.REQUESTS ?? "200", 10),
);

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required (e.g. postgresql://user:pass@127.0.0.1:5432/fraud_db)");
  process.exit(1);
}

const prisma = new PrismaClient();
const RUN_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const STATUSES_ROTATION: Status[] = [
  "APPROVED",
  "REVIEW",
  "DECLINED",
  "PENDING",
];

function pickIpSegment(index: number): string {
  return `198.51.100.${(index % 250) + 1}`;
}

function percentile(sorted: number[], p: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  return sorted[Math.floor((p / 100) * (n - 1))];
}

async function oneInsert(index: number): Promise<{
  ok: boolean;
  ms: number;
  err?: string;
}> {
  const t0 = performance.now();
  const amount = parseFloat((50 + (index % 7900) * 0.17).toFixed(2));
  try {
    await prisma.transaction.create({
      data: {
        amount,
        currency: "USD",
        email: `dbload.${RUN_ID}.${index}@concurrency.test`,
        ip_address: pickIpSegment(index),
        billing_country: "AE",
        shipping_country: "US",
        bin_number: "424242",
        status: STATUSES_ROTATION[index % STATUSES_ROTATION.length],
        risk_score: 20 + (index % 71),
        reasons: [],
        analysis: "",
        timestamp: new Date(),
      },
    });
    return { ok: true, ms: performance.now() - t0 };
  } catch (err) {
    return {
      ok: false,
      ms: performance.now() - t0,
      err: err instanceof Error ? err.message : String(err),
    };
  }
}

async function main(): Promise<void> {
  console.log("");
  console.log("════════════════ DB write concurrency (Prisma) ═══════════");
  console.log(`  TOTAL         ${TOTAL}`);
  console.log(`  CONCURRENCY   ${CONCURRENCY}`);
  console.log(`  row prefix    dbload.${RUN_ID}.*@concurrency.test`);
  console.log("═══════════════════════════════════════════════════════════\n");

  const results: { ok: boolean; ms: number; err?: string }[] = [];
  let next = 0;
  let finished = 0;

  const tick = () => {
    process.stdout.write(`\r  progress: ${finished}/${TOTAL} inserts   `);
  };

  const interval = setInterval(tick, 2000);
  tick();

  const worker = async () => {
    while (true) {
      const i = next;
      next += 1;
      if (i >= TOTAL) break;
      results[i] = await oneInsert(i);
      finished += 1;
      if (finished === 1 || finished === TOTAL || finished % 20 === 0) tick();
    }
  };

  const wall0 = performance.now();
  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  clearInterval(interval);
  process.stdout.write("\n");

  const wallMs = performance.now() - wall0;
  const latencies = results.map((r) => r.ms).sort((a, b) => a - b);
  const ok = results.filter((r) => r.ok).length;
  const failed = TOTAL - ok;

  console.log("");
  console.log("════════════════ Done ════════════════════════════════════");
  console.log(`  wall-clock     ${(wallMs / 1000).toFixed(2)} s`);
  console.log(
    `  throughput     ${((TOTAL / wallMs) * 1000).toFixed(1)} inserts/s`,
  );
  console.log(`  succeeded      ${ok}`);
  console.log(`  failed         ${failed}`);
  console.log(`  latency avg    ${(latencies.reduce((a, b) => a + b, 0) / TOTAL).toFixed(2)} ms`);
  console.log(`  latency p50    ${percentile(latencies, 50).toFixed(2)} ms`);
  console.log(`  latency p95    ${percentile(latencies, 95).toFixed(2)} ms`);
  console.log(`  latency max    ${latencies[latencies.length - 1]?.toFixed(2) ?? "—"} ms`);
  if (failed > 0) {
    const bad = results.find((r) => !r.ok);
    console.log("\n  Sample error:", bad?.err);
    process.exitCode = 1;
  }
  console.log("═══════════════════════════════════════════════════════════\n");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

#!/usr/bin/env node
/**
 * Concurrent HTTP load against ZephyrTravel services.
 *
 * Modes:
 *   transactions — POST /api/v1/transactions on the Node gateway (full pipeline).
 *   score        — POST /score on the Python agent only (lighter).
 *
 * Each request uses a unique email + IP so Redis velocity windows do not collapse the run.
 *
 * Usage:
 *   node scripts/concurrency-test.mjs
 *   BASE_URL=http://127.0.0.1:4000 CONCURRENCY=50 TOTAL=500 MODE=transactions node scripts/concurrency-test.mjs
 *
 * Env:
 *   BASE_URL           Node API origin (default http://127.0.0.1:3000)
 *   AGENT_URL          Agent origin when MODE=score (default http://127.0.0.1:8000)
 *   CONCURRENCY        Max in-flight requests (default 25)
 *   TOTAL              Total requests to complete (default 200)
 *   MODE               transactions | score (default transactions)
 *   REQUEST_TIMEOUT_MS Per-request AbortSignal timeout (default 180000) — LLM scoring can be slow.
 */

import { performance } from "node:perf_hooks";

const BASE_URL = (process.env.BASE_URL ?? "http://127.0.0.1:3000").replace(
  /\/+$/,
  "",
);
const AGENT_URL = (process.env.AGENT_URL ?? "http://127.0.0.1:8000").replace(
  /\/+$/,
  "",
);
const CONCURRENCY = Math.max(
  1,
  Number.parseInt(process.env.CONCURRENCY ?? "25", 10),
);
const TOTAL = Math.max(
  1,
  Number.parseInt(process.env.TOTAL ?? process.env.REQUESTS ?? "200", 10),
);
const MODE = (process.env.MODE ?? "transactions").toLowerCase();

const REQUEST_TIMEOUT_MS = Math.max(
  1000,
  Number.parseInt(process.env.REQUEST_TIMEOUT_MS ?? "180000", 10),
);

const RUN_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** RFC 5737 TEST-NET-1 range — unique fourth octet per index. */
function testNetIp(index) {
  return `192.0.2.${(index % 250) + 1}`;
}

function buildTransactionBody(index) {
  const amount = 50 + (index % 997) * 0.37;
  return {
    amount: Math.round(amount * 100) / 100,
    currency: "USD",
    email: `load.${RUN_ID}.${index}@concurrency.test`,
    ip_address: testNetIp(index),
    billing_country: "US",
    shipping_country: "US",
    bin_number: "411111",
  };
}

function buildScoreBody(index) {
  const txn = buildTransactionBody(index);
  return {
    transaction_id: `bench-${RUN_ID}-${index}`,
    ...txn,
    ip_country: "US",
    card_holder_name: "Load Test",
    merchant_category: "travel",
  };
}

function logLine(...args) {
  console.log(...args);
}

async function oneRequest(index) {
  const url =
    MODE === "score"
      ? `${AGENT_URL}/score`
      : `${BASE_URL}/api/v1/transactions`;
  const body =
    MODE === "score" ? buildScoreBody(index) : buildTransactionBody(index);

  const t0 = performance.now();
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const ms = performance.now() - t0;
    const text = await res.text();
    return {
      index,
      ok: res.ok,
      status: res.status,
      ms,
      bytes: text.length,
      err: res.ok ? null : text.slice(0, 200),
    };
  } catch (err) {
    const ms = performance.now() - t0;
    return {
      index,
      ok: false,
      status: 0,
      ms,
      bytes: 0,
      err: err instanceof Error ? err.message : String(err),
    };
  }
}

function percentile(sorted, p) {
  const n = sorted.length;
  if (n === 0) return 0;
  const idx = Math.floor((p / 100) * (n - 1));
  return sorted[idx];
}

async function runPool() {
  let next = 0;
  let finished = 0;
  const results = [];

  let progressInterval = null;

  const tickProgress = () => {
    process.stdout.write(`\r  progress: ${finished}/${TOTAL} completed (timeout=${REQUEST_TIMEOUT_MS}ms)   `);
  };

  const worker = async () => {
    while (true) {
      const my = next;
      next += 1;
      if (my >= TOTAL) break;
      results[my] = await oneRequest(my);
      finished += 1;
      if (finished === 1 || finished === TOTAL || finished % 10 === 0) {
        tickProgress();
      }
    }
  };

  logLine("");
  logLine("  Starting workers — first progress line may take a few seconds.");
  tickProgress();

  progressInterval = setInterval(() => {
    tickProgress();
  }, 2000);

  const tWall0 = performance.now();
  try {
    await Promise.all(
      Array.from({ length: CONCURRENCY }, () => worker()),
    );
  } finally {
    clearInterval(progressInterval);
    process.stdout.write("\n");
  }

  const wallMs = performance.now() - tWall0;

  const latencies = results.map((r) => r.ms).sort((a, b) => a - b);
  const ok = results.filter((r) => r.ok).length;
  const failed = TOTAL - ok;
  const sumMs = latencies.reduce((s, x) => s + x, 0);

  logLine("");
  logLine("════════════════ Concurrency test (done) ═══════════════");
  logLine(`  MODE         ${MODE}`);
  logLine(`  Target       ${MODE === "score" ? AGENT_URL : BASE_URL}`);
  logLine(`  CONCURRENCY  ${CONCURRENCY}`);
  logLine(`  TOTAL        ${TOTAL}`);
  logLine(`  wall-clock   ${(wallMs / 1000).toFixed(2)} s`);
  logLine(`  throughput   ${((TOTAL / wallMs) * 1000).toFixed(1)} req/s`);
  logLine(`  succeeded    ${ok}`);
  logLine(`  failed       ${failed}`);
  logLine(`  latency avg  ${(sumMs / TOTAL).toFixed(1)} ms`);
  logLine(`  latency p50  ${percentile(latencies, 50).toFixed(1)} ms`);
  logLine(`  latency p95  ${percentile(latencies, 95).toFixed(1)} ms`);
  logLine(`  latency p99  ${percentile(latencies, 99).toFixed(1)} ms`);
  logLine(
    `  latency max  ${latencies[latencies.length - 1]?.toFixed(1) ?? "—"} ms`,
  );

  if (failed > 0) {
    const sample = results.find((r) => !r.ok);
    logLine("");
    logLine("  Sample failure:");
    logLine(`    status ${sample?.status}`);
    logLine(`    ${sample?.err ?? "unknown"}`);
  }
  logLine("═══════════════════════════════════════════════\n");

  if (failed > 0) {
    process.exitCode = 1;
  }
}

if (!["transactions", "score"].includes(MODE)) {
  console.error(`MODE must be "transactions" or "score" (got "${MODE}")`);
  process.exit(1);
}

const target = MODE === "score" ? AGENT_URL : BASE_URL;
logLine("");
logLine("════════════════ Concurrency test (starting) ════════════");
logLine(`  MODE              ${MODE}`);
logLine(`  Target            ${target}`);
logLine(`  CONCURRENCY       ${CONCURRENCY}`);
logLine(`  TOTAL requests    ${TOTAL}`);
logLine(`  Per-request TO    ${REQUEST_TIMEOUT_MS} ms  (REQUEST_TIMEOUT_MS)`);
logLine("═══════════════════════════════════════════════════════════");

runPool().catch((e) => {
  console.error(e);
  process.exit(1);
});

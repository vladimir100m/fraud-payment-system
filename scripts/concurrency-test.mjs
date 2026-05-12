#!/usr/bin/env node
/**
 * Concurrent load tests for ZephyrTravel.
 *
 * Modes:
 *   transactions — POST /api/v1/transactions (full pipeline + persists rows).
 *   score        — POST /score on the Python agent only (not DB unless you use transactions).
 *   database     — concurrent Prisma INSERTs into PostgreSQL (no HTTP/agent).
 *
 * Usage:
 *   node scripts/concurrency-test.mjs
 *   MODE=database DATABASE_URL=postgresql://... node scripts/concurrency-test.mjs
 */

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { performance } from "node:perf_hooks";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(__dirname, "..");
const backendDir = path.join(repoRoot, "backend");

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
    user_id: `load-${RUN_ID}`,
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

/**
 * Postgres concurrent writes via backend Prisma script (requires DATABASE_URL).
 */
function runDatabaseWrites() {
  return new Promise((resolve, reject) => {
    if (!process.env.DATABASE_URL) {
      reject(
        new Error(
          "MODE=database requires DATABASE_URL (e.g. postgresql://user:pass@127.0.0.1:5432/fraud_db)",
        ),
      );
      return;
    }

    const child = spawn("npx", ["tsx", "scripts/concurrency-db-writes.ts"], {
      cwd: backendDir,
      stdio: "inherit",
      env: {
        ...process.env,
        CONCURRENCY: String(CONCURRENCY),
        TOTAL: String(TOTAL),
      },
    });

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`concurrency-db-writes exited with code ${code}`));
    });
  });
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
    process.stdout.write(
      `\r  progress: ${finished}/${TOTAL} completed (timeout=${REQUEST_TIMEOUT_MS}ms)   `,
    );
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
  logLine(
    `  Note         API mode persists each row to Postgres when successful.`,
  );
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

const HTTP_MODES = new Set(["transactions", "score"]);
const DB_MODES = new Set(["database", "db"]);

if (!HTTP_MODES.has(MODE) && !DB_MODES.has(MODE)) {
  console.error(
    `MODE must be transactions, score, or database (got "${MODE}")`,
  );
  process.exit(1);
}

(async function run() {
  if (DB_MODES.has(MODE)) {
    logLine("");
    logLine(
      "════════════════ Concurrency test (DB writes via Prisma) ═══",
    );
    logLine(`  DATABASE_URL   ${process.env.DATABASE_URL ? "(set)" : "MISSING"}`);
    logLine(`  CONCURRENCY    ${CONCURRENCY}`);
    logLine(`  TOTAL inserts  ${TOTAL}`);
    logLine("═══════════════════════════════════════════════════════════\n");
    await runDatabaseWrites();
    return;
  }

  const target = MODE === "score" ? AGENT_URL : BASE_URL;
  logLine("");
  logLine("════════════════ Concurrency test (HTTP) ══════════════════");
  logLine(`  MODE              ${MODE}`);
  logLine(`  Target            ${target}`);
  logLine(`  CONCURRENCY       ${CONCURRENCY}`);
  logLine(`  TOTAL requests    ${TOTAL}`);
  logLine(`  Per-request TO    ${REQUEST_TIMEOUT_MS} ms  (REQUEST_TIMEOUT_MS)`);
  logLine("═══════════════════════════════════════════════════════════");

  await runPool();
})().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

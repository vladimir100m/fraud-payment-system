/**
 * Bootstrap seed script — populates the fraud_db with realistic synthetic transactions
 * for development and demo (generated at runtime; no static fixture files).
 *
 * Design targets (challenge checklist):
 * - ≥150 transactions, realistic variety
 * - Mix APPROVED / REVIEW / DECLINED (+ optional PENDING)
 * - ≥15 clearly fraudulent-pattern rows (velocity bursts, disposable email + mismatch + high $, etc.)
 * - ≥10–15 medium-risk review-queue style (scores in review band in metadata via risk_score field)
 * - Countries: UAE, Saudi Arabia, Egypt, and Western (US/GB/DE…) represented
 * - Amounts USD-normalized spread $50–$8,000 (stored as numeric amount per currency)
 * - Timestamps varied by day of week and time of day
 * - Clusters: shared email, IP, and BIN for velocity demos
 *
 * Run:  npm run bootstrap   (from /backend)
 */

import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const CURRENCIES = ["AED", "USD", "EUR", "GBP", "SAR", "QAR", "KWD"];

const WESTERN = ["US", "GB", "DE", "FR", "CA", "AU", "NL", "SE"] as const;
/** Required geo coverage */
const UAE = "AE";
const SAUDI = "SA";
const EGYPT = "EG";

const HIGH_RISK = ["NG", "ID", "PH", "VN", "RO", "UA", "BR", "PK"];
const GULF = ["AE", "SA", "QA", "KW", "BH", "OM"];

const ALL_COUNTRIES = [...GULF, ...HIGH_RISK, ...WESTERN, EGYPT];

const BIN_POOL = [
  "411111", "412345", "424242",
  "510000", "521234", "530123",
  "371449", "378282",
  "601100", "650000",
  "356600", "357100",
];

const LEGIT_DOMAINS = [
  "gmail.com", "yahoo.com", "hotmail.com", "outlook.com",
  "icloud.com", "protonmail.com",
];

const DISPOSABLE_DOMAINS = [
  "mailinator.com", "yopmail.com", "guerrillamail.com",
  "tempmail.com", "throwaway.email",
];

const FIRST_NAMES = [
  "Mohammed", "Ahmed", "Fatima", "Omar", "Youssef", "Laila",
  "Klaus", "Marie", "James", "Emily", "David", "Sarah",
  "Priya", "Chen", "Hans",
];

const STATUSES = ["PENDING", "APPROVED", "DECLINED", "REVIEW"] as const;
type Status = (typeof STATUSES)[number];

const rand = (min: number, max: number) =>
  Math.random() * (max - min) + min;

const randInt = (min: number, max: number) =>
  Math.floor(rand(min, max + 1));

const pick = <T>(arr: readonly T[] | T[]): T =>
  arr[randInt(0, arr.length - 1)];

/** Amount in band [50, 8000] — challenge dollar range (numeric, not currency-converted). */
const amountUsdBand = () =>
  parseFloat(rand(50, 8000).toFixed(2));

const randIpOctets = () =>
  `${randInt(1, 223)}.${randInt(0, 255)}.${randInt(0, 255)}.${randInt(1, 254)}`;

/**
 * Spread timestamps across past ~45 days, random weekday, random minute in day.
 */
function jitteredPastTimestamp(maxDaysBack: number): Date {
  const d = new Date();
  d.setDate(d.getDate() - randInt(0, maxDaysBack));
  d.setHours(randInt(6, 23), randInt(0, 59), randInt(0, 59), randInt(0, 999));
  return d;
}

/** Burst: base time + offset seconds (5 txs in ~3 minutes). */
function addSeconds(base: Date, secs: number): Date {
  const d = new Date(base);
  d.setSeconds(d.getSeconds() + secs);
  return d;
}

interface TransactionSeed {
  amount: number;
  currency: string;
  email: string;
  ip_address: string;
  billing_country: string;
  shipping_country: string;
  bin_number: string;
  status: Status;
  risk_score: number;
  timestamp: Date;
}

interface TxTemplate {
  label: string;
  count: number;
  build: (index: number) => TransactionSeed;
}

function emailFor(nameSlug: string, domain: string): string {
  return `${nameSlug}@${domain}`.toLowerCase();
}

// ─── Shared cluster identities (velocity / linkage demos) ─────────────────

const SHARED_VELOCITY_EMAIL = emailFor(
  `rapid.booker.${randInt(100, 999)}`,
  pick(LEGIT_DOMAINS),
);
const SHARED_VELOCITY_IP = "203.0.113." + randInt(10, 120); // TEST-NET-3
const SHARED_BIN_VELOCITY = "510000";

const archetypes: TxTemplate[] = [
  // 1) Legit UAE / Gulf — approved, low risk — ~36
  {
    label: "Legit UAE & Gulf (APPROVED)",
    count: 36,
    build: (_index: number) => ({
      amount: amountUsdBand(),
      currency: pick(["AED", "AED", "SAR", "USD"]),
      email: emailFor(
        `${pick(FIRST_NAMES).toLowerCase()}.${randInt(10, 99)}`,
        pick(LEGIT_DOMAINS),
      ),
      ip_address: randIpOctets(),
      billing_country: pick([UAE, UAE, GULF[2], SAUDI]),
      shipping_country: pick([UAE, UAE, SAUDI]),
      bin_number: pick(BIN_POOL),
      status: "APPROVED",
      risk_score: randInt(0, 28),
      timestamp: jitteredPastTimestamp(40),
    }),
  },

  // 2) Western tourists → UAE shipping — approved / occasional review — ~22
  {
    label: "Western billing → AE ship (tourists)",
    count: 22,
    build: (_index: number) => ({
      amount: amountUsdBand(),
      currency: pick(["USD", "EUR", "GBP"]),
      email: emailFor(`traveler.${randInt(1000, 9999)}`, pick(LEGIT_DOMAINS)),
      ip_address: randIpOctets(),
      billing_country: pick(WESTERN),
      shipping_country: UAE,
      bin_number: pick(BIN_POOL),
      status: pick(["APPROVED", "APPROVED", "REVIEW"]),
      risk_score: randInt(18, 55),
      timestamp: jitteredPastTimestamp(30),
    }),
  },

  // 3) Egypt domestic + cross-border — ~14
  {
    label: "Egypt & regional mix",
    count: 14,
    build: (_index: number) => ({
      amount: amountUsdBand(),
      currency: pick(["EGP", "USD", "EUR", "AED"]),
      email: emailFor(`cairo.${randInt(100, 999)}`, pick(LEGIT_DOMAINS)),
      ip_address: randIpOctets(),
      billing_country: EGYPT,
      shipping_country: pick([EGYPT, UAE, pick(WESTERN)]),
      bin_number: pick(BIN_POOL),
      status: pick(["APPROVED", "APPROVED", "REVIEW"]),
      risk_score: randInt(12, 48),
      timestamp: jitteredPastTimestamp(35),
    }),
  },

  // 4) Saudi high-value luxury pattern — ~12
  {
    label: "Saudi Arabia luxury corridor",
    count: 12,
    build: (_index: number) => ({
      amount: amountUsdBand(),
      currency: pick(["SAR", "USD", "AED"]),
      email: emailFor(`riyadh.vip.${randInt(10, 99)}`, pick(LEGIT_DOMAINS)),
      ip_address: randIpOctets(),
      billing_country: SAUDI,
      shipping_country: pick([SAUDI, UAE, EGYPT]),
      bin_number: pick(BIN_POOL),
      status: pick(["APPROVED", "REVIEW", "REVIEW"]),
      risk_score: randInt(22, 62),
      timestamp: jitteredPastTimestamp(25),
    }),
  },

  // 5) Medium-risk review band (explicit 31–70 risk_score) — ~14
  {
    label: "Edge / medium REVIEW band (31–70 score)",
    count: 14,
    build: (_index: number) => ({
      amount: amountUsdBand(),
      currency: pick(CURRENCIES),
      email: emailFor(`edge.case.${randInt(1000, 9999)}`, pick(LEGIT_DOMAINS)),
      ip_address: randIpOctets(),
      billing_country: pick([...WESTERN, UAE, SAUDI, EGYPT]),
      shipping_country: pick([UAE, SAUDI, EGYPT, pick(WESTERN)]),
      bin_number: pick(BIN_POOL),
      status: "REVIEW",
      risk_score: randInt(31, 70),
      timestamp: jitteredPastTimestamp(20),
    }),
  },

  // 6) Review queue generic borderline — ~8 (supplements medium band)
  {
    label: "Review queue (borderline)",
    count: 8,
    build: (_index: number) => ({
      amount: amountUsdBand(),
      currency: pick(CURRENCIES),
      email: emailFor(`review.${randInt(200, 999)}`, pick(LEGIT_DOMAINS)),
      ip_address: randIpOctets(),
      billing_country: pick([UAE, pick(WESTERN), EGYPT]),
      shipping_country: pick(GULF),
      bin_number: pick(BIN_POOL),
      status: "REVIEW",
      risk_score: randInt(40, 69),
      timestamp: jitteredPastTimestamp(14),
    }),
  },

  // 7) Clear fraud: disposable + geo mismatch + high amount — 18
  {
    label: "Fraud pattern: disposable + mismatch + high $",
    count: 18,
    build: (_index: number) => ({
      amount: parseFloat(rand(4500, 8000).toFixed(2)),
      currency: pick(["USD", "EUR", "AED"]),
      email: emailFor(
        `stolen.${randInt(1, 99)}`,
        pick(DISPOSABLE_DOMAINS),
      ),
      ip_address: randIpOctets(),
      billing_country: pick(HIGH_RISK),
      shipping_country: pick([UAE, SAUDI, pick(GULF)]),
      bin_number: pick(BIN_POOL),
      status: pick(["DECLINED", "DECLINED", "REVIEW"]),
      risk_score: randInt(72, 100),
      timestamp: jitteredPastTimestamp(10),
    }),
  },

  // 8) CNP-style fraud declined — 10
  {
    label: "CNP fraud (declined)",
    count: 10,
    build: (_index: number) => ({
      amount: parseFloat(rand(3000, 8000).toFixed(2)),
      currency: pick(CURRENCIES),
      email: emailFor(`carder${randInt(10, 99)}`, pick(LEGIT_DOMAINS)),
      ip_address: randIpOctets(),
      billing_country: pick(HIGH_RISK),
      shipping_country: UAE,
      bin_number: pick(BIN_POOL),
      status: "DECLINED",
      risk_score: randInt(78, 100),
      timestamp: jitteredPastTimestamp(12),
    }),
  },

  // 9) Same email, 5 bookings in ~3 minutes — 5 rows (fraud / velocity demo)
  {
    label: "Velocity: 5× same email in 3 minutes",
    count: 5,
    build: (() => {
      const base = jitteredPastTimestamp(5);
      let n = 0;
      return (_index: number) => {
        const i = n++;
        return {
          amount: parseFloat(rand(400, 2200).toFixed(2)),
          currency: "USD",
          email: SHARED_VELOCITY_EMAIL,
          ip_address: SHARED_VELOCITY_IP,
          billing_country: pick(HIGH_RISK),
          shipping_country: UAE,
          bin_number: pick(BIN_POOL),
          status: pick(["DECLINED", "DECLINED", "REVIEW"]),
          risk_score: randInt(65, 98),
          // ~35 s between attempts → 5 txs within ~2.5 minutes
          timestamp: addSeconds(base, i * 35),
        };
      };
    })(),
  },

  // 10) Same BIN repeated same day — 10
  {
    label: "Velocity: shared BIN cluster",
    count: 10,
    build: (_index: number) => ({
      amount: amountUsdBand(),
      currency: pick(["USD", "AED"]),
      email: emailFor(`binhit.${randInt(1000, 9999)}`, pick(LEGIT_DOMAINS)),
      ip_address: randIpOctets(),
      billing_country: pick(WESTERN),
      shipping_country: UAE,
      bin_number: SHARED_BIN_VELOCITY,
      status: pick(["REVIEW", "DECLINED", "DECLINED"]),
      risk_score: randInt(55, 95),
      timestamp: jitteredPastTimestamp(8),
    }),
  },

  // 11) Same IP many attempts — 8
  {
    label: "Velocity: same IP burst",
    count: 8,
    build: (_index: number) => ({
      amount: amountUsdBand(),
      currency: "USD",
      email: emailFor(`victim.${randInt(1000, 9999)}`, pick(LEGIT_DOMAINS)),
      ip_address: SHARED_VELOCITY_IP,
      billing_country: pick(WESTERN),
      shipping_country: pick([UAE, SAUDI]),
      bin_number: pick(BIN_POOL),
      status: pick(["REVIEW", "DECLINED"]),
      risk_score: randInt(50, 92),
      timestamp: jitteredPastTimestamp(6),
    }),
  },

  // 12) Pending ingestion — 8
  {
    label: "Pending (fresh)",
    count: 8,
    build: (_index: number) => ({
      amount: amountUsdBand(),
      currency: pick(CURRENCIES),
      email: emailFor(`pending.${randInt(5000, 9999)}`, pick(LEGIT_DOMAINS)),
      ip_address: randIpOctets(),
      billing_country: pick([UAE, pick(WESTERN), EGYPT]),
      shipping_country: pick(ALL_COUNTRIES),
      bin_number: pick(BIN_POOL),
      status: "PENDING",
      risk_score: 0,
      timestamp: jitteredPastTimestamp(1),
    }),
  },
];

async function main() {
  console.log("🌱  Seeding fraud_db (challenge-sized dataset)…\n");

  let total = 0;

  for (const archetype of archetypes) {
    const seeds: TransactionSeed[] = Array.from(
      { length: archetype.count },
      (_, index) => archetype.build(index),
    );

    await prisma.transaction.createMany({ data: seeds });
    console.log(
      `  ✓  ${archetype.count.toString().padStart(3)} × ${archetype.label}`,
    );
    total += archetype.count;
  }

  const expectedMin = 150;
  if (total < expectedMin) {
    console.warn(
      `\n⚠️  Warning: only ${total} rows (minimum suggested: ${expectedMin}).`,
    );
  }

  const counts = await prisma.transaction.groupBy({
    by: ["status"],
    _count: { status: true },
  });

  console.log(`\n✅  Inserted ${total} transactions.\n`);
  console.log("Status breakdown:");
  for (const row of counts) {
    console.log(`  ${row.status.padEnd(8)} : ${row._count.status}`);
  }

  const avgRisk = await prisma.transaction.aggregate({
    _avg: { risk_score: true },
  });
  console.log(`\nAvg risk score : ${avgRisk._avg.risk_score?.toFixed(1) ?? "N/A"}`);
  console.log("\nDataset notes:");
  console.log(
    `  • Fraud-pattern rows (disposable+mismatch+high, CNP, 5-in-3min, BIN/IP bursts): see labels above`,
  );
  console.log(`  • Shared velocity email: ${SHARED_VELOCITY_EMAIL}`);
  console.log(`  • Shared velocity IP:    ${SHARED_VELOCITY_IP}`);
  console.log(`  • Shared velocity BIN:    ${SHARED_BIN_VELOCITY}`);
}

main()
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

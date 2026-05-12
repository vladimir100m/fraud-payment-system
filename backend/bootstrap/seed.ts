/**
 * Bootstrap seed script — populates the fraud_db with realistic synthetic transactions.
 *
 * Run with:
 *   npm run bootstrap   (from /backend)
 *
 * The DATABASE_URL is overridden to localhost so this can run from the host
 * while the Postgres container is accessible on localhost:5432.
 */

import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

// ─── Reference data ────────────────────────────────────────────────────────────

const CURRENCIES = ["AED", "USD", "EUR", "GBP", "SAR", "QAR", "KWD"];

const MIDDLE_EAST_COUNTRIES = ["AE", "SA", "QA", "KW", "BH", "OM", "JO", "EG"];
const HIGH_RISK_COUNTRIES   = ["NG", "ID", "PH", "VN", "RO", "UA", "BR", "PK"];
const WESTERN_COUNTRIES     = ["US", "GB", "DE", "FR", "CA", "AU", "NL", "SE"];

const ALL_COUNTRIES = [...MIDDLE_EAST_COUNTRIES, ...HIGH_RISK_COUNTRIES, ...WESTERN_COUNTRIES];

// Realistic first-6 BIN numbers by card network
const BIN_POOL = [
  "411111", "412345", "424242", // Visa
  "510000", "521234", "530123", // Mastercard
  "371449", "378282",           // Amex
  "601100", "650000",           // Discover
  "356600", "357100",           // JCB
];

const EMAIL_DOMAINS = [
  "gmail.com", "yahoo.com", "hotmail.com", "outlook.com",
  "protonmail.com", "icloud.com", "mail.ru",
];

const STATUSES = ["PENDING", "APPROVED", "DECLINED", "REVIEW"] as const;
type Status = typeof STATUSES[number];

// ─── Helpers ───────────────────────────────────────────────────────────────────

const rand = (min: number, max: number) =>
  Math.random() * (max - min) + min;

const randInt = (min: number, max: number) =>
  Math.floor(rand(min, max + 1));

const pick = <T>(arr: T[]): T => arr[randInt(0, arr.length - 1)];

const randIp = () =>
  `${randInt(1, 254)}.${randInt(0, 255)}.${randInt(0, 255)}.${randInt(1, 254)}`;

const randEmail = (name?: string) => {
  const first = name ?? `user${randInt(1000, 9999)}`;
  return `${first}@${pick(EMAIL_DOMAINS)}`;
};

const randAmount = (min = 10, max = 15_000) =>
  parseFloat(rand(min, max).toFixed(2));

const daysAgo = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d;
};

// ─── Transaction archetypes ─────────────────────────────────────────────────────

interface TxTemplate {
  label: string;
  count: number;
  build: () => TransactionSeed;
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

const archetypes: TxTemplate[] = [
  // ── Legitimate Dubai residents paying in AED ────────────────────────────────
  {
    label: "Legit AED purchase",
    count: 30,
    build: () => ({
      amount: randAmount(50, 3000),
      currency: "AED",
      email: randEmail(),
      ip_address: randIp(),
      billing_country: "AE",
      shipping_country: "AE",
      bin_number: pick(BIN_POOL),
      status: "APPROVED",
      risk_score: randInt(0, 20),
      timestamp: daysAgo(randInt(0, 30)),
    }),
  },

  // ── Tourists — billing in home country, shipping to AE ─────────────────────
  {
    label: "Tourist purchase",
    count: 15,
    build: () => ({
      amount: randAmount(100, 8000),
      currency: pick(["USD", "EUR", "GBP"]),
      email: randEmail(),
      ip_address: randIp(),
      billing_country: pick(WESTERN_COUNTRIES),
      shipping_country: "AE",
      bin_number: pick(BIN_POOL),
      status: pick(["APPROVED", "APPROVED", "REVIEW"]),
      risk_score: randInt(10, 45),
      timestamp: daysAgo(randInt(0, 14)),
    }),
  },

  // ── Card-not-present fraud: high amount, mismatched countries ───────────────
  {
    label: "CNP Fraud",
    count: 15,
    build: () => ({
      amount: randAmount(2000, 15000),
      currency: pick(CURRENCIES),
      email: randEmail(`fraud${randInt(1, 99)}`),
      ip_address: randIp(),
      billing_country: pick(HIGH_RISK_COUNTRIES),
      shipping_country: pick(MIDDLE_EAST_COUNTRIES),
      bin_number: pick(BIN_POOL),
      status: "DECLINED",
      risk_score: randInt(75, 100),
      timestamp: daysAgo(randInt(0, 7)),
    }),
  },

  // ── Velocity attack: same email, many transactions ──────────────────────────
  {
    label: "Velocity spike",
    count: 10,
    build: (() => {
      const attackerEmail = randEmail("attacker");
      const attackerIp = randIp();
      return () => ({
        amount: randAmount(500, 3000),
        currency: "USD",
        email: attackerEmail,
        ip_address: attackerIp,
        billing_country: pick(HIGH_RISK_COUNTRIES),
        shipping_country: "AE",
        bin_number: pick(BIN_POOL),
        status: pick(["REVIEW", "DECLINED"]),
        risk_score: randInt(60, 95),
        timestamp: daysAgo(randInt(0, 2)),
      });
    })(),
  },

  // ── Manual review queue: borderline risk ────────────────────────────────────
  {
    label: "Review queue",
    count: 15,
    build: () => ({
      amount: randAmount(500, 5000),
      currency: pick(CURRENCIES),
      email: randEmail(),
      ip_address: randIp(),
      billing_country: pick([...MIDDLE_EAST_COUNTRIES, ...WESTERN_COUNTRIES]),
      shipping_country: pick(ALL_COUNTRIES),
      bin_number: pick(BIN_POOL),
      status: "REVIEW",
      risk_score: randInt(40, 70),
      timestamp: daysAgo(randInt(0, 10)),
    }),
  },

  // ── Pending (just submitted, not yet scored) ─────────────────────────────────
  {
    label: "Pending",
    count: 5,
    build: () => ({
      amount: randAmount(20, 2000),
      currency: pick(CURRENCIES),
      email: randEmail(),
      ip_address: randIp(),
      billing_country: pick(ALL_COUNTRIES),
      shipping_country: pick(ALL_COUNTRIES),
      bin_number: pick(BIN_POOL),
      status: "PENDING",
      risk_score: 0,
      timestamp: new Date(),
    }),
  },
];

// ─── Main ───────────────────────────────────────────────────────────────────────

async function main() {
  console.log("🌱  Seeding fraud_db...\n");

  let total = 0;

  for (const archetype of archetypes) {
    const seeds: TransactionSeed[] = Array.from(
      { length: archetype.count },
      () => archetype.build(),
    );

    await prisma.transaction.createMany({ data: seeds });
    console.log(`  ✓  ${archetype.count.toString().padStart(3)} × ${archetype.label}`);
    total += archetype.count;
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

  const avgRisk = await prisma.transaction.aggregate({ _avg: { risk_score: true } });
  console.log(`\nAvg risk score : ${avgRisk._avg.risk_score?.toFixed(1) ?? "N/A"}`);
}

main()
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

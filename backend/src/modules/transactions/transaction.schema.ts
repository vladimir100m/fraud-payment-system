import { z } from "zod";

export const CreateTransactionSchema = z.object({
  amount: z
    .number({ required_error: "amount is required" })
    .positive("amount must be positive"),
  currency: z
    .string()
    .length(3, "currency must be a 3-letter ISO 4217 code")
    .toUpperCase(),
  email: z.string().email("email must be a valid email address").toLowerCase(),
  ip_address: z.string().ip({ message: "ip_address must be a valid IP" }),
  billing_country: z
    .string()
    .length(2, "billing_country must be a 2-letter ISO 3166-1 alpha-2 code")
    .toUpperCase(),
  shipping_country: z
    .string()
    .length(2, "shipping_country must be a 2-letter ISO 3166-1 alpha-2 code")
    .toUpperCase(),
  bin_number: z
    .string()
    .regex(/^\d{6}$/, "bin_number must be exactly 6 digits"),
});

export type CreateTransactionInput = z.infer<typeof CreateTransactionSchema>;

export const TransactionStatusSchema = z.enum([
  "PENDING",
  "APPROVED",
  "DECLINED",
  "REVIEW",
]);

export type TransactionStatus = z.infer<typeof TransactionStatusSchema>;

export const ListTransactionsQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(500).optional().default(250),
  sortBy: z
    .enum(["risk_score", "amount", "timestamp"])
    .optional()
    .default("risk_score"),
  sortOrder: z.enum(["asc", "desc"]).optional().default("desc"),
});

export type ListTransactionsQuery = z.infer<typeof ListTransactionsQuerySchema>;

export const DecideBodySchema = z.object({
  decision: z.enum(["force_approve", "confirm_fraud"]),
});

export type DecideBodyInput = z.infer<typeof DecideBodySchema>;

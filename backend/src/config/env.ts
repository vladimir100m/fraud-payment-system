import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.string().url("DATABASE_URL must be a valid URL"),
  REDIS_URL: z.string().url("REDIS_URL must be a valid URL"),
  AGENT_BRAIN_URL: z.string().url("AGENT_BRAIN_URL must be a valid URL"),
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),
  API_PORT: z.coerce.number().int().positive().default(3000),
  CORS_ORIGIN: z.string().optional(),

  // Hard rule thresholds — max requests per email/IP in the 10-minute Redis window.
  // Exceeding these causes an immediate DECLINED without calling the AI agent.
  HARD_RULE_EMAIL_VELOCITY_LIMIT: z.coerce.number().int().positive().default(5),
  HARD_RULE_IP_VELOCITY_LIMIT: z.coerce.number().int().positive().default(10),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error(
    "Invalid environment variables:\n",
    parsed.error.flatten().fieldErrors,
  );
  process.exit(1);
}

export const env = parsed.data;

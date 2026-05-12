import Fastify from "fastify";
import sensible from "@fastify/sensible";
import cors from "@fastify/cors";
import { env } from "./config/env.js";
import prismaPlugin from "./plugins/prisma.js";
import redisPlugin from "./plugins/redis.js";
import { transactionRoutes } from "./modules/transactions/transaction.routes.js";

const app = Fastify({
  logger: {
    level: env.NODE_ENV === "production" ? "warn" : "info",
    transport:
      env.NODE_ENV !== "production"
        ? { target: "pino-pretty", options: { colorize: true } }
        : undefined,
  },
});

async function bootstrap(): Promise<void> {
  await app.register(sensible);
  await app.register(cors, {
    origin: (() => {
      const raw = env.CORS_ORIGIN;
      if (typeof raw === "string" && raw.trim().length > 0) {
        return raw.split(",").map((origin) => origin.trim());
      }
      return true;
    })(),
    methods: ["GET", "POST", "PATCH", "OPTIONS"],
  });
  await app.register(prismaPlugin);
  await app.register(redisPlugin);
  await app.register(transactionRoutes);

  app.get("/health", async () => ({ status: "ok" }));

  await app.listen({ port: env.API_PORT, host: "0.0.0.0" });
}

bootstrap().catch((err) => {
  app.log.error(err);
  process.exit(1);
});

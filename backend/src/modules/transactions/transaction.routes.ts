import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { TransactionController } from "./transaction.controller.js";
import { velocityMiddleware } from "../../middleware/velocity.js";
import {
  TransactionStreamPayload,
  transactionEvents,
} from "../../events/transactionEvents.js";

export async function transactionRoutes(app: FastifyInstance): Promise<void> {
  const controller = new TransactionController();

  app.post(
    "/api/v1/transactions",
    { preHandler: [velocityMiddleware] },
    controller.create.bind(controller),
  );

  app.get(
    "/api/v1/transactions/stats",
    controller.stats.bind(controller),
  );

  app.get(
    "/api/v1/transactions/stream",
    async (request: FastifyRequest, reply: FastifyReply) => {
      reply.hijack();
      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      reply.raw.flushHeaders?.();

      const push = (
        event: string,
        data: TransactionStreamPayload | { ok: boolean },
      ) => {
        reply.raw.write(`event: ${event}\n`);
        reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
      };

      const onChange = (payload: TransactionStreamPayload) =>
        push("transaction", payload);

      transactionEvents.on("change", onChange);

      push("heartbeat", { ok: true });

      const interval = setInterval(
        () => push("heartbeat", { ok: true }),
        25_000,
      );

      request.raw.on("close", () => {
        clearInterval(interval);
        transactionEvents.off("change", onChange);
      });
    },
  );

  app.get(
    "/api/v1/transactions",
    controller.list.bind(controller),
  );

  app.patch(
    "/api/v1/transactions/:id/decide",
    controller.decide.bind(controller),
  );
}

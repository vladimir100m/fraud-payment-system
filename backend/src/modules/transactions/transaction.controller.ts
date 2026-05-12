import { Transaction } from "@prisma/client";
import { FastifyRequest, FastifyReply } from "fastify";
import { ZodError } from "zod";
import {
  CreateTransactionSchema,
  CreateTransactionInput,
  DecideBodySchema,
  ListTransactionsQuerySchema,
} from "./transaction.schema.js";
import { TransactionService } from "./transaction.service.js";
import { TransactionRepository } from "./transaction.repository.js";

/** JSON-safe projection for frontend / agents. */
export function serializeTransaction(row: Transaction) {
  const rawReasons = row.reasons as unknown;
  const reasons =
    Array.isArray(rawReasons) &&
    rawReasons.every((item) => typeof item === "string")
      ? (rawReasons as string[])
      : [];

  return {
    id: row.id,
    amount: Number(row.amount),
    currency: row.currency,
    email: row.email,
    ip_address: row.ip_address,
    billing_country: row.billing_country,
    shipping_country: row.shipping_country,
    bin_number: row.bin_number,
    status: row.status,
    risk_score: row.risk_score,
    reasons,
    analysis: row.analysis,
    analyst_action: row.analyst_action,
    timestamp: row.timestamp.toISOString(),
  };
}

export class TransactionController {
  async create(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<FastifyReply> {
    const parseResult = CreateTransactionSchema.safeParse(request.body);

    if (!parseResult.success) {
      const errors = (parseResult.error as ZodError).flatten().fieldErrors;
      return reply
        .status(400)
        .send({
          statusCode: 400,
          error: "Validation Error",
          details: errors,
        });
    }

    const input: CreateTransactionInput = parseResult.data;

    const repository = new TransactionRepository(request.server.prisma);
    const service = new TransactionService(repository, request.server.redis);

    const transaction = await service.processTransaction(
      input,
      request.velocityData,
    );

    return reply
      .status(201)
      .send({ data: serializeTransaction(transaction) });
  }

  async list(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<FastifyReply> {
    const q = ListTransactionsQuerySchema.safeParse(request.query);

    if (!q.success) {
      const errors = (q.error as ZodError).flatten().fieldErrors;
      return reply
        .status(400)
        .send({
          statusCode: 400,
          error: "Validation Error",
          details: errors,
        });
    }

    const repository = new TransactionRepository(request.server.prisma);
    const service = new TransactionService(repository, request.server.redis);

    const rows = await service.listTransactions(q.data);
    return reply.send({
      data: rows.map((row) => serializeTransaction(row)),
    });
  }

  async stats(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
    const repository = new TransactionRepository(request.server.prisma);
    const service = new TransactionService(repository, request.server.redis);
    const metrics = await service.getDashboardStats(request.server.prisma);
    return reply.send({ data: metrics });
  }

  async decide(
    request: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
  ): Promise<FastifyReply> {
    const body = DecideBodySchema.safeParse(request.body);
    if (!body.success) {
      const errors = (body.error as ZodError).flatten().fieldErrors;
      return reply
        .status(400)
        .send({
          statusCode: 400,
          error: "Validation Error",
          details: errors,
        });
    }

    const repository = new TransactionRepository(request.server.prisma);
    const service = new TransactionService(repository, request.server.redis);

    try {
      const updated = await service.decideOnReview(request.params.id, body.data);
      return reply.send({ data: serializeTransaction(updated) });
    } catch (err: unknown) {
      const maybe = err as { statusCode?: number; message?: string };
      if (maybe.statusCode === 404) {
        return reply.status(404).send({
          statusCode: 404,
          error: "Not Found",
          message: "Transaction does not exist",
        });
      }
      if (maybe.statusCode === 409) {
        return reply.status(409).send({
          statusCode: 409,
          error: "Conflict",
          message: "Decision is only allowed for REVIEW transactions",
        });
      }
      if (maybe.statusCode === 502) {
        return reply.status(502).send({
          statusCode: 502,
          error: "Bad Gateway",
          message:
            maybe.message ??
            "Fraud agent could not resume the manual-review checkpoint",
        });
      }
      throw err;
    }
  }
}

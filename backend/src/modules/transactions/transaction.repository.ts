import {
  AnalystAction,
  PrismaClient,
  Prisma,
  Status,
  Transaction,
} from "@prisma/client";
import { CreateTransactionInput } from "./transaction.schema.js";
import type { ListTransactionsQuery } from "./transaction.schema.js";

export interface CreateTransactionData extends CreateTransactionInput {
  status: Status;
  risk_score: number;
  reasons: string[];
  analysis: string;
  agent_checkpoint_thread_id?: string | null;
}

export class TransactionRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async create(data: CreateTransactionData): Promise<Transaction> {
    return this.prisma.transaction.create({
      data: {
        amount: data.amount,
        currency: data.currency,
        email: data.email,
        ip_address: data.ip_address,
        billing_country: data.billing_country,
        shipping_country: data.shipping_country,
        bin_number: data.bin_number,
        status: data.status,
        risk_score: data.risk_score,
        reasons: data.reasons as Prisma.InputJsonValue,
        analysis: data.analysis,
        agent_checkpoint_thread_id: data.agent_checkpoint_thread_id ?? null,
      },
    });
  }

  async findById(id: string): Promise<Transaction | null> {
    return this.prisma.transaction.findUnique({ where: { id } });
  }

  async findManyFiltered(query: ListTransactionsQuery): Promise<Transaction[]> {
    const dir = query.sortOrder === "asc" ? Prisma.SortOrder.asc : Prisma.SortOrder.desc;
    let orderBy: Prisma.TransactionOrderByWithRelationInput;
    switch (query.sortBy) {
      case "amount":
        orderBy = { amount: dir };
        break;
      case "timestamp":
        orderBy = { timestamp: dir };
        break;
      default:
        orderBy = { risk_score: dir };
    }

    return this.prisma.transaction.findMany({
      take: query.limit,
      orderBy,
    });
  }

  async updateDecision(
    id: string,
    nextStatus: Status,
    analystAction: AnalystAction,
  ): Promise<Transaction> {
    return this.prisma.transaction.update({
      where: { id },
      data: {
        status: nextStatus,
        analyst_action: analystAction,
      },
    });
  }
}

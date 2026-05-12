import { EventEmitter } from "node:events";

export type TransactionStreamPayload =
  | { type: "created"; id: string }
  | { type: "updated"; id: string };

/**
 * In-process pub/sub for SSE clients. Single-node only; scale-out would use Redis.
 */
export const transactionEvents = new EventEmitter();
transactionEvents.setMaxListeners(1000);

import { FastifyRequest, FastifyReply } from "fastify";

const VELOCITY_TTL_SECONDS = 600; // 10-minute window

export interface VelocityData {
  emailCount: number;
  ipCount: number;
}

declare module "fastify" {
  interface FastifyRequest {
    velocityData: VelocityData;
  }
}

/**
 * Velocity middleware: increments per-email and per-IP counters in Redis with a
 * 10-minute sliding expiry. Attaches `request.velocityData` so the service layer
 * can factor these counts into the risk score without a second Redis round-trip.
 */
export async function velocityMiddleware(
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  const body = request.body as Record<string, unknown> | undefined;
  const email = typeof body?.email === "string" ? body.email : "";
  const ip =
    typeof body?.ip_address === "string"
      ? body.ip_address
      : (request.ip ?? "unknown");

  const emailKey = `velocity:email:${email}`;
  const ipKey = `velocity:ip:${ip}`;

  const pipeline = request.server.redis.pipeline();
  pipeline.incr(emailKey);
  pipeline.expire(emailKey, VELOCITY_TTL_SECONDS);
  pipeline.incr(ipKey);
  pipeline.expire(ipKey, VELOCITY_TTL_SECONDS);

  const results = await pipeline.exec();

  // pipeline.exec() returns [error, result][] — index 0 is email INCR, index 2 is ip INCR
  const emailCount =
    results && results[0] && results[0][1]
      ? Number(results[0][1])
      : 0;
  const ipCount =
    results && results[2] && results[2][1]
      ? Number(results[2][1])
      : 0;

  request.velocityData = { emailCount, ipCount };
}

import type { NextConfig } from "next";

/** Upstream Fastify gateway (Compose service name resolves at build/runtime for rewrites). */
function backendRewriteTarget(): string {
  const raw =
    process.env.BACKEND_INTERNAL_URL ||
    process.env.API_PROXY_TARGET ||
    process.env.API_URL ||
    "http://127.0.0.1:3000";
  return raw.replace(/\/+$/, "");
}

const nextConfig: NextConfig = {
  output: "standalone",
  async rewrites() {
    const origin = backendRewriteTarget();
    return [
      {
        source: "/api-gateway/:path*",
        destination: `${origin}/:path*`,
      },
    ];
  },
};

export default nextConfig;

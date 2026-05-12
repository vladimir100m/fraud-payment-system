/** Base URL/path for API calls issued from the browser. */
export function getApiBaseUrl(): string {
  const explicit = process.env.NEXT_PUBLIC_API_BASE_URL?.trim();
  /*
   * - When unset, use same-origin "/api-gateway" so Next proxies to Fastify (works in Docker
   *   without baking "http://backend:..." into client JS — browsers cannot resolve that hostname).
   * - Set NEXT_PUBLIC_API_BASE_URL to an absolute URL only if API is on another host/origin you
   *   intentionally expose to the browser (CORS required). Do not use Docker service DNS names here.
   */
  if (explicit?.length) {
    return explicit.replace(/\/+$/, "");
  }

  return "/api-gateway";
}

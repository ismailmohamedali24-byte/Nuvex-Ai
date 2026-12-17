 
import { verifyFirebaseToken } from "./auth";
import { intEnv, rateLimit } from "./ratelimit";

export function fail(code: string, status: number, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify({ error: code }), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

export function clientIp(req: Request): string {
  return (
    req.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

/**
 * Shared gate for every endpoint:
 *  1) cheap per-IP limit, 2) Firebase token check, 3) per-user minute + day limits.
 * Returns the user, or a ready-made error Response.
 */
export async function gate(
  req: Request,
  scope: string,
  perMinuteDefault: number
): Promise<{ uid: string } | Response> {
  const ipLimit = await rateLimit(`${scope}:ip:${clientIp(req)}`, 90, 60);
  if (!ipLimit.ok) return fail("rate_limited", 429, { "Retry-After": String(ipLimit.retryAfter) });

  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const user = token ? await verifyFirebaseToken(token) : null;
  if (!user) return fail("unauthorized", 401);

  const perMinute = await rateLimit(`${scope}:uid:${user.uid}`, intEnv("RATE_LIMIT_PER_MINUTE", perMinuteDefault), 60);
  if (!perMinute.ok) return fail("rate_limited", 429, { "Retry-After": String(perMinute.retryAfter) });

  const perDay = await rateLimit(`${scope}:day:${user.uid}`, intEnv("RATE_LIMIT_PER_DAY", 500), 86_400);
  if (!perDay.ok) return fail("rate_limited", 429, { "Retry-After": String(perDay.retryAfter) });

  return user;
}
